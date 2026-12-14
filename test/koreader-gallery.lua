package.path = "koreader/enve.koplugin/?.lua;" .. package.path

local W, H = 600, 800
local live, scale_fault = 0, false

local function bitmap(w, h)
    live = live + 1
    return {
        w = w,
        h = h,
        getWidth = function(self) return self.w end,
        getHeight = function(self) return self.h end,
        free = function(self)
            assert(not self.freed, "bitmap freed twice")
            self.freed = true
            live = live - 1
        end,
    }
end

local Widget = {}
function Widget:extend(child)
    return setmetatable(child or {}, { __index = self })
end
function Widget:new(props)
    local item = self:extend(props)
    if item._init then item:_init() end
    if item.init then item:init() end
    return item
end
function Widget:getSize()
    return { w = self.width or 50, h = self.height or 40 }
end
function Widget:free()
    for _, child in ipairs(self) do child:free() end
end

local InputContainer = Widget:extend{}
function InputContainer:_init()
    self.ges_events, self.key_events = {}, {}
end

local ImageWidget = Widget:extend{}
function ImageWidget:free()
    if self.image and self.image_disposable then self.image:free() end
    self.image = nil
end

local Button = Widget:extend{ enabled = true }
function Button:setText(text, width) self.text, self.width = text, width end
function Button:enable() self.enabled = true end
function Button:disableWithoutDimming() self.enabled = false end
function Button:enableDisable(enabled) self.enabled = enabled end

local TitleBar = Widget:extend{}
function TitleBar:getHeight() return 40 end

local Geom = {}
function Geom:new(o) return setmetatable(o or {}, { __index = Geom }) end
function Geom:copy()
    local c = {}
    for k, v in pairs(self) do c[k] = v end
    return Geom:new(c)
end

local stack, tasks, dirty = {}, {}, 0
local UIManager = {}
function UIManager:show(w) table.insert(stack, w) end
function UIManager:close(w)
    for i = #stack, 1, -1 do
        if stack[i] == w then
            table.remove(stack, i)
            if w.onCloseWidget then w:onCloseWidget() end
        end
    end
end
function UIManager:tickAfterNext(action)
    local wrapper = function() table.insert(tasks, action) end
    table.insert(tasks, wrapper)
    return wrapper
end
function UIManager:unschedule(action)
    for i = #tasks, 1, -1 do
        if tasks[i] == action then table.remove(tasks, i) end
    end
end
function UIManager:setDirty() dirty = dirty + 1 end

local function step() table.remove(tasks, 1)() end
local function drain() while #tasks > 0 do step() end end
local function showing(w)
    for _, s in ipairs(stack) do if s == w then return true end end
    return false
end

