-- SPDX-License-Identifier: AGPL-3.0-only
local ButtonDialog = require("ui/widget/buttondialog")
local ConfirmBox = require("ui/widget/confirmbox")
local InfoMessage = require("ui/widget/infomessage")
local Menu = require("ui/widget/menu")
local UIManager = require("ui/uimanager")
local ffiUtil = require("ffi/util")
local _ = require("gettext")
local labels = require("enve_labels")
local N_ = _.ngettext
local T = ffiUtil.template

local YIELD_SECONDS = 0.2
local MAX_FAILURES_SHOWN = 5
local CHECK = "✓"
local LIMITED = _("The scan reached its limit. Choose a smaller folder to find more books.")

local function notify(text)
    UIManager:show(InfoMessage:new{ text = text })
end

local function count(v)
    local n = tonumber(v)
    return n and n >= 0 and math.floor(n) or 0
end

local function reason(err, linking)
    if err == 401 then return _("Enve Library didn't accept this reader key. Sign in again under Progress sync.") end
    if err == 403 then return _("Check catalog access and download permission in Reader connections.") end
    if err == 422 then
        return _("Finding books on this device needs Binary document matching. Switch Progress sync to Binary and try again.")
    end
    if err == 409 or err == 412 then
        return linking and _("Already linked or changed in Enve Library. Scan again.")
            or _("Your library changed during the scan. Scan again.")
    end
    if linking then return _("Enve Library couldn't link this book.") end
    return _("Enve Library couldn't check this folder. Check your connection and try again.")
end

local function basename(path)
    return labels.clean(type(path) == "string" and path:match("([^/]+)/*$"), 120) or _("Unknown file")
end

local function bookLabel(book)
    local author = labels.authors(book, 1)
    return author and T(_("%1 — %2"), labels.title(book), author) or labels.title(book)
end

local function summaryOf(result)
    local parts = { T(N_("1 file checked", "%1 files checked", count(result.checked)), count(result.checked)) }
    if count(result.total) > 0 then
        table.insert(parts, T(_("%1 of %2 library books compared"), count(result.processed), count(result.total)))
    end
    local skipped = count(result.skipped)
    if skipped > 0 then table.insert(parts, T(_("%1 skipped"), skipped)) end
    if result.duplicates and result.duplicates > 0 then
        table.insert(parts, T(_("%1 duplicate matches left unlinked"), result.duplicates))
    end
    return table.concat(parts, " · ")
end

local function progressText(result)
    if result.phase == "catalog" then
        return T(_("Comparing with Enve Library…\n%1"), summaryOf(result))
    end
    return T(N_("Checking files on this device…\n1 file checked", "Checking files on this device…\n%1 files checked",
        count(result.checked)), count(result.checked))
end

local function validMatch(match)
    return type(match) == "table" and type(match.book) == "table" and type(match.file) == "table"
        and type(match.path) == "string" and match.path ~= ""
end

local Review = Menu:extend{
    covers_fullscreen = true,
    is_borderless = true,
    is_popout = false,
    title_bar_fm_style = true,
    title_bar_left_icon = "appbar.menu",
    title_shrink_font_to_fit = true,
}

function Review:init()
    self.title = _("Books found on device")
    self.header = { header = true }
    self.item_table = { self.header }
    if self.limited then table.insert(self.item_table, { text = LIMITED, dim = true, inert = true }) end
    for __, entry in ipairs(self.entries) do table.insert(self.item_table, entry) end
    self:decorate()
    self.onLeftButtonTap = function() self:showActions() end
    Menu.init(self)
end

function Review:decorate()
    local selected, open = 0, 0
    for __, entry in ipairs(self.entries) do
        if entry.selected then selected = selected + 1 end
        if entry.state ~= "linked" then open = open + 1 end
        if entry.state == "linked" then
            entry.mandatory = _("Linked")
        elseif entry.selected then
            entry.mandatory = entry.state == "failed" and T(_("Failed %1"), CHECK) or CHECK
        else
            entry.mandatory = entry.state == "failed" and _("Failed") or nil
        end
        entry.dim = entry.state == "linked" or nil
    end
    self.selected = selected
    if selected > 0 then
        self.header.text = T(N_("Link 1 selected book…", "Link %1 selected books…", selected), selected)
    elseif open > 0 then
        self.header.text = _("Tap books to select them. Nothing is linked until you confirm.")
    else
        self.header.text = _("All found books are linked")
    end
    self.header.dim = selected == 0 or nil
