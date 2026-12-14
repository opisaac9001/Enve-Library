-- Run from the Enve Library root with Lua 5.1 or LuaJIT.
package.path = "koreader/enve.koplugin/?.lua;" .. package.path
package.loaded["ui/event"] = { new = function(_, name, args) return { name = name, args = args } end }
package.loaded["ui/uimanager"] = { setDirty = function() end }
package.loaded["ffi/sha2"] = { md5 = function(input)
    local id = 0
    for i = 1, #input do id = (id * 127 + input:byte(i)) % 2147483647 end
    return string.rep(string.format("%08x", id), 4)
end }

local highlights = require("enve_highlights")
local list, saves = {}, 0
local ui = {
    rolling = {},
    doc_settings = {
        saveSetting = function(self, name, value) self[name] = value end,
        readSetting = function(self, name) return self[name] end,
    },
    saveSettings = function() saves = saves + 1 end,
    handleEvent = function() end,
    toc = { getTocTitleByPage = function() return "Chapter 1" end },
    highlight = {
        highlight_colors = { { "Yellow", "yellow" }, { "Red", "red" } },
        getHighlightColorCode = function(_, color) return color == "yellow" and "#FFFF00" or "#FF0000" end,
    },
    annotation = { annotations = list, addItem = function(_, item)
        table.insert(list, item)
        return #list
    end },
    bookmark = { removeItem = function(_, item, index) assert(table.remove(list, index) == item) end },
    document = {
        isXPointerInDocument = function(_, path) return path ~= "missing" end,
        compareXPointers = function() return 1 end,
        getTextFromXPointers = function() return "The harbor" end,
    },
}

local function sync(post) return highlights.sync(ui, "test", post) end
local function local_item(i)
    return { pos0 = "start" .. i, pos1 = "end" .. i, text = "The harbor", drawer = "lighten", color = "yellow" }
end
local first = local_item(1)
list[1] = first
local original
assert(not pcall(sync, function(request)
    original = request.changes[1].key
    assert(saves > 0)
    error("Reply lost")
end))
assert(original and #original == 32)
table.remove(list, 1)
highlights.removed(ui, { first, index_modified = -1 })
local result = sync(function(request)
    if request.recover then
        assert(request.recover[1] == original)
        return { results = { { key = original, revision = "r1", status = "saved" } } }
    elseif request.changes then
        local change = request.changes[1]
        assert(change.deleted and change.key == original and change.revision == "r1")
        return { results = { { key = original, revision = "r2", status = "saved" } } }
    end
    return { items = {} }
end)
assert(result.uploaded == 1)

local key = string.rep("b", 32)
local remote = { key = key, revision = "r3", text = "The harbor", start = "start", finish = "end",
    style = "squiggly", color = "#F5E713", note = "A note" }
local acked
local function pull(request)
    if request.ack then
        assert(saves > 0 and #request.ack == 1)
        acked = request.ack[1].revision
        return { results = {} }
    end
    assert(request.after == 0)
    return { items = { remote } }
end
assert(sync(pull).downloaded == 1 and acked == "r3")
assert(#list == 1 and list[1].note == "A note" and list[1].drawer == "underscore")
assert(sync(pull).downloaded == 0 and #list == 1)
remote.revision, remote.note = "r4", "Browser edit"
assert(sync(pull).downloaded == 1 and list[1].note == "Browser edit")
list[1].note = "Local edit"
remote.revision, remote.note = "r5", "Concurrent edit"
result = sync(function(request)
    if request.changes then
        assert(request.changes[1].style == "squiggly" and request.changes[1].color == "#F5E713")
        return { results = { { key = key, status = "conflict" } } }
    end
    return pull(request)
end)
assert(result.conflicts == 1 and acked == "r4" and list[1].note == "Local edit" and #list == 1)
list[1].note = "Browser edit"
remote.start = "missing"
assert(sync(pull).skipped == 1 and acked == "r4")
remote = { key = key, revision = "r6", deleted = true }
assert(sync(pull).downloaded == 1 and #list == 0 and acked == "r6")

for i = 1, 10 do list[i] = local_item(i) end
list[10].note = string.rep("x", 4001)
local batches = {}
result = sync(function(request)
    if request.after then return { items = {} } end
    local rows = {}
    table.insert(batches, #request.changes)
    for i, change in ipairs(request.changes) do
        rows[i] = { key = change.key, revision = "rev", status = "saved" }
    end
    return { results = rows }
end)
assert(result.uploaded == 9 and result.skipped == 1 and table.concat(batches, ",") == "4,4,1")
print("KOReader highlight sync passed")
