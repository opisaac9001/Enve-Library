-- SPDX-License-Identifier: AGPL-3.0-only
local BD = require("ui/bidi")
local Blitbuffer = require("ffi/blitbuffer")
local BottomContainer = require("ui/widget/container/bottomcontainer")
local Button = require("ui/widget/button")
local CenterContainer = require("ui/widget/container/centercontainer")
local Device = require("device")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local GestureRange = require("ui/gesturerange")
local HorizontalGroup = require("ui/widget/horizontalgroup")
local HorizontalSpan = require("ui/widget/horizontalspan")
local ImageWidget = require("ui/widget/imagewidget")
local InputContainer = require("ui/widget/container/inputcontainer")
local OverlapGroup = require("ui/widget/overlapgroup")
local RenderImage = require("ui/renderimage")
local Size = require("ui/size")
local TextBoxWidget = require("ui/widget/textboxwidget")
local TextWidget = require("ui/widget/textwidget")
local TitleBar = require("ui/widget/titlebar")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local _ = require("gettext")
local labels = require("enve_labels")
local T = require("ffi/util").template
local Screen = Device.screen

local MAX_BOOKS = 240
local MAX_ROWS = 4
local MAX_COVER_BYTES = 1024 * 1024

local function seriesOf(book)
    local series = labels.clean(book.series, 80)
    if not series then return nil end
    local index = tonumber(book.seriesIndex)
    if index and index == index and index > 0 and index < 1e6 then
        return T(_("%1 #%2"), series, tostring(index))
    end
    return series
end

local function progressOf(book)
    local n = tonumber(book.progress)
    if not n or n ~= n or n <= 0 then return _("Not started") end
    n = math.floor(math.min(n, 100) + 0.5)
    return n >= 100 and _("Finished") or n .. "%"
end

local function layoutFor(width, height)
    local gap = Size.padding.large
    local cols = width >= Screen:scaleBySize(480) and 3 or 2
    local cell_w = math.floor((width - gap * (cols + 1)) / cols)
    local title_h = Screen:scaleBySize(40)
    local info_h = Screen:scaleBySize(20)
    local text_h = Size.padding.small + title_h + info_h
    local ideal = math.floor(cell_w * 3 / 2)
    local rows = math.floor((height - gap) / (ideal + text_h + gap) + 0.5)
    rows = math.max(1, math.min(MAX_ROWS, rows))
    local fit = math.floor((height - gap * (rows + 1)) / rows) - text_h
    local cover_h = math.max(Screen:scaleBySize(24), math.min(ideal, fit))
    return {
        cols = cols,
        rows = rows,
        gap = gap,
        cell_w = cell_w,
        cell_h = cover_h + text_h,
        cover_h = cover_h,
        title_h = title_h,
        info_h = info_h,
    }
end

local Gallery = InputContainer:extend{
    covers_fullscreen = true,
    books = nil,
    api = nil,
    select_book = nil,
    start_index = 1,
}

function Gallery:init()
    if Device:hasKeys() then
        local group = Device.input.group
        self.key_events.Close = { { group.Back } }
        self.key_events.NextPage = { { group.PgFwd } }
        self.key_events.PrevPage = { { group.PgBack } }
    end
    self.title_face = Font:getFace("cfont", 15)
    self.info_face = Font:getFace("infofont", 13)
    self.placeholder_face = Font:getFace("cfont", 14)
    self:build(self.start_index)
end

