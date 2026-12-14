-- SPDX-License-Identifier: AGPL-3.0-only
local Event = require("ui/event")
local UIManager = require("ui/uimanager")
local md5 = require("ffi/sha2").md5

local SETTING = "enve_highlights"
local POS_MAX, TEXT_MAX, NOTE_MAX, CHAPTER_MAX = 4096, 4096, 4000, 500
local CHANGE_BATCH, ACK_BATCH = 4, 50

local STYLE = { lighten = "highlight", underscore = "underline", strikeout = "strikethrough", invert = "invert" }
local DRAWER = { highlight = "lighten", underline = "underscore", strikethrough = "strikeout", invert = "invert", squiggly = "underscore" }

local M = {}

local function is_key(key)
    return type(key) == "string" and #key == 32 and key:match("^[0-9a-f]+$") ~= nil
end

local function new_key()
    local f = io.open("/dev/urandom", "rb")
    local seed = f and f:read(16) or ""
    if f then f:close() end
    return md5(seed .. os.time() .. os.clock() .. tostring({}) .. math.random())
end

local function eligible(item)
    return item.drawer and type(item.pos0) == "string" and type(item.pos1) == "string"
end

local function too_long(value, limit)
    if not value or #value <= limit then return false end
    local _, count = value:gsub("[^\128-\191]", "")
    return count > limit
end

local function squash(s)
    return (s:gsub("\194\173", ""):gsub("\226\128\139", ""):gsub("\194\160", " "):gsub("%s+", " "):gsub("^ ", ""):gsub(" $", ""))
end

local function rgb(hex)
    return tonumber(hex:sub(2, 3), 16), tonumber(hex:sub(4, 5), 16), tonumber(hex:sub(6, 7), 16)
end

local function color_hex(ui, name)
    return (ui.highlight:getHighlightColorCode(name) or "#808080"):upper()
end

local function color_name(ui, hex)
    local r, g, b = rgb(hex)
    local best, dist
    for _, c in ipairs(ui.highlight.highlight_colors) do
        local cr, cg, cb = rgb(color_hex(ui, c[2]))
        local d = (r - cr) ^ 2 + (g - cg) ^ 2 + (b - cb) ^ 2
        if not dist or d < dist then best, dist = c[2], d end
    end
    return best
end

local function drawer_of(style)
    return DRAWER[style] or "lighten"
end

local function digest(c)
    return md5(table.concat({ c.start, c.finish, c.text, c.note or "", c.color:upper(), c.style }, "\0"))
end

-- `hint` carries the last remote color/style so lossy KOReader mappings round-trip unchanged.
local function outgoing(ui, item, hint)
    local name = item.color or "gray"
    local color = hint and hint.color and color_name(ui, hint.color) == name and hint.color or color_hex(ui, name)
    local style = hint and hint.style and drawer_of(hint.style) == item.drawer and hint.style or STYLE[item.drawer] or "highlight"
    return {
        key = item.enve_key,
        start = item.pos0,
        finish = item.pos1,
        text = item.text,
        note = item.note and item.note ~= "" and item.note or nil,
        chapter = item.chapter and item.chapter ~= "" and item.chapter or nil,
        color = color,
        style = style,
    }
end

local function matches(ui, item, it)
    return digest(outgoing(ui, item, it)) == digest(it)
end

local function dirty(ui, item, rec)
    return digest(outgoing(ui, item, rec)) ~= rec.fp
end

local function record(it)
    return { rev = it.revision, fp = digest(it), color = it.color, style = it.style }
end

local function well_formed(it)
    local s, f, text, note = it.start, it.finish, it.text, it.note
    return type(s) == "string" and type(f) == "string" and type(text) == "string" and text ~= ""
        and #s <= POS_MAX and #f <= POS_MAX and not too_long(text, TEXT_MAX)
        and (note == nil or (type(note) == "string" and not too_long(note, NOTE_MAX)))
        and type(it.color) == "string" and it.color:match("^#%x%x%x%x%x%x$") ~= nil
        and type(it.style) == "string"
end

local function anchored(doc, it)
    local s, f, text = it.start, it.finish, it.text
    if not (doc:isXPointerInDocument(s) and doc:isXPointerInDocument(f)) or doc:compareXPointers(s, f) ~= 1 then
        return false
    end
    local quote, found = squash(text), squash(doc:getTextFromXPointers(s, f) or "")
    return quote ~= "" and found == quote
end

local function position(list, item)
    for i, v in ipairs(list) do
        if v == item then return i end
    end
end

local function chapter_of(ui, it)
    local title = ui.toc:getTocTitleByPage(it.start)
    if title and title ~= "" then return title end
    return type(it.chapter) == "string" and it.chapter ~= "" and it.chapter or nil
end

