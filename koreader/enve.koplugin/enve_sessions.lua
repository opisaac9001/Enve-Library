-- SPDX-License-Identifier: AGPL-3.0-only
local DataStorage = require("datastorage")
local SQ3 = require("lua-ljsqlite3/init")

local SETTING = "enve_sessions"
local BATCH, MAX_BATCHES, MAX_MARKS = 200, 10, 32
local MAX_DURATION, FAR = 86400, 2 ^ 53

local ROWS = [[
SELECT page, start_time, duration, total_pages FROM page_stat_data
WHERE id_book = ? AND start_time <= ? AND (start_time > ? OR (start_time = ? AND page > ?))
ORDER BY start_time, page LIMIT ]] .. (BATCH + 1)

local UPTO = [[
SELECT count(*) FROM page_stat_data
WHERE id_book = ? AND (start_time < ? OR (start_time = ? AND page <= ?))]]

local M = {}

local function query(sql, ...)
    local opened, conn = pcall(SQ3.open, DataStorage:getSettingsDir() .. "/statistics.sqlite3", "ro")
    if not opened then return nil end
    local args, n = { ... }, select("#", ...)
    local ok, rows = pcall(function()
        local stmt = conn:prepare(sql)
        stmt:bind(unpack(args, 1, n))
        local out = {}
        while true do
            local row = stmt:step()
            if not row then break end
            out[#out + 1] = { tonumber(row[1]), tonumber(row[2]), tonumber(row[3]), tonumber(row[4]) }
        end
        stmt:close()
        return out
    end)
    pcall(conn.close, conn)
    return ok and rows or nil
end

local function count_upto(book, t, page)
    local rows = query(UPTO, book, t, t, page)
    return rows and rows[1][1]
end

local function is_int(v, lo, hi)
    return v ~= nil and v == math.floor(v) and v >= lo and v <= hi
end

local function event(row)
    local page, started, duration, total = row[1], row[2], row[3], row[4]
    if is_int(started, 1, FAR) and is_int(duration, 1, MAX_DURATION)
            and is_int(total, 1, 10000000) and is_int(page, 1, total) then
        return { page = page, totalPages = total, started = started, duration = duration }
    end
end

-- Marks are {t, p, n}: n rows of this book sort at or before (t, p) and were all delivered.
local function verify(book, marks)
    local last = marks[#marks]
    if not last then return true end
    local n = count_upto(book, last[1], last[2])
    if not n then return false end
    if n == last[3] then return true end
    for i, m in ipairs(marks) do
        local c = i == #marks and n or count_upto(book, m[1], m[2])
        if not c then return false end
        if c ~= m[3] then
            for j = #marks, i, -1 do marks[j] = nil end
            return true
        end
    end
    return true
end

local function thin(marks)
    if #marks <= MAX_MARKS then return end
    local kept = {}
    for i = #marks, 1, -2 do table.insert(kept, 1, marks[i]) end
    for i = 1, #marks do marks[i] = kept[i] end
end

local function number(v)
    v = tonumber(v)
    if not v or v ~= math.floor(v) or v < 0 then error("Invalid reading session reply", 0) end
    return v
end

function M.sync(ui, post)
    local result = { sent = 0, changed = 0, more = false, unavailable = false }
    local book = ui.statistics and tonumber(ui.statistics.id_curr_book)
    local total = book and count_upto(book, FAR, 0)
    if not total then
        result.unavailable = true
        return result
    end
    if total == 0 then return result end

    local hello = post({ hello = true })
    local scope = type(hello) == "table" and hello.scope
    if type(scope) ~= "string" or #scope ~= 64 or not scope:match("^%x+$") then
        error("This server does not support Enve reading sessions.", 0)
    end
    local latest = number(hello.latest or 0)

    local settings = ui.doc_settings
    local all = settings:readSetting(SETTING) or {}
    local st = all[scope]
    if type(st) ~= "table" or st.book ~= book or latest < (st.seen or 0) then
        st = { book = book, seen = latest, marks = {} }
    end
    all[scope] = st
    settings:saveSetting(SETTING, all)

    if not verify(book, st.marks) then
        result.unavailable = true
        return result
    end

    local horizon = os.time()
    for _ = 1, MAX_BATCHES do
        local at = st.marks[#st.marks] or { -1, 0, 0 }
        local rows = query(ROWS, book, horizon, at[1], at[1], at[2])
        if not rows then
            result.unavailable = true
            return result
        end
        result.more = #rows > BATCH
        if result.more then rows[#rows] = nil end
        if #rows == 0 then break end

        local events = {}
        for _, row in ipairs(rows) do
            events[#events + 1] = event(row)
        end
        if #events > 0 then
            local reply = post({ events = events })
            if type(reply) ~= "table" then error("Invalid reading session reply", 0) end
            if number(reply.accepted) ~= #events then error("Incomplete session reply", 0) end
            result.changed = result.changed + number(reply.changed)
            st.seen = number(reply.latest)
            result.sent = result.sent + #events
        end

        local tail = rows[#rows]
        st.marks[#st.marks + 1] = { tail[2], tail[1], at[3] + #rows }
        thin(st.marks)
        settings:saveSetting(SETTING, all)
        settings:flush()
        if not result.more then break end
    end
    return result
end

return M
