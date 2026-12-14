-- SPDX-License-Identifier: AGPL-3.0-only
local ButtonDialog = require("ui/widget/buttondialog")
local ConfirmBox = require("ui/widget/confirmbox")
local Menu = require("ui/widget/menu")
local UIManager = require("ui/uimanager")
local ffiUtil = require("ffi/util")
local _ = require("gettext")
local labels = require("enve_labels")
local N_ = _.ngettext
local T = ffiUtil.template

local MAX_BOOKS = 240
local MAX_EDITIONS = 12
local MAX_FAILURES_SHOWN = 5
local PAUSE_AFTER = 2
local YIELD_SECONDS = 0.5
local CHECK = "✓"

local function pathOf(api, file)
    local ok, path = pcall(api.path, file)
    return ok and type(path) == "string" and path ~= ""
end

local function entryFor(api, book)
    local author = labels.authors(book, 1)
    local entry = { book = book, text = author and T(_("%1 — %2"), labels.title(book), author) or labels.title(book) }
    local editions = {}
    if type(book.files) == "table" then
        for __, file in ipairs(book.files) do
            if type(file) == "table" then
                if pathOf(api, file) then
                    entry.status = "local"
                    return entry
                end
                if file.downloadable == true then table.insert(editions, file) end
            end
        end
    end
    entry.status = #editions > 0 and "ready" or "unavailable"
    entry.editions = editions
    return entry
end

local function markOf(entry)
    if entry.status == "local" then return _("On device") end
    if entry.status == "unavailable" then return _("Unavailable") end
    if entry.file then
        local mark = #entry.editions > 1 and CHECK .. " " .. labels.format(entry.file) or CHECK
        return entry.failed and T(_("Failed %1"), mark) or mark
    end
    if #entry.editions > 1 then return _("Choose edition") end
end

local function tally(jobs)
    local counts = { pending = 0, done = 0, skipped = 0, failed = 0 }
    for __, job in ipairs(jobs) do counts[job.state] = counts[job.state] + 1 end
    return counts
end

local function tallyText(counts)
    local parts = {}
    if counts.done > 0 then table.insert(parts, T(N_("1 saved", "%1 saved", counts.done), counts.done)) end
    if counts.skipped > 0 then
        table.insert(parts, T(N_("1 already on device", "%1 already on device", counts.skipped), counts.skipped))
    end
    if counts.failed > 0 then table.insert(parts, T(N_("1 failed", "%1 failed", counts.failed), counts.failed)) end
    if counts.pending > 0 then
        table.insert(parts, T(N_("1 not started", "%1 not started", counts.pending), counts.pending))
    end
    return table.concat(parts, " · ")
end

local Picker = Menu:extend{
    covers_fullscreen = true,
    is_borderless = true,
    is_popout = false,
    title_bar_fm_style = true,
    title_bar_left_icon = "appbar.menu",
    title_shrink_font_to_fit = true,
}

function Picker:init()
    self.title = self.recovering and _("Unfinished downloads") or _("Download for offline reading")
    self.header = { header = true }
    self.item_table = { self.header }
    for __, entry in ipairs(self.entries) do table.insert(self.item_table, entry) end
    self:decorate()
    self.onLeftButtonTap = function() self:showActions() end
    Menu.init(self)
end

function Picker:decorate()
    local selected, ready = 0, 0
    for __, entry in ipairs(self.entries) do
        if entry.file then selected = selected + 1 end
        if entry.status == "ready" then ready = ready + 1 end
        entry.mandatory = markOf(entry)
        entry.dim = entry.status ~= "ready" or nil
    end
    self.selected = selected
    if selected > 0 then
        self.header.text = T(N_("Download 1 selected book…", "Download %1 selected books…", selected), selected)
    elseif ready > 0 then
        self.header.text = _("Tap books to select them")
    else
        self.header.text = _("No books here can be downloaded")
    end
    self.header.dim = selected == 0 or nil
end

function Picker:redraw()
    self:decorate()
    self:switchItemTable(nil, nil, -1)
end

function Picker:present(widget)
    self:dismiss()
    self.dialog = widget
    UIManager:show(widget)
end

function Picker:dismiss()
    if self.dialog then
        UIManager:close(self.dialog)
        self.dialog = nil
    end
end

function Picker:onMenuSelect(item)
    if self.run then return true end
    if item.header then
        if self.selected > 0 then self:confirm() end
    elseif item.status == "ready" then
        if item.file then
            item.file, item.failed = nil, nil
            self:redraw()
        elseif #item.editions == 1 then
            item.file = item.editions[1]
            self:redraw()
        else
            self:chooseEdition(item)
        end
    end
    return true
end