end

function Review:redraw()
    self:decorate()
    self:switchItemTable(nil, nil, -1)
end

function Review:present(widget)
    self:dismiss()
    self.dialog = widget
    UIManager:show(widget)
end

function Review:dismiss()
    if self.dialog then
        UIManager:close(self.dialog)
        self.dialog = nil
    end
end

function Review:onMenuSelect(item)
    if self.run or item.inert then return true end
    if item.header then
        if self.selected > 0 then self:confirm() end
    elseif item.match and item.state ~= "linked" then
        item.selected = not item.selected or nil
        self:redraw()
    end
    return true
end

function Review:onMenuHold(item)
    if self.run or not item.match then return true end
    local match = item.match
    local lines = {
        T(_("On this device · %1"), basename(match.path)),
        T(_("In Enve Library · %1"), bookLabel(match.book)),
        labels.file(match.file),
    }
    if item.message then table.insert(lines, item.message) end
    notify(table.concat(lines, "\n\n"))
    return true
end

function Review:setAll(selected)
    self:dismiss()
    for __, entry in ipairs(self.entries) do
        entry.selected = selected and entry.state ~= "linked" or nil
    end
    self:redraw()
end

function Review:showActions()
    if self.run then return end
    self:present(ButtonDialog:new{
        tap_close_callback = function() self.dialog = nil end,
        buttons = {
            {{ text = _("Select all"), callback = function() self:setAll(true) end }},
            {{ text = _("Clear selection"), enabled = self.selected > 0, callback = function() self:setAll(false) end }},
            {{ text = self.header.text, enabled = self.selected > 0, callback = function()
                self:dismiss()
                self:confirm()
            end }},
        },
    })
end