function Gallery:build(first_index)
    local w, h = Screen:getWidth(), Screen:getHeight()
    self.dimen = Geom:new{ x = 0, y = 0, w = w, h = h }
    if Device:isTouchDevice() then
        self.ges_events.Swipe = { GestureRange:new{ ges = "swipe", range = self.dimen } }
        self.ges_events.MultiSwipe = { GestureRange:new{ ges = "multiswipe", range = self.dimen } }
    end

    self.title_bar = TitleBar:new{
        width = w,
        fullscreen = true,
        title = _("Covers"),
        with_bottom_line = true,
        bottom_line_h_padding = Size.padding.large,
        close_callback = function() self:onClose() end,
        show_parent = self,
    }

    local prev_icon, next_icon = "chevron.left", "chevron.right"
    if BD.mirroredUILayout() then prev_icon, next_icon = next_icon, prev_icon end
    self.list_button = Button:new{
        text = _("Back to list"),
        bordersize = 0,
        callback = function() self:onClose() end,
        show_parent = self,
    }
    self.prev_button = Button:new{
        icon = prev_icon,
        bordersize = 0,
        callback = function() self:goToPage(self.page - 1) end,
        hold_callback = function() self:goToPage(1) end,
        show_parent = self,
    }
    self.next_button = Button:new{
        icon = next_icon,
        bordersize = 0,
        callback = function() self:goToPage(self.page + 1) end,
        hold_callback = function() self:goToPage(self.pages) end,
        show_parent = self,
    }
    self.page_w = Screen:scaleBySize(96)
    self.page_button = Button:new{
        text = "",
        width = self.page_w,
        bordersize = 0,
        text_font_face = "pgfont",
        text_font_bold = false,
        hold_input = {
            title = _("Go to page"),
            input_type = "number",
            hint_func = function() return string.format("(1 - %d)", self.pages) end,
            callback = function(input) self:goToPage(tonumber(input)) end,
            ok_text = _("Go"),
        },
        call_hold_input_on_tap = true,
        show_parent = self,
    }
    local margin = Size.padding.large
    local used = self.list_button:getSize().w + self.prev_button:getSize().w
        + self.page_button:getSize().w + self.next_button:getSize().w
    self.footer = HorizontalGroup:new{
        HorizontalSpan:new{ width = margin },
        self.list_button,
        HorizontalSpan:new{ width = math.max(0, w - used - 2 * margin) },
        self.prev_button,
        self.page_button,
        self.next_button,
        HorizontalSpan:new{ width = margin },
    }

    self.grid_h = h - self.title_bar:getHeight() - self.page_button:getSize().h - Size.padding.default
    self.grid_layout = layoutFor(w, self.grid_h)
    self.per_page = self.grid_layout.cols * self.grid_layout.rows
    self.pages = math.max(1, math.ceil(#self.books / self.per_page))
    local index = math.max(1, math.min(#self.books, first_index))
    self.page = math.min(self.pages, math.floor((index - 1) / self.per_page) + 1)
    self:render()
end

function Gallery:placeholder(book)
    local L = self.grid_layout
    local inset = Size.border.thin + Size.padding.small
    local inner_w, inner_h = L.cell_w - 2 * inset, L.cover_h - 2 * inset
    local lines = { labels.title(book) }
    local author, series = labels.authors(book, 1), seriesOf(book)
    if author then table.insert(lines, author) end
    if series then table.insert(lines, series) end
    return FrameContainer:new{
        width = L.cell_w,
        height = L.cover_h,
        bordersize = Size.border.thin,
        padding = Size.padding.small,
        margin = 0,
        background = Blitbuffer.COLOR_LIGHT_GRAY,
        CenterContainer:new{
            dimen = Geom:new{ w = inner_w, h = inner_h },
            TextBoxWidget:new{
                text = table.concat(lines, "\n\n"),
                face = self.placeholder_face,
                width = inner_w,
                height = inner_h,
                height_adjust = true,
                height_overflow_show_ellipsis = true,
                alignment = "center",
                bgcolor = Blitbuffer.COLOR_LIGHT_GRAY,
            },
        },
    }
end

function Gallery:cell(book)
    local L = self.grid_layout
    local slot = CenterContainer:new{
        dimen = Geom:new{ w = L.cell_w, h = L.cover_h },
        self:placeholder(book),
    }
    local cell = InputContainer:new{
        dimen = Geom:new{ x = 0, y = 0, w = L.cell_w, h = L.cell_h },
        book = book,
        slot = slot,
        VerticalGroup:new{
            align = "center",
            slot,
            VerticalSpan:new{ width = Size.padding.small },
            TextBoxWidget:new{
                text = labels.title(book),
                face = self.title_face,
                width = L.cell_w,
                height = L.title_h,
                height_adjust = true,
                height_overflow_show_ellipsis = true,
                alignment = "center",
            },
            TextWidget:new{
                text = progressOf(book),
                face = self.info_face,
                max_width = L.cell_w,
            },
        },
    }
    cell.ges_events.Tap = { GestureRange:new{ ges = "tap", range = cell.dimen } }
    cell.onTap = function()
        self:select(book)
        return true
    end
    return cell
end

function Gallery:render()
    self:release()
    local L = self.grid_layout
    local first = (self.page - 1) * self.per_page + 1
    self.cells = {}
    if #self.books == 0 then
        self.grid = CenterContainer:new{
            dimen = Geom:new{ w = self.dimen.w, h = self.grid_h },
            TextWidget:new{ text = _("No books to show"), face = self.title_face },
        }
    else
        self.grid = VerticalGroup:new{ align = "left" }
        for r = 0, L.rows - 1 do
            local start = first + r * L.cols
            if not self.books[start] then break end
            local row = HorizontalGroup:new{ align = "top" }
            for c = 0, L.cols - 1 do
                local book = self.books[start + c]
                if not book then break end
                local cell = self:cell(book)
                table.insert(row, HorizontalSpan:new{ width = L.gap })
                table.insert(row, cell)
                table.insert(self.cells, cell)
            end
            table.insert(self.grid, VerticalSpan:new{ width = L.gap })
            table.insert(self.grid, row)
        end
    end

    self.page_button:setText(T(_("%1 / %2"), self.page, self.pages), self.page_w)
    if self.pages > 1 then
        self.page_button:enable()
    else
        self.page_button:disableWithoutDimming()
    end
    self.prev_button:enableDisable(self.page > 1)
    self.next_button:enableDisable(self.page < self.pages)

    self[1] = FrameContainer:new{
        width = self.dimen.w,
        height = self.dimen.h,
        padding = 0,
        margin = 0,
        bordersize = 0,
        background = Blitbuffer.COLOR_WHITE,
        OverlapGroup:new{
            allow_mirroring = false,
            dimen = self.dimen:copy(),
            VerticalGroup:new{ align = "left", self.title_bar, self.grid },
            BottomContainer:new{ dimen = self.dimen:copy(), self.footer },
        },
    }

    for i, cell in ipairs(self.cells) do self.pending[i] = cell end
    self:scheduleCovers()
end

-- Covers load one per tick after the placeholders paint, so paging and taps stay responsive.
function Gallery:scheduleCovers()
    if #self.pending == 0 then return end
    local function task()
        self.cover_task, self.cover_wrapper = nil, nil
        self:loadCover(table.remove(self.pending, 1))
        self:scheduleCovers()
    end
    self.cover_task = task
    self.cover_wrapper = UIManager:tickAfterNext(task)
end

function Gallery:decode(data)
    local ok, bb = pcall(RenderImage.renderImageData, RenderImage, data, #data, false)
    if not ok or not bb then return nil end
    local bw, bh = bb:getWidth(), bb:getHeight()
    if bw <= 0 or bh <= 0 then
        bb:free()
        return nil
    end
    local L = self.grid_layout
    local border = Size.border.thin
    local scale = math.min((L.cell_w - 2 * border) / bw, (L.cover_h - 2 * border) / bh)
    local tw, th = math.max(1, math.floor(bw * scale + 0.5)), math.max(1, math.floor(bh * scale + 0.5))
    local scaled, result = pcall(RenderImage.scaleBlitBuffer, RenderImage, bb, tw, th, true)
    if not scaled then
        bb:free()
        return nil
    end
    return result
end

function Gallery:loadCover(cell)
    local ok, data = pcall(self.api.cover, cell.book.id)
    if not ok or type(data) ~= "string" or data == "" or #data > MAX_COVER_BYTES then return end
    local bb = self:decode(data)
    if not bb then return end
    local placeholder = cell.slot[1]
    cell.slot[1] = FrameContainer:new{
        bordersize = Size.border.thin,
        padding = 0,
        margin = 0,
        ImageWidget:new{ image = bb, image_disposable = true },
    }
    placeholder:free()
    UIManager:setDirty(self, function() return "ui", cell.dimen end)
end

function Gallery:release()
    if self.cover_task then
        UIManager:unschedule(self.cover_wrapper)
        UIManager:unschedule(self.cover_task)
        self.cover_task, self.cover_wrapper = nil, nil
    end
    self.pending = {}
    self.cells = {}
    if self.grid then
        self.grid:free()
        self.grid = nil
    end
end

function Gallery:goToPage(page)
    if type(page) ~= "number" or page ~= page then return end
    page = math.max(1, math.min(self.pages, math.floor(page)))
    if page == self.page then return end
    self.page = page
    self:render()
    UIManager:setDirty(self, "ui")
end

function Gallery:select(book)
    self:onClose()
    self.select_book(book)
end

function Gallery:onNextPage()
    self:goToPage(self.page + 1)
    return true
end

function Gallery:onPrevPage()
    self:goToPage(self.page - 1)
    return true
end

function Gallery:onSwipe(_arg, ges)
    local direction = BD.flipDirectionIfMirroredUILayout(ges.direction)
    if direction == "west" then
        return self:onNextPage()
    elseif direction == "east" then
        return self:onPrevPage()
    elseif direction == "south" then
        return self:onClose()
    elseif direction == "north" then
        return true
    end
    UIManager:setDirty(nil, "full")
    return false
end

function Gallery:onMultiSwipe()
    return self:onClose()
end

function Gallery:onSetDimensions()
    self:build((self.page - 1) * self.per_page + 1)
    UIManager:setDirty(self, "ui")
end

function Gallery:onClose()
    self:release()
    UIManager:close(self)
    return true
end

function Gallery:onCloseWidget()
    self:release()
end

return {
    open = function(books, api, selectBook, startIndex)
        local list, start = {}, 1
        local wanted = tonumber(startIndex) or 1
        for i, book in ipairs(type(books) == "table" and books or {}) do
            if #list == MAX_BOOKS then break end
            if type(book) == "table" and labels.validId(book.id) then
                table.insert(list, book)
                if i <= wanted then start = #list end
            end
        end
        local gallery = Gallery:new{ books = list, api = api, select_book = selectBook, start_index = start }
        UIManager:show(gallery)
        return gallery
    end,
}