function Picker:onMenuHold(item)
    if not self.run and item.status == "ready" and #item.editions > 1 then self:chooseEdition(item) end
    return true
end

function Picker:chooseEdition(entry)
    local buttons = {}
    local function choose(file)
        return function()
            self:dismiss()
            entry.file, entry.failed = file, nil
            self:redraw()
        end
    end
    for i = 1, math.min(#entry.editions, MAX_EDITIONS) do
        local file = entry.editions[i]
        local label = labels.file(file)
        table.insert(buttons, {{ text = file == entry.file and label .. "  " .. CHECK or label, align = "left",
            callback = choose(file) }})
    end
    table.insert(buttons, {{ text = _("Don't download"), callback = choose(nil) }})
    self:present(ButtonDialog:new{
        title = T(_("%1\n\nWhich edition?"), labels.title(entry.book)),
        buttons = buttons,
        tap_close_callback = function() self.dialog = nil end,
    })
end

function Picker:discard()
    self:present(ConfirmBox:new{
        text = _("Discard the unfinished download list? Books already saved will stay on the device."),
        ok_text = _("Discard"),
        ok_callback = function()
            self.dialog = nil
            self.api.saveQueue({})
            self.dirty = true
            self:onCloseAllMenus()
        end,
        cancel_callback = function() self.dialog = nil end,
    })
end

function Picker:showActions()
    if self.run then return end
    local ambiguous = 0
    for __, entry in ipairs(self.entries) do
        if entry.status == "ready" and not entry.file and #entry.editions > 1 then ambiguous = ambiguous + 1 end
    end
    local discard = self.recovering and #self.api.pending() > 0 and
        {{ text = _("Discard queue"), callback = function() self:discard() end }} or nil
    self:present(ButtonDialog:new{
        title = ambiguous > 0 and T(N_("1 book has several editions. Tap it to choose one.",
            "%1 books have several editions. Tap each to choose one.", ambiguous), ambiguous) or nil,
        tap_close_callback = function() self.dialog = nil end,
        buttons = {
            {{ text = _("Select all available"), callback = function()
                self:dismiss()
                for __, entry in ipairs(self.entries) do
                    if entry.status == "ready" and not entry.file and #entry.editions == 1 then
                        entry.file = entry.editions[1]
                    end
                end
                self:redraw()
            end }},
            {{ text = _("Clear selection"), enabled = self.selected > 0, callback = function()
                self:dismiss()
                for __, entry in ipairs(self.entries) do entry.file, entry.failed = nil, nil end
                self:redraw()
            end }},
            {{ text = self.header.text, enabled = self.selected > 0, callback = function()
                self:dismiss()
                self:confirm()
            end }},
            discard,
        },
    })
end

function Picker:confirm()
    local jobs, queue, selected, skipped = {}, {}, {}, 0
    for __, entry in ipairs(self.entries) do
        if entry.file then
            table.insert(jobs, { entry = entry, file = entry.file, state = "pending" })
            local book = entry.book
            selected[entry.file.version] = true
            table.insert(queue, { id = book.id, title = book.title, authors = book.authors,
                series = book.series, progress = book.progress, files = {entry.file} })
        elseif entry.status ~= "ready" then
            skipped = skipped + 1
        end
    end
    local lines = { T(N_("Download 1 book to this device and link it for sync?",
        "Download %1 books to this device and link them for sync?", #jobs), #jobs) }
    if skipped > 0 then
        table.insert(lines, T(N_("1 book on device or unavailable is skipped.",
            "%1 books on device or unavailable are skipped.", skipped), skipped))
    end
    local removed = 0
    for __, book in ipairs(self.api.pending()) do
        if not selected[book.files[1].version] then removed = removed + 1 end
    end
    if removed > 0 then
        table.insert(lines, T(N_("This replaces 1 other unfinished download.",
            "This replaces %1 other unfinished downloads.", removed), removed))
    end
    table.insert(lines, _("Books download one at a time. Stop between books and resume from Unfinished downloads."))
    self:present(ConfirmBox:new{
        text = table.concat(lines, "\n\n"),
        ok_text = removed > 0 and _("Replace and download") or _("Download"),
        ok_callback = function()
            self.dialog = nil
            self.api.saveQueue(queue)
            if self.recovering and removed > 0 then self.dirty = true end
            self.run = { jobs = jobs }
            self:resume()
        end,
        cancel_callback = function() self.dialog = nil end,
    })
end

function Picker:resume()
    local run = self.run
    run.streak, run.position, run.total = 0, 0, tally(run.jobs).pending
    self:schedule()
end

function Picker:schedule()
    local run = self.run
    run.task = function()
        run.task = nil
        self:step()
    end
    UIManager:scheduleIn(YIELD_SECONDS, run.task)
end

function Picker:nextJob()
    for __, job in ipairs(self.run.jobs) do
        if job.state == "pending" then return job end
    end
end

function Picker:step()
    local run = self.run
    local job = self:nextJob()
    if not job then return self:finish() end
    run.position = run.position + 1
    local entry = job.entry
    self:present(ButtonDialog:new{
        title = T(_("Downloading %1 of %2\n%3\n%4\n\n%5\n\nStopping takes effect after the current book."),
            run.position, run.total, labels.title(entry.book), labels.file(job.file), tallyText(tally(run.jobs))),
        dismissable = false,
        tap_close_callback = function()
            self.dialog = nil
            self:finish()
        end,
        buttons = {{{ text = _("Stop"), callback = function() self:finish() end }}},
    })
    UIManager:forceRePaint()

    if pathOf(self.api, job.file) then
        job.state = "skipped"
        self.api.completed(job.file)
        if self.recovering then self.dirty = true end
    else
        local ok, path, message = pcall(self.api.download, entry.book, job.file)
        if ok and type(path) == "string" and path ~= "" then
            job.state = "done"
            self.dirty = true
        else
            job.state = "failed"
            job.message = ok and labels.clean(message, 160) or nil
        end
    end

    if job.state == "failed" then
        entry.failed = true
        run.streak = run.streak + 1
    else
        entry.status, entry.file, entry.failed = "local", nil, nil
        run.streak = 0
    end
    if run.streak >= PAUSE_AFTER and self:nextJob() then return self:pause(job) end
    self:schedule()
end

function Picker:pause(job)
    self:redraw()
    self:present(ButtonDialog:new{
        title = T(_("Paused after %1 failed downloads in a row.\n%2\n\nCheck Wi-Fi, then continue. Failed books can be retried at the end.\n\n%3"),
            PAUSE_AFTER, job.message or _("Enve Library couldn't download this book."), tallyText(tally(self.run.jobs))),
        dismissable = false,
        tap_close_callback = function()
            self.dialog = nil
            self:finish()
        end,
        buttons = {{
            { text = _("Stop"), callback = function() self:finish() end },
            { text = _("Continue"), callback = function()
                self:dismiss()
                self:resume()
            end },
        }},
    })
end

function Picker:finish()
    local run = self.run
    if run.task then
        UIManager:unschedule(run.task)
        run.task = nil
    end
    self:dismiss()
    self:redraw()
    self:notifyChanged()

    local counts = tally(run.jobs)
    local lines = { tallyText(counts) }
    local shown = 0
    for __, job in ipairs(run.jobs) do
        if job.state == "failed" then
            shown = shown + 1
            if shown > MAX_FAILURES_SHOWN then
                table.insert(lines, T(_("…and %1 more"), counts.failed - MAX_FAILURES_SHOWN))
                break
            end
            local title = labels.title(job.entry.book)
            table.insert(lines, job.message and T(_("• %1: %2"), title, job.message) or T(_("• %1"), title))
        end
    end
    local remaining = counts.failed + counts.pending

    local function idle()
        self:dismiss()
        self.run = nil
    end
    self:present(ButtonDialog:new{
        title = table.concat(lines, "\n"),
        title_align = "left",
        tap_close_callback = function()
            self.dialog = nil
            self.run = nil
        end,
        buttons = {{
            { text = _("Done"), callback = idle },
            { text = remaining > 0 and T(N_("Retry 1 book", "Retry %1 books", remaining), remaining) or _("Retry"),
                enabled = remaining > 0,
                callback = function()
                    self:dismiss()
                    for __, job in ipairs(run.jobs) do
                        if job.state == "failed" then job.state, job.message = "pending", nil end
                    end
                    self:resume()
                end },
        }},
    })
end

function Picker:notifyChanged()
    if self.dirty then
        self.dirty = false
        self.changed()
    end
end

function Picker:onCloseAllMenus()
    if self.run and self.run.task then UIManager:unschedule(self.run.task) end
    self.run = nil
    self:dismiss()
    UIManager:close(self)
    self:notifyChanged()
    return true
end

return {
    open = function(books, api, changed, recovering)
        local entries, seen = {}, {}
        for __, book in ipairs(books) do
            if #entries == MAX_BOOKS then break end
            if type(book) == "table" and labels.validId(book.id) and not seen[book.id] then
                seen[book.id] = true
                local entry = entryFor(api, book)
                if recovering and entry.status == "ready" then
                    entry.file = entry.editions[1]
                    entry.text = T(_("%1 · %2"), entry.text, labels.file(entry.file))
                end
                table.insert(entries, entry)
            end
        end
        UIManager:show(Picker:new{ entries = entries, api = api, changed = changed, recovering = recovering })
    end,
}
