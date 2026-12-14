-- SPDX-License-Identifier: AGPL-3.0-only
local ButtonDialog = require("ui/widget/buttondialog")
local ConfirmBox = require("ui/widget/confirmbox")
local InfoMessage = require("ui/widget/infomessage")
local InputDialog = require("ui/widget/inputdialog")
local Menu = require("ui/widget/menu")
local TextViewer = require("ui/widget/textviewer")
local UIManager = require("ui/uimanager")
local ffiUtil = require("ffi/util")
local _ = require("gettext")
local labels = require("enve_labels")
local T = ffiUtil.template

local FILL_REQUESTS = 5
local MAX_PAGES = 10
local MAX_FILE_CHOICES = 12
local MAX_QUERY = 200

local LOAD_FAILED = _("Enve Library couldn't load this list. Check your connection and try again.")
local BOOK_FAILED = _("Enve Library couldn't load this book. Check your connection and try again.")
local DOWNLOAD_FAILED = _("Enve Library couldn't download this book.")
local OPEN_FAILED = _("Enve Library couldn't open this book.")

local function cleanText(s, max)
    if type(s) ~= "string" then return nil end
    s = s:gsub("\r\n?", "\n"):gsub("[%z\1-\8\11-\31\127]", ""):gsub("\n\n\n+", "\n\n")
    if not s:find("%S") then return nil end
    return labels.truncate(s, max)
end

local function notify(text)
    UIManager:show(InfoMessage:new{ text = text })
end

local function busy(text, fn, ...)
    local info = InfoMessage:new{ text = text }
    UIManager:show(info)
    UIManager:forceRePaint()
    local ok, a, b = pcall(fn, ...)
    UIManager:close(info)
    return ok, a, b
end

local function percentOf(book)
    local n = tonumber(book.progress)
    if not n or n ~= n or n <= 0 then return nil end
    return math.floor(math.min(n, 100) + 0.5)
end

local function filesOf(book)
    local files = {}
    if type(book.files) == "table" then
        for __, file in ipairs(book.files) do
            if type(file) == "table" then table.insert(files, file) end
        end
    end
    return files
end

local Catalog = Menu:extend{
    covers_fullscreen = true,
    is_borderless = true,
    is_popout = false,
    title_bar_fm_style = true,
    title_bar_left_icon = "appbar.menu",
    title_shrink_font_to_fit = true,
}

function Catalog:init()
    self.root = {
        kind = "root",
        title = _("Enve Library"),
        entries = {
            { text = _("Continue reading"), action = function()
                self:pushBooks(_("Continue reading"), { section = "continue" })
            end },
            { text = _("Recently added"), action = function()
                self:pushBooks(_("Recently added"), { section = "recent" })
            end },
            { text = _("On device"), action = function() self:pushLocal() end },
            { text = _("Not on device"), action = function()
                self:pushBooks(_("Not on device"), { section = "recent" }, _("Recently added, not downloaded"), true)
            end },
            { text = _("Find books on device"), action = function()
                require("enve_discovery").open(self.api, function() self:updateDownloads() end)
            end },
            { text = _("Browse by title"), action = function()
                self:pushBooks(_("Browse by title"), { section = "title" })
            end },
            { text = _("Search"), action = function() self:promptSearch() end },
            { text = _("Libraries"), action = function()
                self:pushFacets(_("Libraries"), "libraries", "library")
            end },
            { text = _("Collections"), action = function()
                self:pushFacets(_("Collections"), "collections", "collection")
            end },
            { text = _("Smart shelves"), action = function()
                self:pushFacets(_("Smart shelves"), "smart", "smart")
            end },
            { text = _("Formats"), action = function() self:pushFormats() end },
            { text = _("Authors"), action = function() self:pushIndex(_("Authors"), "author") end },
            { text = _("Series"), action = function() self:pushIndex(_("Series"), "series") end },
            { text = _("Genres"), action = function() self:pushIndex(_("Genres"), "genre") end },
            { text = _("Tags"), action = function() self:pushIndex(_("Tags"), "tag") end },
            { text = _("Publishers"), action = function() self:pushIndex(_("Publishers"), "publisher") end },
            { text = _("Languages"), action = function() self:pushIndex(_("Languages"), "language") end },
        },
    }
    self.title = self.root.title
    self.item_table = self:itemsFor(self.root)
    self.onLeftButtonTap = function() self:showActions() end
    Menu.init(self)
