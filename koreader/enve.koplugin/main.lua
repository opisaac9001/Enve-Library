-- SPDX-License-Identifier: AGPL-3.0-only
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local UIManager = require("ui/uimanager")
local Network = require("ui/network/manager")
local InfoMessage = require("ui/widget/infomessage")
local highlights = require("enve_highlights")
local connect = require("enve_connection")

local Enve = WidgetContainer:extend{ name = "enve" }

local function show(message)
    UIManager:show(InfoMessage:new{ text = message })
end

local errors = {
    [401] = "Sign in under Progress sync with your Enve reader key.",
    [403] = "Check your reader permissions and sharing settings in Enve Library.",
    [404] = "Link this edition in Enve Library using the same document matching method.",
    [409] = "The book changed during sync. Try again.",
    [412] = "This edition changed. Link the current copy in Enve Library.",
    [413] = "The selected data is too large to sync.",
}

local function exchange(ui, kind)
    local connection = connect(ui)
    if kind == "catalog" then
        require("enve_catalog").open(ui, connection.catalog())
        return
    end
    local post = connection.exchange(kind)
    if kind == "sessions" then
        local stats = require("enve_sessions").sync(ui, post)
        if stats.unavailable then return "Enable Reading statistics in KOReader and reopen this book." end
        return string.format("Enve Library\n%d saved page records synced · %d updated%s",
            stats.sent, stats.changed, stats.more and "\nSync again to continue." or "")
    end
    local hello = post({ hello = true })
    if type(hello.scope) ~= "string" or #hello.scope ~= 64 or not hello.scope:match("^%x+$") then
        return "This server does not support Enve highlights."
    end
    local stats = highlights.sync(ui, hello.scope, post)
    return string.format("Enve Library\n%d sent · %d received\n%d conflicts · %d skipped",
        stats.uploaded, stats.downloaded, stats.conflicts, stats.skipped)
end

function Enve:init()
    self.ui.menu:registerToMainMenu(self)
    self.pending = {}
end

function Enve:run(kind, quiet)
    if self.closed or self.running then return end
    self.running = true
    local ok, message = pcall(exchange, self.ui, kind)
    self.running = false
    if quiet then return end
    if not ok then show(errors[message] or "Check your connection and try again.")
    elseif message then show(message) end
end

local flags = { annotations = "enve_auto_highlights", sessions = "enve_auto_sessions" }

function Enve:schedule(kind)
    if self.closed or not self.ui.document or not self.ui.doc_settings:readSetting(flags[kind]) then return end
    if kind == "annotations" and not self.ui.rolling then return end
    if self.pending[kind] then return end
    local function upload()
        self.pending[kind] = nil
        if Network:isOnline() then self:run(kind, true) end
    end
    self.pending[kind] = upload
    UIManager:scheduleIn(kind == "sessions" and 45 or 8, upload)
end

function Enve:onReaderReady()
    self:schedule("annotations")
    self:schedule("sessions")
end

function Enve:onPageUpdate()
    self:schedule("sessions")
end

function Enve:onAnnotationsModified(items)
    if self.running or self.closed or not self.ui.rolling then return end
    if items and (items.index_modified or 0) < 0 then highlights.removed(self.ui, items) end
    self:schedule("annotations")
end

function Enve:onCloseDocument()
    self.closed = true
    for _, task in pairs(self.pending) do UIManager:unschedule(task) end
end

function Enve:addToMainMenu(menu)
    local items = {}
    local function addSync(kind, name, label)
        local key = flags[kind]
        table.insert(items, {
            text = name,
            callback = function() Network:runWhenOnline(function() self:run(kind) end) end,
        })
        table.insert(items, {
            text = label,
            checked_func = function() return self.ui.doc_settings:readSetting(key) end,
            callback = function()
                local settings = self.ui.doc_settings
                settings:saveSetting(key, not settings:readSetting(key))
                if self.pending[kind] then UIManager:unschedule(self.pending[kind]); self.pending[kind] = nil end
                self:schedule(kind)
            end,
        })
    end
    if self.ui.document then
        if self.ui.rolling and self.ui.document.file:lower():match("%.epub$") then
            addSync("annotations", "Sync highlights and notes", "Auto-sync highlights for this book")
        end
        addSync("sessions", "Sync reading history", "Auto-sync history for this book")
    end
    table.insert(items, { text = "Browse library", callback = function() self:run("catalog") end })
    menu.enve = { text = "Enve Library", sub_item_table = items }
end

return Enve