local function fill(ui, item, it)
    item.page, item.pos0, item.pos1 = it.start, it.start, it.finish
    item.text, item.text_edited = it.text, nil
    item.note = it.note ~= "" and it.note or nil
    item.chapter = chapter_of(ui, it)
    item.drawer, item.color = drawer_of(it.style), color_name(ui, it.color)
end

local function insert(ctx, it)
    local ui = ctx.ui
    local item = { enve_key = it.key }
    fill(ui, item, it)
    local index = ui.annotation:addItem(item)
    ui:handleEvent(Event:new("AnnotationsModified", {
        item,
        index_modified = index,
        nb_highlights_added = not item.note and 1 or nil,
        nb_notes_added = item.note and 1 or nil,
    }))
    ctx.index[it.key] = item
    ctx.changed = true
end

local function update(ctx, item, it)
    local ui = ctx.ui
    local had_note, moved = item.note ~= nil, item.pos0 ~= it.start or item.pos1 ~= it.finish
    fill(ui, item, it)
    if moved then
        local list = ui.annotation.annotations
        table.remove(list, position(list, item))
        ui.annotation:addItem(item)
    end
    local event = { item }
    if had_note ~= (item.note ~= nil) then
        event.nb_notes_added = item.note and 1 or -1
        event.nb_highlights_added = -event.nb_notes_added
    end
    ui:handleEvent(Event:new("AnnotationsModified", event))
    ctx.changed = true
end

local function remove(ctx, item)
    ctx.index[item.enve_key] = nil
    ctx.ui.bookmark:removeItem(item, position(ctx.ui.annotation.annotations, item))
    ctx.changed = true
end

local function conflict(ctx, key)
    if not ctx.conflicts[key] then
        ctx.conflicts[key] = true
        ctx.stats.conflicts = ctx.stats.conflicts + 1
    end
end

local function twin(ctx, it)
    for _, item in ipairs(ctx.ui.annotation.annotations) do
        if eligible(item) and item.enve_key and item.pos0 == it.start and item.pos1 == it.finish
                and matches(ctx.ui, item, it) then
            return item
        end
    end
end