function Review:confirm()
    local jobs = {}
    for __, entry in ipairs(self.entries) do
        if entry.selected then table.insert(jobs, { entry = entry, state = "pending" }) end
    end
    self:present(ConfirmBox:new{
        text = T(N_("Link 1 book on this device to Enve Library for sync?",
            "Link %1 books on this device to Enve Library for sync?", #jobs), #jobs)
            .. "\n\n" .. _("Files stay where they are and aren't changed or uploaded. Stopping takes effect after the current book."),
        ok_text = _("Link"),
        ok_callback = function()
            self.dialog = nil
            if self.run then return end
            self.run = { jobs = jobs, position = 0 }
            self:schedule()
        end,
        cancel_callback = function() self.dialog = nil end,
    })
end

function Review:schedule()
    local run = self.run
    run.task = function()
        run.task = nil
        self:step()
    end
    UIManager:scheduleIn(YIELD_SECONDS, run.task)
end

function Review:step()
    local run = self.run
    local job = run.jobs[run.position + 1]
    if not job then return self:finish() end
    run.position = run.position + 1
    local entry = job.entry
    self:present(ButtonDialog:new{
        title = T(_("Linking %1 of %2\n%3\n\nStopping takes effect after the current book."),
            run.position, #run.jobs, basename(entry.match.path)),
        dismissable = false,
        tap_close_callback = function()
            self.dialog = nil
            self:finish()
        end,
        buttons = {{{ text = _("Stop"), callback = function() self:finish() end }}},
    })
    UIManager:forceRePaint()

    local ok, result = pcall(self.api.adopt, entry.match)
    if ok and result == true then
        job.state = "linked"
        entry.state, entry.selected, entry.message = "linked", nil, nil
        self.dirty = true
    else
        job.state = "failed"
        entry.state = "failed"
        entry.message = reason(not ok and result or nil, true)
        if not ok and (result == 401 or result == 403) then
            run.halted = reason(result, true)
            return self:finish()
        end
    end
    self:schedule()
end

function Review:finish()
    local run = self.run
    if run.task then
        UIManager:unschedule(run.task)
        run.task = nil
    end
    self:dismiss()
    self:redraw()
    self:notifyChanged()

    local linked, failed, pending = 0, 0, 0
    for __, job in ipairs(run.jobs) do
        if job.state == "linked" then linked = linked + 1
        elseif job.state == "failed" then failed = failed + 1
        else pending = pending + 1 end
    end
    local parts = {}
    if linked > 0 then table.insert(parts, T(N_("1 linked", "%1 linked", linked), linked)) end
    if failed > 0 then table.insert(parts, T(N_("1 failed", "%1 failed", failed), failed)) end
    if pending > 0 then table.insert(parts, T(N_("1 not started", "%1 not started", pending), pending)) end
    local lines = { table.concat(parts, " · ") }
    if run.halted then
        table.insert(lines, run.halted)
    else
        local shown = 0
        for __, job in ipairs(run.jobs) do
            if job.state == "failed" then
                shown = shown + 1
                if shown > MAX_FAILURES_SHOWN then
                    table.insert(lines, T(_("…and %1 more"), failed - MAX_FAILURES_SHOWN))
                    break
                end
                table.insert(lines, T(_("• %1: %2"), basename(job.entry.match.path), job.entry.message))
            end
        end
    end
    if failed + pending > 0 then table.insert(lines, _("Unfinished books stay selected. Choose Link again to retry.")) end

    self:present(ButtonDialog:new{
        title = table.concat(lines, "\n"),
        title_align = "left",
        tap_close_callback = function()
            self.dialog = nil
            self.run = nil
        end,
        buttons = {{{ text = _("Done"), callback = function()
            self:dismiss()
            self.run = nil
        end }}},
    })
end

function Review:notifyChanged()
    if self.dirty then
        self.dirty = false
        self.changed()
    end
end

function Review:onCloseAllMenus()
    if self.run and self.run.task then UIManager:unschedule(self.run.task) end
    self.run = nil
    self:dismiss()
    UIManager:close(self)
    self:notifyChanged()
    self.api, self.changed = nil, nil
    return true
end

local function review(api, result, changed)
    local entries = {}
    if type(result.items) == "table" then
        for __, match in ipairs(result.items) do
            if validMatch(match) then
                table.insert(entries, {
                    text = T(_("%1 → %2"), basename(match.path), bookLabel(match.book)),
                    match = match,
                })
            end
        end
    end
    if #entries == 0 then
        local lines = { _("No new matches were found in this folder."), summaryOf(result) }
        if result.limited == true then table.insert(lines, LIMITED) end
        return notify(table.concat(lines, "\n\n"))
    end
    UIManager:show(Review:new{
        entries = entries, api = api, changed = changed,
        subtitle = summaryOf(result), limited = result.limited == true,
    })
end

local function scanFolder(api, folder, changed)
    local ok, scan = pcall(api.discovery, folder)
    if not ok then return notify(reason(scan)) end
    local dialog, task, text

    local function close()
        if task then UIManager:unschedule(task) end
        if dialog then UIManager:close(dialog) end
        if scan then scan.close() end
        task, dialog, scan = nil, nil, nil
    end

    local function stop()
        close()
        notify(_("Scan stopped. Nothing was linked."))
    end

    local function show(next_text)
        if next_text == text then return end
        text = next_text
        local previous = dialog
        dialog = ButtonDialog:new{
            title = T(_("%1\n\nNothing is linked until you review the results."), text),
            dismissable = false,
            tap_close_callback = function()
                dialog = nil
                stop()
            end,
            buttons = {{{ text = _("Stop"), callback = stop }}},
        }
        UIManager:show(dialog)
        if previous then UIManager:close(previous) end
        UIManager:forceRePaint()
    end

    local function step()
        task = nil
        local stepped, result = pcall(scan.step, scan)
        if not stepped then
            close()
            return notify(reason(result))
        end
        if type(result) ~= "table" then
            close()
            return notify(reason())
        end
        if result.phase == "done" then
            close()
            return review(api, result, changed)
        end
        show(progressText(result))
        task = step
        UIManager:scheduleIn(YIELD_SECONDS, task)
    end

    show(_("Preparing to check this folder…"))
    task = step
    UIManager:scheduleIn(YIELD_SECONDS, task)
end

return {
    open = function(api, changed)
        local started = false
        UIManager:show(require("ui/widget/pathchooser"):new{
            select_directory = true,
            select_file = false,
            show_files = false,
            path = G_reader_settings:readSetting("download_dir") or G_reader_settings:readSetting("lastdir"),
            onConfirm = function(folder)
                if started or type(folder) ~= "string" or folder == "" then return end
                UIManager:show(ConfirmBox:new{
                    text = T(_("Find Enve Library books in %1 and its subfolders?\n\nOnly file sizes and partial checksums are sent to this server. File names, folder paths and book contents stay on this device. Books on this device aren't changed, and nothing is linked until you confirm."),
                        folder),
                    ok_text = _("Scan"),
                    ok_callback = function()
                        if started then return end
                        started = true
                        scanFolder(api, folder, changed)
                    end,
                })
            end,
        })
    end,
}
