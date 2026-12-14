package.path = "koreader/enve.koplugin/?.lua;" .. package.path
local shown
local widget = {}
function widget:extend(child)
    return setmetatable(child, { __index = self })
end
function widget:new(props)
    local item = self:extend(props)
    if item.init then item:init() end
    return item
end
local Menu = widget:extend{}
function Menu:init()
    self.paths, self.page, self.page_num, self.perpage = {}, 1, 1, 8
end
function Menu:switchItemTable(title, items)
    self.title, self.item_table = title, items
end
function Menu:onCloseAllMenus() shown = nil end
function Menu:getFirstVisibleItemIndex() return 1 end
package.loaded["ui/widget/menu"] = Menu
for _, name in ipairs({"buttondialog", "confirmbox", "infomessage", "inputdialog", "textviewer"}) do
    package.loaded["ui/widget/" .. name] = widget
end
package.loaded["ui/uimanager"] = {
    show = function(_, item) shown = item end,
    close = function() shown = nil end,
    forceRePaint = function() end,
}
package.loaded["gettext"] = function(s) return s end
package.loaded["ffi/util"] = {template = function(s, ...)
    local args = {...}
    return (s:gsub("%%(%d)", function(i) return args[tonumber(i)] end))
end}

local doc, version = string.rep("a", 32), string.rep("b", 64)
local file = {id = 11, version = version, filename = "Sea.epub", format = "epub", downloadable = true}
local book = {id = 5, title = "Sea", authors = {"Sky"}, files = {file}, progress = 42}
local settings = {custom_server = "https://example.org/api/koreader/", username = "enve", userkey = doc}
local path, opened, files = nil, nil, {}
G_reader_settings = {
    download_dir = "/books",
    readSetting = function(self, k) return self[k] end,
    saveSetting = function(self, k, v) self[k] = v end,
    flush = function() end,
}
package.loaded["libs/libkoreader-lfs"] = {
    mkdir = function(dir) if files[dir] then return nil end; files[dir] = "directory"; return true end,
    rmdir = function(dir) files[dir] = nil end,
    attributes = function(p) return files[p] end,
}
package.loaded["util"] = {
    getSafeFilename = function(s) return s end,
    partialMD5 = function(p) assert(files[p]); return doc end,
}
local old_open, old_remove, old_rename = io.open, os.remove, os.rename
io.open = function(p)
    assert(not files[p])
    files[p] = "file"
    return {write = function(_, data) assert(data == "book"); return true end, close = function() return true end}
end
os.remove = function(p) files[p] = nil end
os.rename = function(a, b)
    assert(files[a] and not files[b])
    files[a], files[b], path = nil, "file", b
    return true
end

local response, request, fault, timeout
package.loaded["ffi/sha2"] = {md5 = function(s) return s == "Sea.epub" and doc or (s == "https://example.org/api/koreader\n" .. doc and "account" or "other") end}
package.loaded["json"] = {
    encode = function(body) request = body; return "data" end,
    decode = function() return response end,
}
package.loaded["ltn12"] = {source = {string = function(s) return s end}}
package.loaded["socketutil"] = {
    set_timeout = function() assert(not timeout); timeout = true end,
    reset_timeout = function() timeout = false end,
}
package.loaded["socket.http"] = {request = function(q)
    assert(timeout and not q.redirect and q.headers["x-auth-key"] == doc and q.headers["x-auth-user"] == "enve")
    if q.method == "GET" then
        if q.url == settings.custom_server .. "catalog/5/cover" then
            q.sink(fault == "html" and "<html>" or "\255\216\255abc")
            return 1, 200, {["content-length"] = fault == "truncated" and "9" or "6"}
        end
        assert(q.url == settings.custom_server .. "catalog/5/11/" .. version)
        if type(fault) == "number" then return 1, fault end
        q.sink("book")
        if fault == "network" then error("offline") end
        return 1, 200, {["content-length"] = fault == "partial" and "10" or "4"}
    end
    assert(q.url == settings.custom_server .. "catalog")
    if request.section == "link" then
        assert(request.document == doc and request.version == version and request.fileId == 11)
        if fault == "link" then return 1, 409 end
        response = {document = doc}
    elseif request.section == "book" then
        response = book
    elseif request.section == "libraries" then
        response = {items = {{id = 7, name = "Home"}}}
    else
        response = request.page == 0 and {items = {}, next = 1} or {items = {book}}
    end
    q.sink("reply")
    return 1, 200, {}
end}

local ui = {document = {}, kosync = {settings = settings}, switchDocument = function(_, p) opened = p end}
local connect = require("enve_connection")
local api = connect(ui).catalog()
settings.checksum_method = 1
local ok, denied = pcall(api.discovery, "/books")
assert(not ok and denied == 422)
assert(select(2, pcall(api.adopt, {})) == 422)
settings.checksum_method = nil
assert(api.cover(5) == "\255\216\255abc")
fault = "html"
assert(api.cover(5) == nil)
fault = "truncated"
assert(not pcall(api.cover, 5))
for _, kind in ipairs({"partial", "network", "link"}) do
    fault = kind
    assert(not api.download(book, file))
    assert(next(files) == nil and not timeout)