local function ack(ctx, key, rev)
    ctx.acks[#ctx.acks + 1] = { key = key, revision = rev }
end

local function apply(ctx, it)
    local ui, st, stats = ctx.ui, ctx.st, ctx.stats
    local key, rev = it.key, it.revision
    if not is_key(key) or type(rev) ~= "string" or (it.deleted ~= true and not well_formed(it)) then
        stats.skipped = stats.skipped + 1
        return
    end
    it.deleted = it.deleted == true
    local rec, pending = st.records[key], st.deletes[key]
    if ctx.oversized[ctx.index[key]] then return end

    if pending ~= nil then
        if it.deleted then
            st.deletes[key] = nil
            return ack(ctx, key, rev)
        end
        if pending == rev then return end
        -- Edited remotely after the local delete: keep the edit.
        st.deletes[key] = nil
        conflict(ctx, key)
    end

    if rec and rec.alias then
        local target = ctx.index[rec.alias]
        if it.deleted or not target then
            st.records[key] = nil
            if it.deleted then return ack(ctx, key, rev) end
        elseif rec.rev == rev or matches(ui, target, it) then
            rec.rev = rev
            return ack(ctx, key, rev)
        else
            st.records[key] = nil
        end
        rec = nil
    end

    local item = ctx.index[key]
    if it.deleted then
        if item and rec then
            if dirty(ui, item, rec) then
                return conflict(ctx, key)
            else
                remove(ctx, item)
                stats.downloaded = stats.downloaded + 1
            end
        end
        st.records[key] = nil
        return ack(ctx, key, rev)
    end

    if item and rec and rec.rev == rev then
        return ack(ctx, key, rev)
    end
    if not anchored(ui.document, it) then
        stats.skipped = stats.skipped + 1
        return
    end

    if item then
        if matches(ui, item, it) then
            st.records[key] = record(it)
            return ack(ctx, key, rev)
        end
        if rec and not dirty(ui, item, rec) then
            update(ctx, item, it)
            stats.downloaded = stats.downloaded + 1
            st.records[key] = record(it)
            return ack(ctx, key, rev)
        end
        return conflict(ctx, key)
    else
        local existing = twin(ctx, it)
        if existing then
            st.records[key] = { rev = rev, alias = existing.enve_key }
            return ack(ctx, key, rev)
        end
    end
    insert(ctx, it)
    stats.downloaded = stats.downloaded + 1
    st.records[key] = record(it)
    ack(ctx, key, rev)
end

local function recover(ctx, post)
    local st, keys = ctx.st, {}
    for key in pairs(st.sent) do keys[#keys + 1] = key end
    for i = 1, #keys, ACK_BATCH do
        local batch = { unpack(keys, i, math.min(i + ACK_BATCH - 1, #keys)) }
        local reply = post({ recover = batch })
        for _, result in ipairs(reply.results) do
            local key = result.key
            local pending = st.sent[key]
            if pending then
                if result.status == "saved" then
                    if st.deletes[key] == false then
                        st.deletes[key] = result.revision
                    else
                        pending.rev = result.revision
                        st.records[key] = pending
                    end
                else
                    st.deletes[key] = nil
                    if result.status ~= "missing" then conflict(ctx, key) end
                end
                st.sent[key] = nil
            end
        end
    end
end

local function push(ctx, post)
    local ui, st, stats = ctx.ui, ctx.st, ctx.stats
    local queue = {}
    for key, rev in pairs(st.deletes) do
        if rev then queue[#queue + 1] = { key = key, revision = rev, deleted = true } end
    end
    for _, item in ipairs(ui.annotation.annotations) do
        if eligible(item) and item.enve_key and not ctx.oversized[item] then
            local rec = st.records[item.enve_key]
            if not rec or dirty(ui, item, rec) then
                local change = outgoing(ui, item, rec)
                change.revision = rec and rec.rev
                queue[#queue + 1] = change
            end
        end
    end
    for i = 1, #queue, CHANGE_BATCH do
        local batch = { unpack(queue, i, math.min(i + CHANGE_BATCH - 1, #queue)) }
        local sent = {}
        for _, c in ipairs(batch) do
            sent[c.key] = c
            if not c.deleted then st.sent[c.key] = record(c) end
        end
        ui:saveSettings()
        local reply = post({ changes = batch })
        for _, r in ipairs(reply.results or {}) do
            local c = type(r) == "table" and sent[r.key]
            if c then
                st.sent[c.key] = nil
                if (r.status == "saved" or r.status == "approximate") and (c.deleted or type(r.revision) == "string") then
                    stats.uploaded = stats.uploaded + 1
                    if c.deleted then
                        st.deletes[c.key] = nil
                    else
                        st.records[c.key] = { rev = r.revision, fp = digest(c), color = c.color, style = c.style }
                    end
                elseif r.status == "conflict" then
                    conflict(ctx, c.key)
                end
            end
        end
    end
    return #queue > 0
end

local function pull(ctx, post)
    local after = 0
    while true do
        local reply = post({ after = after })
        for _, it in ipairs(reply.items or {}) do
            if type(it) == "table" then apply(ctx, it) end
        end
        ctx.stats.skipped = ctx.stats.skipped + (tonumber(reply.skipped) or 0)
        local nxt = tonumber(reply.next)
        if not nxt or nxt <= after then return end
        after = nxt
    end
end

local function send_acks(ctx, post)
    local acks = ctx.acks
    for i = 1, #acks, ACK_BATCH do
        local batch = { unpack(acks, i, math.min(i + ACK_BATCH - 1, #acks)) }
        post({ ack = batch })
    end
end

function M.sync(ui, scope, post)
    local stats = { uploaded = 0, downloaded = 0, conflicts = 0, skipped = 0 }
    if not ui.rolling then return stats end

    local all = ui.doc_settings:readSetting(SETTING) or {}
    ui.doc_settings:saveSetting(SETTING, all)
    local st = all[scope] or { records = {}, deletes = {}, sent = {} }
    all[scope] = st

    local ctx = { ui = ui, st = st, stats = stats, index = {}, acks = {}, oversized = {}, conflicts = {} }
    local keyed
    for _, item in ipairs(ui.annotation.annotations) do
        if eligible(item) then
            if not is_key(item.enve_key) or ctx.index[item.enve_key] then
                item.enve_key = new_key()
                keyed = true
            end
            ctx.index[item.enve_key] = item
            if #item.pos0 > POS_MAX or #item.pos1 > POS_MAX or not item.text or not item.text:find("%S")
                    or too_long(item.text, TEXT_MAX) or too_long(item.note, NOTE_MAX) or too_long(item.chapter, CHAPTER_MAX) then
                ctx.oversized[item] = true
                stats.skipped = stats.skipped + 1
            end
        end
    end
    -- Keys must be durable before upload so a retried request reuses them.
    if keyed then ui:saveSettings() end

    recover(ctx, post)
    if push(ctx, post) then ui:saveSettings() end
    pull(ctx, post)
    ui:saveSettings()
    send_acks(ctx, post)

    if ctx.changed then UIManager:setDirty(ui.dialog, "ui") end
    return stats
end

function M.removed(ui, items)
    local all = ui.doc_settings:readSetting(SETTING)
    if not all then return end
    for _, item in ipairs(items) do
        if is_key(item.enve_key) then
            local key = item.enve_key
            for _, st in pairs(all) do
                local rec = st.records[key]
                if st.sent[key] then
                    st.deletes[key] = false
                    st.records[key] = nil
                elseif rec then
                    st.records[key] = nil
                    st.deletes[key] = rec.rev
                end
                for k, r in pairs(st.records) do
                    if r.alias == key then
                        st.records[k] = nil
                        st.deletes[k] = r.rev
                    end
                end
            end
        end
    end
end

return M