for name, mod in pairs{
    ["ui/widget/container/inputcontainer"] = InputContainer,
    ["ui/widget/imagewidget"] = ImageWidget,
    ["ui/widget/button"] = Button,
    ["ui/widget/titlebar"] = TitleBar,
    ["ui/geometry"] = Geom,
    ["ui/uimanager"] = UIManager,
} do package.loaded[name] = mod end
for _, name in ipairs{
    "ui/widget/container/bottomcontainer", "ui/widget/container/centercontainer",
    "ui/widget/container/framecontainer", "ui/widget/horizontalgroup", "ui/widget/horizontalspan",
    "ui/widget/overlapgroup", "ui/widget/textboxwidget", "ui/widget/textwidget",
    "ui/widget/verticalgroup", "ui/widget/verticalspan",
} do package.loaded[name] = Widget:extend{} end
package.loaded["ui/bidi"] = {
    mirroredUILayout = function() return false end,
    flipDirectionIfMirroredUILayout = function(d) return d end,
}
package.loaded["ffi/blitbuffer"] = { COLOR_WHITE = "white", COLOR_LIGHT_GRAY = "light" }
package.loaded["device"] = {
    screen = {
        getWidth = function() return W end,
        getHeight = function() return H end,
        scaleBySize = function(_, x) return x end,
    },
    input = { group = { Back = "Back", PgFwd = "PgFwd", PgBack = "PgBack" } },
    hasKeys = function() return true end,
    isTouchDevice = function() return true end,
}
package.loaded["ui/font"] = { getFace = function() return {} end }
package.loaded["ui/gesturerange"] = { new = function(_, o) return o end }
package.loaded["ui/size"] = { padding = { small = 2, default = 5, large = 10 }, border = { thin = 1 } }
package.loaded["gettext"] = function(s) return s end
package.loaded["ffi/util"] = { template = function(s, ...)
    local args = { ... }
    return (s:gsub("%%(%d)", function(i) return tostring(args[tonumber(i)]) end))
end }
package.loaded["ui/renderimage"] = {
    renderImageData = function(_, data, size, want_frames)
        assert(size == #data and want_frames == false)
        if data == "boom" then error("corrupt image") end
        if data == "empty" then return nil end
        if data == "flat" then return bitmap(0, 10) end
        return bitmap(400, 600)
    end,
    scaleBlitBuffer = function(_, bb, w, h, free_orig)
        assert(free_orig == true)
        if scale_fault then error("scale failed") end
        local out = bitmap(w, h)
        bb:free()
        return out
    end,
}

local covers, calls = {}, {}
local api = { cover = function(id)
    table.insert(calls, id)
    if covers[id] == "raise" then error("offline") end
    return covers[id]
end }

local function makeBooks(n)
    local list = {}
    for i = 1, n do
        list[i] = { id = i, title = "Book " .. i, authors = { "Author " .. i }, progress = 0, files = {} }
    end
    return list
end

local function hasCover(cell) return cell.slot[1][1].image ~= nil end
local function press(button) assert(button.enabled); button.callback() end

local gallery = require("enve_gallery")
local selected
local function choose(book)
    selected = book
end

-- Layout, filtering and start page
local books = makeBooks(15)
books[1].progress, books[1].series, books[1].seriesIndex = 42, "Saga", 2
books[2].title, books[2].authors = nil, nil
books[4].progress = 100
table.insert(books, 3, { id = "" })
table.insert(books, 5, "junk")
local g = gallery.open(books, api, choose, 9)
assert(showing(g))
assert(g.grid_layout.cols == 3 and g.grid_layout.rows == 2 and g.per_page == 6)
assert(#g.books == 15 and g.pages == 3 and g.page == 2)
assert(#g.cells == 6 and g.cells[1].book.id == 7)
assert(g.page_button.text == "2 / 3" and g.prev_button.enabled and g.next_button.enabled)
assert(#calls == 0, "covers wait for the first paint")

-- Cover loading tolerates missing, failing, corrupt, oversized and degenerate images
covers = { [7] = "jpeg", [9] = "raise", [10] = "boom", [11] = string.rep("x", 4 * 1024 * 1024 + 1), [12] = "flat" }
drain()
assert(table.concat(calls, ",") == "7,8,9,10,11,12")
assert(live == 1 and hasCover(g.cells[1]))
local image = g.cells[1].slot[1][1].image
assert(image.w == 184 and image.h == 276)
for i = 2, 6 do assert(not hasCover(g.cells[i]) and g.cells[i].slot[1].background == "light") end
assert(dirty > 0)

-- Paging frees the previous page and cancels stale cover loads
calls = {}
press(g.next_button)
assert(g.page == 3 and #g.cells == 3 and live == 0 and not g.next_button.enabled)
step()
press(g.prev_button)
drain()
assert(table.concat(calls, ",") == "7,8,9,10,11,12" and live == 1)

-- Placeholder and progress text
g.prev_button.hold_callback()
assert(g.page == 1 and live == 0 and not g.prev_button.enabled)
local cells = g.cells
assert(cells[1][1][3].text == "Book 1" and cells[1][1][4].text == "42%")
assert(cells[1].slot[1][1][1].text == "Book 1\n\nAuthor 1\n\nSaga #2")
assert(cells[2][1][3].text == "Untitled" and cells[2][1][4].text == "Not started")
assert(cells[2].slot[1][1][1].text == "Untitled")
assert(cells[4][1][4].text == "Finished")

-- Page jumps, swipes and keys
g.next_button.hold_callback()
assert(g.page == 3)
g.page_button.hold_input.callback("2")
assert(g.page == 2)
for _, input in ipairs{ "abc", "", "nan" } do
    g.page_button.hold_input.callback(input)
end
assert(g.page == 2)
g.page_button.hold_input.callback("99")
assert(g.page == 3)
g.page_button.hold_input.callback("-4")
assert(g.page == 1)
assert(g:onSwipe(nil, { direction = "west" }) and g.page == 2)
assert(g:onSwipe(nil, { direction = "east" }) and g.page == 1)
assert(g:onSwipe(nil, { direction = "north" }) and g.page == 1)
assert(g:onSwipe(nil, { direction = "northeast" }) == false)
assert(g.key_events.NextPage and g.key_events.PrevPage and g.key_events.Close)
g:onNextPage()
assert(g.page == 2)
g:onPrevPage()
g:onPrevPage()
assert(g.page == 1 and showing(g))

-- Tapping a book closes the gallery, frees covers, then selects
covers = { [1] = "jpeg", [2] = "jpeg" }
drain()
assert(live == 2)
local target = g.cells[2]
selected = nil
choose = function(book)
    assert(not showing(g) and live == 0, "gallery closes before selection")
    selected = book
end
g.select_book = choose
assert(target:onTap() and selected == target.book and selected.id == 2)
assert(#tasks == 0)

-- Every way back to the list closes and releases images
local closers = {
    function(x) press(x.list_button) end,
    function(x) x.title_bar.close_callback() end,
    function(x) x:onSwipe(nil, { direction = "south" }) end,
    function(x) x:onMultiSwipe() end,
    function(x) x:onClose() end,
}
for _, close in ipairs(closers) do
    calls = {}
    g = gallery.open(makeBooks(6), api, choose)
    step()
    close(g)
    drain()
    assert(not showing(g) and live == 0 and #calls == 0)
end

-- Scaling failure frees the decoded original
scale_fault = true
g = gallery.open(makeBooks(1), api, choose)
drain()
assert(live == 0 and not hasCover(g.cells[1]))
scale_fault = false
g:onClose()

-- Empty catalog
local function openEmpty(input)
    g = gallery.open(input, api, choose)
    assert(g.pages == 1 and g.page == 1 and #g.cells == 0 and #tasks == 0)
    assert(g.page_button.text == "1 / 1" and not g.page_button.enabled and not g.next_button.enabled)
    g:onNextPage()
    assert(g.page == 1)
    g:onClose()
end
openEmpty({})
openEmpty(nil)

-- At most 240 books
g = gallery.open(makeBooks(300), api, choose, 300)
assert(#g.books == 240 and g.pages == 40 and g.page == 40)
g:onClose()
drain()

-- Phone width uses two columns
W, H = 360, 640
g = gallery.open(makeBooks(10), api, choose)
assert(g.grid_layout.cols == 2 and g.grid_layout.rows == 2 and g.pages == 3)
g:onClose()

-- Rotation keeps the first visible book
W, H = 600, 800
covers = { [7] = "jpeg" }
g = gallery.open(makeBooks(15), api, choose, 7)
drain()
assert(g.page == 2 and live == 1)
W, H = 800, 600
g:onSetDimensions()
assert(live == 0 and g.grid_layout.cols == 3 and g.grid_layout.rows == 1)
assert(g.page == 3 and g.cells[1].book.id == 7)
drain()
assert(live == 1)
g:onClose()
assert(live == 0 and #stack == 0)

print("koreader gallery ok")