end

function Catalog:current()
    return self.paths[#self.paths] or self.root
end

function Catalog:canLoadMore(view)
    return view.next ~= nil and view.pages < MAX_PAGES
end

function Catalog:itemsFor(view)
    local items = {}
    if view == self.root then
        local count = #self.api.pending()
        if count > 0 then
            table.insert(items, { text = T(_("Unfinished downloads (%1)"), count), action = function()
                require("enve_batch").open(self.api.pending(), self.api, function()
                    self:updateDownloads()
                end, true)
            end })
        end
    end
    if view.start and view.start > 0 then
        table.insert(items, { text = _("Previous results"), action = function()
            self:load(view, math.max(0, view.start - MAX_PAGES))
            self:show(view)
        end })
    end
    for __, entry in ipairs(view.entries) do
        if entry.book then
            entry.bold = view.local_ids and view.local_ids[entry.book.id] or nil
        end
        table.insert(items, entry)
    end
    if view.kind == "books" or view.kind == "facets" then
        if self:canLoadMore(view) then
            table.insert(items, { text = _("Load more…"), load_more = true })
        elseif view.next then
            table.insert(items, { text = _("Next results"), action = function()
                self:load(view, view.next)
                self:show(view)
            end })
        elseif #items == 0 then
            table.insert(items, { text = _("Nothing here yet"), dim = true, inert = true })
        end
    elseif view.kind == "local" and #items == 0 then
        table.insert(items, { text = _("No downloaded books"), dim = true, inert = true })
    end
    return items
end

function Catalog:show(view, itemnumber)
    self:switchItemTable(view.title, self:itemsFor(view), itemnumber, nil, view.subtitle or "")
end

function Catalog:firstItemOfSavedPage(view)
    return view.menu_page and (view.menu_page - 1) * (self.perpage or 1) + 1 or nil
end

function Catalog:push(view)
    self:current().menu_page = self.page
    table.insert(self.paths, view)
    self:load(view)
    self:show(view)
end

function Catalog:pushBooks(title, body, subtitle, remote_only)
    self:push{ kind = "books", title = title, subtitle = subtitle, body = body, remote_only = remote_only }
end

function Catalog:pushFacets(title, section, key)
    self:push{ kind = "facets", title = title, body = { section = section }, key = key }
end

function Catalog:pushIndex(title, field, query)
    self:push{ kind = "facets", title = title, subtitle = query,
        body = { section = "facets", field = field, q = query } }
end

function Catalog:pushLocal()
    self:push{ kind = "local", title = _("On device"), entries = {} }
end

function Catalog:pushFormats()
    local entries = {}
    for __, format in ipairs{ "EPUB", "PDF", "CBX" } do
        table.insert(entries, { text = format, action = function()
            self:pushBooks(format, { section = "title", format = format })
        end })
    end
    self:push{ kind = "static", title = _("Formats"), entries = entries }
end

function Catalog:localIds()
    local ids = {}
    local ok, books = pcall(self.api.localBooks)
    if ok and type(books) == "table" then
        for __, book in ipairs(books) do
            if type(book) == "table" and book.id ~= nil and self:hasLocalFile(book) then
                ids[book.id] = true
            end
        end
    end
    return ids
end

function Catalog:localPath(file)
    local ok, path = pcall(self.api.path, file)
    return ok and type(path) == "string" and path ~= "" and path or nil
end

function Catalog:hasLocalFile(book)
    for __, file in ipairs(filesOf(book)) do
        if self:localPath(file) then return true end
    end
    return false
end

function Catalog:bookEntry(book)
    local authors = labels.authors(book)
    local percent = percentOf(book)
    local title = labels.title(book)
    if self:current().body and self:current().body.field == "series" and tonumber(book.seriesIndex) then
        title = tostring(book.seriesIndex) .. " · " .. title
    end
    return {
        text = authors and T(_("%1 — %2"), title, authors) or title,
        mandatory = percent and percent .. "%" or nil,
        book = book,
    }
end

function Catalog:load(view, start)
    if view.kind == "books" or view.kind == "facets" then
        view.entries, view.next, view.pages, view.start = {}, start or 0, 0, start or 0
        if view.kind == "books" then view.local_ids = self:localIds() end
        self:fill(view, self.perpage or 14)
    elseif view.kind == "local" then
        view.entries = {}
        local ok, books = pcall(self.api.localBooks)
        if not ok or type(books) ~= "table" then
            notify(LOAD_FAILED)
            return
        end
        for __, book in ipairs(books) do
            if type(book) == "table" and book.id ~= nil then
                table.insert(view.entries, self:bookEntry(book))
            end
        end
    end
end

function Catalog:entryFor(view, raw)
    if type(raw) ~= "table" or not labels.validId(raw.id) then return nil end
    if view.kind == "facets" then
        local name = labels.clean(raw.name, 120)
        return name and { text = name, mandatory = tonumber(raw.bookCount) and tostring(raw.bookCount),
            facet = { id = raw.id, name = name } } or nil
    end
    if view.remote_only and view.local_ids[raw.id] then return nil end
    return self:bookEntry(raw)
end

function Catalog:fill(view, want)
    local requests = 0
    local ok, failure = busy(_("Loading…"), function()
        while self:canLoadMore(view) and #view.entries < want and requests < FILL_REQUESTS do
            local page = view.next
            local body = { page = page }
            for k, v in pairs(view.body) do body[k] = v end
            requests = requests + 1
            local result = self.api.query(body)
            if type(result) ~= "table" or type(result.items) ~= "table" then
                error("malformed page", 0)
            end
            view.pages = view.pages + 1
            for __, raw in ipairs(result.items) do
                local entry = self:entryFor(view, raw)
                if entry then table.insert(view.entries, entry) end
            end
            local n = result.next
            view.next = type(n) == "number" and n == math.floor(n) and n > page and n or nil
        end
    end)
    if not ok then notify(failure == 403 and _("Create a key with catalog access in Reader connections.") or LOAD_FAILED) end
end

function Catalog:loadMore()
    local view = self:current()
    local before = #view.entries
    self:fill(view, before + (self.perpage or 14))
    self:show(view, before + (view.start > 0 and 2 or 1))
end

function Catalog:refresh()
    local view = self:current()
    if view.kind == "root" or view.kind == "static" then return end
    self:load(view, view.start)
    self:show(view)
end

function Catalog:onMenuSelect(item)
    if item.inert then
        return true
    elseif item.load_more then
        self:loadMore()
    elseif item.action then
        item.action()
    elseif item.book then
        if self:current().kind == "local" then self:showDetail(item.book, true)
        else self:showBook(item.book) end
    elseif item.facet then
        local view = self:current()
        local body = { section = "title" }
        if view.key then body[view.key] = item.facet.id
        else body.field, body.value = view.body.field, item.facet.id end
        self:pushBooks(item.facet.name, body, view.title)
    end
    return true
end

function Catalog:onMenuHold(item)
    return self:onMenuSelect(item)
end

function Catalog:onNextPage()
    local view = self:current()
    if self.page >= self.page_num and self:canLoadMore(view) then
        self:loadMore()
        return true
    end
    return Menu.onNextPage(self)
end

function Catalog:onReturn()
    table.remove(self.paths)
    local view = self:current()
    self:show(view, self:firstItemOfSavedPage(view))
    return true
end

function Catalog:onHoldReturn()
    self.paths = {}
    self:show(self.root, self:firstItemOfSavedPage(self.root))
    return true
end

function Catalog:onClose()
    if #self.paths > 0 then return self:onReturn() end
    return self:onCloseAllMenus()
end

function Catalog:loadedBooks()
    local books = {}
    for _, entry in ipairs(self:current().entries) do
        if entry.book then table.insert(books, entry.book) end
    end
    return books
end

function Catalog:updateDownloads()
    local ids = self:localIds()
    for _, view in ipairs(self.paths) do
        if view.local_ids then view.local_ids = ids end
        if view.remote_only then
            for i = #view.entries, 1, -1 do
                if ids[view.entries[i].book.id] then table.remove(view.entries, i) end
            end
        elseif view.kind == "local" then
            self:load(view)
        end
    end
    self:show(self:current(), self:getFirstVisibleItemIndex())
end

function Catalog:chooseOrder()
    local view = self:current()
    local dialog
    local options = {
        { _("Title"), "title" }, { _("Author"), "authorName" }, { _("Series order"), "seriesName" },
        { _("Recently added"), "addedOn" }, { _("Newest release"), "publishedDate" },
    }
    local buttons = {}
    for _, item in ipairs(options) do
        local order = item[2]
        table.insert(buttons, {{text = item[1], callback = function()
            UIManager:close(dialog)
            view.body.order = order
            self:load(view)
            self:show(view)
        end}})
    end
    dialog = ButtonDialog:new{ title = _("Sort books"), buttons = buttons }
    UIManager:show(dialog)
end

function Catalog:showActions()
    local view = self:current()
    local listing = view.kind == "books"
    local indexed = view.kind == "facets" and view.body.field
    local dialog
    local function action(text, run, enabled)
        return {text = text, enabled = enabled ~= false, callback = function()
            UIManager:close(dialog)
            run()
        end}
    end
    local buttons = {
        {action(_("Refresh"), function() self:refresh() end, view.kind ~= "root" and view.kind ~= "static")},
        {action(indexed and T(_("Search %1"), view.title) or _("Search"),
            function() self:promptSearch(indexed and view) end)},
        {action(_("Dashboard"), function() self:onHoldReturn() end, #self.paths > 0)},
    }
    if listing and #view.entries > 0 then
        table.insert(buttons, 1, {
            action(_("Covers"), function()
                local first = self:getFirstVisibleItemIndex() - (view.start > 0 and 1 or 0)
                require("enve_gallery").open(self:loadedBooks(), self.api, function(book)
                    self:showBook(book)
                end, math.max(1, math.min(first, #view.entries)))
            end),
            action(_("Download several"), function()
                require("enve_batch").open(self:loadedBooks(), self.api, function()
                    if self:current() == view then self:updateDownloads() end
                end)
            end),
        })
        if view.body.section ~= "continue" then
            table.insert(buttons, 2, {action(_("Sort books"), function() self:chooseOrder() end)})
        end
    end
    dialog = ButtonDialog:new{ buttons = buttons }
    UIManager:show(dialog)
end

function Catalog:promptSearch(index)
    local dialog
    dialog = InputDialog:new{
        title = index and T(_("Search %1"), index.title) or _("Search Enve Library"),
        input_hint = index and index.title or _("Title, author or series"),
        buttons = {{
            {
                text = _("Cancel"),
                id = "close",
                callback = function() UIManager:close(dialog) end,
            },
            {
                text = _("Search"),
                is_enter_default = true,
                callback = function()
                    local q = labels.clean(dialog:getInputText(), index and 96 or MAX_QUERY)
                    if not q then return end
                    UIManager:close(dialog)
                    if index then self:pushIndex(index.title, index.body.field, q)
                    else self:pushBooks(_("Search"), { section = "title", q = q }, q) end
                end,
            },
        }},
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Catalog:showBook(summary)
    local ok, book = busy(_("Loading…"), self.api.query, { section = "book", id = summary.id })
    if ok and type(book) == "table" and book.id ~= nil then
        self:showDetail(book)
    elseif summary.title or #filesOf(summary) > 0 then
        self:showDetail(summary, true)
    else
        notify(BOOK_FAILED)
    end
end

function Catalog:related(book)
    local entries = {}
    local function add(field, label, value)
        local name = labels.clean(value, 120)
        if not name then return end
        table.insert(entries, { text = name, mandatory = label, action = function()
            self:pushBooks(name, {section = "title", field = field, value = value}, label)
        end })
    end
    add("series", _("Series"), book.series)
    for __, name in ipairs(book.authors or {}) do add("author", _("Author"), name) end
    for __, name in ipairs(book.genres or {}) do add("genre", _("Genre"), name) end
    add("publisher", _("Publisher"), book.publisher)
    return entries
end

function Catalog:showDetail(book, offline)
    local lines = { labels.title(book) }
    local authors = labels.authors(book)
    if authors then table.insert(lines, T(_("by %1"), authors)) end
    local series = labels.clean(book.series, 120)
    if series and tonumber(book.seriesIndex) then series = series .. " #" .. tostring(book.seriesIndex) end
    if series then table.insert(lines, T(_("Series: %1"), series)) end
    local facts = {}
    local publisher = labels.clean(book.publisher, 72)
    if publisher then table.insert(facts, publisher) end
    if tonumber(book.year) then table.insert(facts, tostring(book.year)) end
    if tonumber(book.pages) then table.insert(facts, T(_("%1 pages"), book.pages)) end
    if #facts > 0 then table.insert(lines, table.concat(facts, " · ")) end
    local library = labels.clean(book.library, 80)
    if library then table.insert(lines, library) end
    local percent = percentOf(book)
    local status = labels.clean(book.status, 30)
    if status then status = status:gsub("_", " "):gsub("^%l", string.upper) end
    table.insert(lines, percent and (status or _("Progress")) .. " · " .. percent .. "%" or status or _("Not started"))

    local formats, on_device, downloadable = {}, {}, {}
    for __, file in ipairs(filesOf(book)) do
        table.insert(formats, labels.format(file))
        local path = self:localPath(file)
        if path then table.insert(on_device, { file = file, path = path }) end
        if not path and not offline and file.downloadable == true then table.insert(downloadable, file) end
    end
    if #formats > 0 then table.insert(lines, T(_("Formats: %1"), table.concat(formats, ", "))) end
    if #on_device > 0 then table.insert(lines, _("On this device")) end
    if offline then table.insert(lines, _("Showing saved details")) end

    local description = cleanText(book.description, 20000)
    local related = not offline and self:related(book) or {}
    local dialog
    dialog = ButtonDialog:new{
        title = table.concat(lines, "\n"),
        title_align = "left",
        buttons = {
            {
                {
                    text = _("Description"),
                    enabled = description ~= nil,
                    callback = function()
                        UIManager:show(TextViewer:new{
                            title = labels.title(book),
                            title_multilines = true,
                            text = description,
                            text_type = "book_info",
                        })
                    end,
                },
                {
                    text = _("Refresh"),
                    callback = function()
                        UIManager:close(dialog)
                        self:showBook(book)
                    end,
                },
            },
            {
                {
                    text = _("Open"),
                    enabled = #on_device > 0,
                    callback = function()
                        UIManager:close(dialog)
                        self:chooseFile(_("Open which edition?"), on_device, function(choice)
                            return labels.file(choice.file)
                        end, function(choice)
                            self:openPath(choice.path)
                        end)
                    end,
                },
                {
                    text = _("Download…"),
                    enabled = #downloadable > 0,
                    callback = function()
                        UIManager:close(dialog)
                        self:chooseFile(_("Download which edition?"), downloadable, labels.file, function(file)
                            self:confirmDownload(book, file)
                        end)
                    end,
                },
            },
            {{
                text = _("Related books"),
                enabled = #related > 0,
                callback = function()
                    UIManager:close(dialog)
                    self:push{kind = "static", title = _("Related books"), entries = related}
                end,
            }},
        },
    }
    UIManager:show(dialog)
end

function Catalog:chooseFile(title, choices, label, callback)
    if #choices == 1 then
        callback(choices[1])
        return
    end
    local dialog
    local buttons = {}
    for i = 1, math.min(#choices, MAX_FILE_CHOICES) do
        local choice = choices[i]
        table.insert(buttons, {{
            text = label(choice),
            align = "left",
            callback = function()
                UIManager:close(dialog)
                callback(choice)
            end,
        }})
    end
    table.insert(buttons, {{
        text = _("Cancel"),
        callback = function() UIManager:close(dialog) end,
    }})
    dialog = ButtonDialog:new{ title = title, buttons = buttons }
    UIManager:show(dialog)
end

function Catalog:confirmDownload(book, file)
    UIManager:show(ConfirmBox:new{
        text = T(_("%1\n\nDownload %2 to this device and link it for sync?"), labels.title(book), labels.file(file)),
        ok_text = _("Download"),
        ok_callback = function() self:download(book, file) end,
    })
end

function Catalog:download(book, file)
    local ok, path, message = busy(_("Downloading…"), self.api.download, book, file)
    if not ok then
        notify(DOWNLOAD_FAILED)
        return
    end
    if type(path) ~= "string" or path == "" then
        notify(labels.clean(message, 160) or DOWNLOAD_FAILED)
        return
    end
    self:updateDownloads()
    UIManager:show(ConfirmBox:new{
        text = T(_("%1 is on this device."), labels.title(book)),
        ok_text = _("Open"),
        cancel_text = _("Later"),
        ok_callback = function() self:openPath(path) end,
    })
end

function Catalog:openPath(path)
    self:onCloseAllMenus()
    if not pcall(self.api.open, path) then notify(OPEN_FAILED) end
end

return {
    open = function(_ui, api)
        UIManager:show(Catalog:new{ api = api })
    end,
}
