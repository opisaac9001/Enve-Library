-- Run from the Enve Library root with Lua 5.1 or LuaJIT.
package.path = "koreader/enve.koplugin/?.lua;" .. package.path

local db = { rows = {}, missing = false, opens = 0 }

local function before(a, b)
    if a[3] ~= b[3] then return a[3] < b[3] end
    return a[2] < b[2]
end

package.loaded["datastorage"] = { getSettingsDir = function() return "/settings" end }
package.loaded["lua-ljsqlite3/init"] = { open = function(path, mode)
    assert(path == "/settings/statistics.sqlite3" and mode == "ro")
    if db.missing then error("unable to open database file") end
    db.opens = db.opens + 1
    return {
        close = function() end,
        prepare = function(_, sql)
            assert(not sql:upper():find("INSERT") and not sql:upper():find("UPDATE")
                and not sql:upper():find("DELETE") and not sql:upper():find("CREATE"))
            local out, i = {}, 0
            return {
                bind = function(_, ...)
                    local a = { ... }
                    if sql:find("count%(%*%)") then
                        local n = 0
                        for _, r in ipairs(db.rows) do
                            if r[1] == a[1] and (r[3] < a[2] or (r[3] == a[3] and r[2] <= a[4])) then n = n + 1 end
                        end
                        out[1] = { n }
                    else
                        local list = {}
                        for _, r in ipairs(db.rows) do
                            if r[1] == a[1] and r[3] <= a[2] and (r[3] > a[3] or (r[3] == a[4] and r[2] > a[5])) then
                                list[#list + 1] = r
                            end
                        end
                        table.sort(list, before)
                        for k = 1, math.min(tonumber(sql:match("LIMIT (%d+)")), #list) do
                            local r = list[k]
                            out[k] = { r[2], r[3], r[4], r[5] }
                        end
                    end
                end,
                step = function()
                    i = i + 1
                    return out[i]
                end,
                close = function() end,
            }
        end,
    }
end }

local sessions = require("enve_sessions")

local flushes = 0
local stats_settings = { is_enabled = true, min_sec = 5, max_sec = 120 }
local ui = {
    statistics = { id_curr_book = 1, settings = stats_settings },
    doc_settings = {
        data = {},
        saveSetting = function(self, name, value) self.data[name] = value end,
        readSetting = function(self, name) return self.data[name] end,
        flush = function() flushes = flushes + 1 end,
    },
    saveSettings = function() error("must not broadcast SaveSettings") end,
}

local SCOPE = string.rep("a", 64)
local BASE = 1700000000

local function add(book, page, started, duration, total)
    db.rows[#db.rows + 1] = { book, page, started, duration, total or 300 }
end

local server = { seen = {}, latest = 0, posts = 0, fail_at = nil, sent = {} }
local function post(body)
    if body.hello then return { scope = SCOPE, latest = server.latest } end
    server.posts = server.posts + 1
    if server.fail_at == server.posts then error("Network down", 0) end
    local events = body.events
    assert(#events >= 1 and #events <= 200)
    local changed = 0
    for _, e in ipairs(events) do
        local keys = 0
        for _ in pairs(e) do keys = keys + 1 end
        assert(keys == 4 and e.duration >= 1 and e.duration <= 86400 and e.page >= 1 and e.page <= e.totalPages)
        for _, v in pairs(e) do assert(v == math.floor(v)) end
        local key = e.started .. ":" .. e.page
        server.sent[#server.sent + 1] = key
        if not server.seen[key] then
            server.seen[key] = true
            changed = changed + 1
        end
        if e.started > server.latest then server.latest = e.started end
    end
    return { accepted = #events, changed = changed, latest = server.latest }
end

local function sends_of(key)
    local n = 0
    for _, k in ipairs(server.sent) do if k == key then n = n + 1 end end
    return n
end

-- Unavailable without a current book or database.
assert(sessions.sync({ doc_settings = ui.doc_settings }, post).unavailable)
assert(sessions.sync({ statistics = {}, doc_settings = ui.doc_settings }, post).unavailable)
db.missing = true
assert(sessions.sync(ui, post).unavailable and server.posts == 0)
db.missing = false

-- Empty history makes no requests.
local r = sessions.sync(ui, function() error("no network expected") end)
assert(not r.unavailable and r.sent == 0 and not r.more)

-- Existing history is imported in bounded batches; other books and invalid rows are never sent.
for i = 1, 2100 do add(1, (i % 300) + 1, BASE + i * 30, 20) end
for i = 1, 50 do add(2, i, BASE + i * 30 + 7, 20) end
add(1, 5, BASE + 15, 0)
add(1, 6, BASE + 16, 90000)
add(1, 400, BASE + 17, 30, 300)
add(1, 7, os.time() + 10 * 86400, 30)

r = sessions.sync(ui, post)
assert(r.sent == 1997 and r.changed == 1997 and r.more and not r.unavailable)
assert(server.posts == 10 and flushes == 10)
r = sessions.sync(ui, post)
assert(r.sent == 103 and r.changed == 103 and not r.more)
assert(#server.sent == 2100)
for i = 1, 50 do assert(not server.seen[(BASE + i * 30 + 7) .. ":" .. i]) end
assert(not server.seen[(BASE + 15) .. ":5"] and not server.seen[(BASE + 16) .. ":6"] and not server.seen[(BASE + 17) .. ":400"])

-- Nothing new means nothing resent.
local before_posts = server.posts
r = sessions.sync(ui, post)
assert(r.sent == 0 and not r.more and server.posts == before_posts)

-- New reading is sent incrementally.
add(1, 10, BASE + 100000, 45)
add(1, 11, BASE + 100045, 45)
r = sessions.sync(ui, post)
assert(r.sent == 2 and r.changed == 2)

-- A failed request keeps earlier progress and retries only what was not acknowledged.
for i = 1, 450 do add(1, (i % 300) + 1, BASE + 200000 + i * 30, 25) end
server.fail_at = server.posts + 2
local ok = pcall(sessions.sync, ui, post)
assert(not ok)
server.fail_at = nil
local sent_before = #server.sent
r = sessions.sync(ui, post)
assert(r.sent == 250 and r.changed == 250 and not r.more)
assert(#server.sent - sent_before == 250)

-- A late row below the high water is found; resending starts at the checkpoint before it.
local late = BASE + 1500 * 30 + 1
add(1, 299, late, 40)
r = sessions.sync(ui, post)
assert(sends_of(late .. ":299") == 1 and r.changed == 1)
assert(r.sent == 2556 - 1400 and not r.more)
before_posts = server.posts
assert(sessions.sync(ui, post).sent == 0 and server.posts == before_posts)

-- Ties on start time are ordered by page.
add(1, 20, BASE + 300000, 30)
add(1, 21, BASE + 300000, 30)
r = sessions.sync(ui, post)
assert(r.sent == 2)

-- A server that lost history receives everything again.
server.seen, server.latest = {}, 0
r = sessions.sync(ui, post)
assert(r.sent == 1997 and r.more)
while r.more do r = sessions.sync(ui, post) end

-- Malformed replies never advance the high water.
add(1, 30, BASE + 400000, 30)
ok = pcall(sessions.sync, ui, function(body)
    if body.hello then return { scope = SCOPE, latest = server.latest } end
    return { accepted = 1 }
end)
assert(not ok)
r = sessions.sync(ui, post)
assert(r.sent == 1)

-- A different statistics book id starts over for that scope.
ui.statistics.id_curr_book = 2
r = sessions.sync(ui, post)
assert(r.sent == 50 and r.changed == 50)
ui.statistics.id_curr_book = 1

-- An unsupported server is rejected before any events are sent.
before_posts = server.posts
ok = pcall(sessions.sync, ui, function(body)
    assert(body.hello)
    return {}
end)
assert(not ok and server.posts == before_posts)

-- Long histories keep a bounded checkpoint list that still locates late rows.
repeat r = sessions.sync(ui, post) until not r.more
for i = 1, 5000 do add(1, (i % 300) + 1, BASE + 500000 + i * 30, 25) end
repeat r = sessions.sync(ui, post) until not r.more
local marks = ui.doc_settings.data.enve_sessions[SCOPE].marks
assert(#marks > 0 and #marks <= 32)
late = BASE + 500000 + 4000 * 30 + 1
add(1, 3, late, 40)
local changed = 0
repeat
    r = sessions.sync(ui, post)
    changed = changed + r.changed
until not r.more
assert(sends_of(late .. ":3") == 1 and changed == 1)
before_posts = server.posts
assert(sessions.sync(ui, post).sent == 0 and server.posts == before_posts)

assert(stats_settings.is_enabled == true and stats_settings.min_sec == 5 and stats_settings.max_sec == 120)
local keys = 0
for _ in pairs(stats_settings) do keys = keys + 1 end
assert(keys == 3)
print("koreader sessions ok")