end
fault = nil
file.filename = "../bad.epub"
assert(not api.download(book, file) and not next(files))
file.filename = "code.lua"
assert(not api.download(book, file) and not next(files))
file.filename = "Sea.epub"
require("enve_catalog").open(ui, api)
local menu = shown
local function select(i) menu:onMenuSelect(menu.item_table[i]) end
assert(#menu.item_table == 17 and menu.item_table[5].text == "Find books on device")
local launched
package.loaded["enve_discovery"] = {open = function(connection) launched = connection end}
select(5)
assert(launched == api)
local original = api.query
api.query = function(body)
    request = body
    if request.section == "book" then return book end
    if request.section == "facets" then
        return {items = {{name = "North, South", id = "North, South", bookCount = 2}}}
    end
    return {items = {book}}
end
select(13)
assert(request.field == "series" and menu.item_table[1].mandatory == "2")
select(1)
assert(request.field == "series" and request.value == "North, South")
menu:showActions()
shown.buttons[2][1].callback()
shown.buttons[2][1].callback()
assert(request.order == "authorName" and request.value == "North, South")
local gallery, batch
package.loaded["enve_gallery"] = {open = function(books, connection, callback, first)
    assert(first == 1 and connection == api and #books == 1)
    gallery = books[1].title
end}
package.loaded["enve_batch"] = {open = function(books, connection, changed)
    assert(connection == api and #books == 1)
    batch = books[1].title
    changed()
end}
menu:showActions()
shown.buttons[1][1].callback()
menu:showActions()
shown.buttons[1][2].callback()
assert(gallery == "Sea" and batch == "Sea")
select(1)
shown.buttons[3][1].callback()
assert(menu.item_table[1].text == "Sky")
select(1)
assert(request.field == "author" and request.value == "Sky")
menu:onHoldReturn()
api.query = original
select(8)
select(1)
assert(request.library == 7 and request.page == 1)
assert(menu.item_table[1].mandatory == "42%")
select(1)
shown.buttons[2][2].callback()
assert(not next(files))
shown.ok_callback()
assert(api.path(file) == path and path:match("/Sea.epub$"))
shown.ok_callback()
assert(opened == path)
assert(#api.localBooks() == 1)
assert(api.download(book, file) == path)
require("enve_catalog").open(ui, api)
menu = shown
select(4)
assert(menu.item_table[1].inert)
menu:onReturn()
select(3)
assert(menu.item_table[1].book.id == 5)
files[path] = nil
assert(#api.localBooks() == 0)
menu:onHoldReturn()
api.query = function(body)
    request = body
    return {items = {book}, next = body.page + 1}
end
select(6)
assert(request.page == 4)
select(#menu.item_table)
assert(request.page == 9)
select(#menu.item_table)
assert(request.page == 14 and menu.item_table[1].text == "Previous results")
select(1)
assert(request.page == 4)
api.saveQueue({book})
assert(#connect(ui).catalog().pending() == 1)
settings.userkey = "different"
assert(#connect(ui).catalog().pending() == 0)
settings.userkey = doc
settings.custom_server = "https://example.net/api/koreader/"
assert(#connect(ui).catalog().pending() == 0)
settings.custom_server = "https://example.org/api/koreader/"
api = connect(ui).catalog()
local restored = false
package.loaded["enve_batch"].open = function(books, connection, changed, recovering)
    assert(recovering and connection == api and books[1].files[1].version == version)
    restored = true
end
require("enve_catalog").open(ui, api)
menu = shown
assert(menu.item_table[1].text == "Unfinished downloads (1)" and not restored)
select(1)
assert(restored)
local interrupted = "/books/Enve-" .. version:sub(1, 12) .. "/.download.part"
files[interrupted] = "file"
for _, code in ipairs({401,403,404,409,412}) do
    fault = code
    local saved, message = api.download(book, file)
    assert(not saved and message:find(code <= 403 and "permission" or "edition changed"))
    assert(#api.pending() == 1 and files[interrupted])
end
fault = nil
files[path] = "file"
local saved, message = api.download(book, file)
assert(not saved and message:find("already exists") and files[path])
files[path] = nil
assert(api.download(book, file):find("%-1/Sea.epub$") and files[interrupted])
assert(#connect(ui).catalog().pending() == 0)
menu:onHoldReturn()
assert(#menu.item_table == 17 and menu.item_table[5].text == "Find books on device")
settings.custom_server = "https://example.org/other"
assert(not pcall(connect, ui))
io.open, os.remove, os.rename = old_open, old_remove, old_rename
print("koreader catalog ok")
