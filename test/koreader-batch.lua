package.path = "koreader/enve.koplugin/?.lua;" .. package.path
local stack, tasks, repaints = {}, {}, 0
local function find(w)
    for i, v in ipairs(stack) do if v == w then return i end end
end
local function top() return stack[#stack] end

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
function Menu:init() self.page = 1 end
function Menu:switchItemTable(title, items, itemnumber)
    assert(title == nil and items == nil and itemnumber == -1)
end
function Menu:onClose() return self:onCloseAllMenus() end
package.loaded["ui/widget/menu"] = Menu
package.loaded["ui/widget/buttondialog"] = widget:extend{ kind = "buttons" }
package.loaded["ui/widget/confirmbox"] = widget:extend{ kind = "confirm" }
package.loaded["ui/uimanager"] = {
    show = function(_, w) assert(not find(w)); table.insert(stack, w) end,
    close = function(_, w) table.remove(stack, assert(find(w), "closed a widget that is not shown")) end,
    scheduleIn = function(_, seconds, fn) assert(seconds > 0); table.insert(tasks, fn) end,
    unschedule = function(_, fn)
        for i = #tasks, 1, -1 do if tasks[i] == fn then table.remove(tasks, i) end end
    end,
    forceRePaint = function() repaints = repaints + 1 end,
}
package.loaded["gettext"] = setmetatable({
    ngettext = function(one, many, n) return n == 1 and one or many end,
}, { __call = function(_, s) return s end })
package.loaded["ffi/util"] = {template = function(s, ...)
    local args = {...}
    return (s:gsub("%%(%d)", function(i) return tostring(args[tonumber(i)]) end))
end}

local function pump()
    assert(#tasks == 1, "expected exactly one scheduled step")
    table.remove(tasks, 1)()
end
local function press(label)
    local dialog = top()
    for __, row in ipairs(dialog.buttons) do
        for __, button in ipairs(row) do
            if button.text:find(label, 1, true) == 1 then
                assert(button.enabled ~= false, "disabled: " .. label)
                return button.callback()
            end
        end
    end
    error("no button " .. label)
end
local function accept()
    local box = top()
    assert(box.kind == "confirm")
    box.ok_callback()
    package.loaded["ui/uimanager"]:close(box)
end
local function decline()
    local box = top()
    box.cancel_callback()
    package.loaded["ui/uimanager"]:close(box)
end
local function tapOutside()
    local dialog = top()
    dialog.tap_close_callback()
    package.loaded["ui/uimanager"]:close(dialog)
end
local function has(s, part) return s:find(part, 1, true) ~= nil end

local function edition(id, format)
    return { id = id, format = format, filename = "b" .. id .. "." .. format,
        version = string.format("%064x", id), downloadable = true }
end
local function book(id, title, ...)
    return { id = id, title = title, authors = { "Ann", "Bo" }, files = { ... } }
end

local onDevice, fail, throw, calls, changed = { [21] = true }, {}, {}, {}, 0
local queue = {}
local function completed(f)
    for i, b in ipairs(queue) do
        if b.files[1].version == f.version then table.remove(queue, i); break end
    end
end
local api = {
    completed = completed,
    pending = function() return queue end,
    saveQueue = function(books) queue = books end,
    path = function(f) return onDevice[f.id] and "/books/" .. f.id or nil end,
    download = function(_, f)
        table.insert(calls, f.id)
        if throw[f.id] then error("socket closed") end
        if fail[f.id] then return nil, "Download interrupted. Try again." end
        onDevice[f.id] = true
        completed(f)
        return "/books/" .. f.id
    end,
}
local function refresh() changed = changed + 1 end
local function called(...)
    local want = { ... }
    assert(#calls == #want, "calls: " .. table.concat(calls, ","))
    for i, id in ipairs(want) do assert(calls[i] == id, "calls: " .. table.concat(calls, ",")) end
end

local batch = require("enve_batch")

-- selection, editions, confirmation, pause on lost Wi-Fi, retry without redownloading
local books = {
    book(1, "Alpha", edition(11, "epub")),
    book(2, "Beta", edition(21, "epub")),
    book(3, "Gamma", { id = 31, format = "epub", downloadable = false }),
    book(4, "Delta", edition(41, "epub"), edition(42, "pdf")),
    book(5, "Epsilon", edition(51, "epub")),
    { id = 6, title = "Zeta" },
    book(7, "Eta", edition(71, "epub")),
    "junk", { id = 1, title = "Duplicate" }, { title = "No id" },
}
batch.open(books, api, refresh)
local menu = stack[1]
local rows = menu.item_table
local function tap(i) menu:onMenuSelect(rows[i]) end
assert(#rows == 8 and rows[1].header and rows[2].text == "Alpha — Ann et al.")
assert(rows[2].mandatory == nil and rows[3].mandatory == "On device" and rows[3].dim)
assert(rows[4].mandatory == "Unavailable" and rows[7].mandatory == "Unavailable")
assert(rows[5].mandatory == "Choose edition" and rows[1].text == "Tap books to select them")
tap(1); tap(3); tap(4)
assert(#stack == 1)
tap(2)
assert(rows[2].mandatory == "✓" and rows[1].text == "Download 1 selected book…")
tap(2)
assert(rows[2].mandatory == nil)
tap(2)
menu.onLeftButtonTap()
assert(has(top().title, "1 book has several editions"))
tapOutside()
tap(5)
assert(has(top().title, "Delta") and #top().buttons == 3)
press("PDF")
assert(#stack == 1 and rows[5].mandatory == "✓ PDF")
menu:onMenuHold(rows[5])
assert(top().buttons[2][1].text == "PDF · b42.pdf  ✓")
tapOutside()
assert(rows[5].mandatory == "✓ PDF")
menu.onLeftButtonTap()
assert(top().title == nil)
press("Select all available")
assert(rows[1].text == "Download 4 selected books…")
tap(1)
assert(has(top().text, "Download 4 books") and has(top().text, "3 books on device or unavailable are skipped."))
decline()
assert(#stack == 1 and #tasks == 0)
called()

fail[42], fail[51] = true, true
tap(1)
accept()
called()
assert(#stack == 1 and #tasks == 1)
tap(2)
assert(rows[2].mandatory == "✓")
pump()
called(11)
assert(has(top().title, "Downloading 1 of 4\nAlpha\nEPUB · b11.epub") and repaints == 1)
pump()
pump()
called(11, 42, 51)
assert(#tasks == 0 and has(top().title, "Paused after 2 failed downloads in a row.\nDownload interrupted. Try again."))
assert(has(top().title, "1 saved · 2 failed · 1 not started") and changed == 0)
assert(rows[2].mandatory == "On device" and rows[5].mandatory == "Failed ✓ PDF")
fail = {}
press("Continue")
pump()
pump()
called(11, 42, 51, 71)
assert(#tasks == 0 and #stack == 2 and changed == 1)
assert(has(top().title, "2 saved · 2 failed\n• Delta: Download interrupted. Try again.\n• Epsilon: "))
press("Retry 2 books")
pump(); pump(); pump()
called(11, 42, 51, 71, 42, 51)
assert(has(top().title, "4 saved") and top().buttons[1][2].enabled == false and changed == 2)
press("Done")
assert(#stack == 1 and not menu.run and rows[1].text == "No books here can be downloaded")
menu:onClose()
assert(#stack == 0 and #tasks == 0 and changed == 2)

-- stop between books, skip a copy that appeared meanwhile, retry only the rest
calls = {}
throw[81] = true
batch.open({ book(8, "Kappa", edition(81, "epub")), book(9, "Lambda", edition(91, "epub")),
    book(10, "Mu", edition(101, "epub")) }, api, refresh)
menu, rows = stack[1], stack[1].item_table
assert(rows[2].mandatory == nil and rows[3].mandatory == nil)
menu.onLeftButtonTap()
press("Select all available")
tap(1)
accept()
pump(); pump()
called(81, 91)
press("Stop")
assert(#tasks == 0 and has(top().title, "1 saved · 1 failed · 1 not started\n• Kappa"))
assert(changed == 3)
throw[81], onDevice[101] = nil, true
press("Retry 2 books")
pump(); pump(); pump()
called(81, 91, 81)
assert(has(top().title, "2 saved · 1 already on device") and changed == 4 and #queue == 0)
press("Done")
menu:onClose()

-- Closing stops work but keeps the exact pending editions.
calls = {}
fail[121], fail[131] = true, true
local closing = { book(11, "Nu", edition(111, "epub")), book(12, "Xi", edition(121, "epub")),
    book(13, "Omicron", edition(131, "epub")), book(14, "Pi", edition(141, "epub")) }
batch.open(closing, api, refresh)
menu, rows = stack[1], stack[1].item_table
menu.onLeftButtonTap()
press("Select all available")
tap(1)
accept()
pump(); pump(); pump()
assert(has(top().title, "Paused") and #tasks == 0)
menu:onClose()
assert(#stack == 0 and #tasks == 0 and changed == 5)
assert(#queue == 3 and queue[1].id == 12 and queue[3].files[1].id == 141)
batch.open(closing, api, refresh)
rows = stack[1].item_table
assert(rows[1].text == "Tap books to select them" and rows[2].mandatory == "On device")
assert(rows[3].mandatory == nil and rows[5].mandatory == nil and not stack[1].run)

-- back gesture on the progress dialog stops the batch
menu = stack[1]
menu.onLeftButtonTap()
press("Select all available")
tap(1)
accept()
pump()
assert(#tasks == 1)
tapOutside()
assert(#tasks == 0 and #stack == 2 and has(top().title, "1 failed · 2 not started"))
tapOutside()
assert(#stack == 1 and not menu.run)
menu:onClose()
assert(#stack == 0 and #tasks == 0)

-- Restoring a queue is passive until the reader confirms.
calls = {}
batch.open(queue, api, refresh, true)
menu, rows = stack[1], stack[1].item_table
assert(#tasks == 0 and #queue == 3 and menu.title == "Unfinished downloads")
assert(has(rows[2].text, "b121.epub") and rows[2].mandatory == "✓")
tap(2); tap(1)
assert(has(top().text, "replaces 1 other") and top().ok_text == "Replace and download")
decline()
assert(#queue == 3)
tap(2); tap(1)
fail = {}
accept()
pump()
menu:onClose()
called(121)
assert(#queue == 2 and queue[1].files[1].id == 131)
batch.open(queue, api, refresh, true)
menu = top()
menu.onLeftButtonTap()
press("Discard queue")
decline()
assert(#queue == 2)
menu.onLeftButtonTap()
press("Discard queue")
accept()
assert(#queue == 0 and #stack == 0 and onDevice[121])
called(121)

-- A multi-format choice survives a restart without selecting a sibling.
calls = {}
batch.open({book(29, "Both", edition(290, "epub"), edition(291, "pdf"))}, api, refresh)
menu, rows = top(), top().item_table
tap(2); press("PDF"); tap(1); accept()
menu:onClose()
assert(#tasks == 0 and #queue == 1 and #queue[1].files == 1)
batch.open(queue, api, refresh, true)
menu, rows = top(), top().item_table
assert(has(rows[2].text, "b291.pdf"))
tap(1); accept(); pump(); pump()
called(291)
press("Done"); menu:onClose()
assert(#queue == 0 and onDevice[291] and not onDevice[290])

-- bounded input
local many = {}
for i = 1, 300 do many[i] = book(1000 + i, "Book " .. i, edition(5000 + i, "epub")) end
batch.open(many, api, refresh)
assert(#stack[1].item_table == 241)
stack[1]:onClose()
assert(#stack == 0 and #tasks == 0)

print("koreader batch ok")
