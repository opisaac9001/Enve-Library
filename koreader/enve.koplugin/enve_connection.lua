-- SPDX-License-Identifier: AGPL-3.0-only
local http = require("socket.http")
local socketutil = require("socketutil")
local json = require("json")
local ltn12 = require("ltn12")
local md5 = require("ffi/sha2").md5

local function connect(ui)
    local settings = ui.kosync and ui.kosync.settings
    if not ui.document then
        local path = require("datastorage"):getSettingsDir() .. "/kosync.lua"
        settings = require("luasettings"):open(path):readSetting("settings")
    end
    local address = (settings and settings.custom_server or ""):gsub("/+$", "")
    if not address:match("^https?://[^%s?#]+/api/koreader$") or settings.username ~= "enve" or not settings.userkey then
        error(401, 0)
    end

    local userkey = settings.userkey
    local function request(path, sink, body)
        local data = body and json.encode(body)
        local headers = { ["x-auth-user"] = "enve", ["x-auth-key"] = userkey }
        if data then
            headers["content-type"] = "application/json"
            headers["content-length"] = tostring(#data)
        end
        socketutil:set_timeout(5, data and 20 or 120)
        local ok, sent, code, response = pcall(http.request, {
            url = address .. path, method = data and "POST" or "GET", redirect = false,
            headers = headers, source = data and ltn12.source.string(data), sink = sink,
        })
        socketutil:reset_timeout()
        if not ok or not sent or code ~= 200 then error(tonumber(code) or 0, 0) end
        return response
    end

    local function fetch(path, body)
        local chunks, total = {}, 0
        local response = request(path, function(chunk)
            if chunk then
                total = total + #chunk
                if total > 1048576 then return nil, "Response too large" end
                chunks[#chunks + 1] = chunk
            end
            return 1
        end, body)
        local length = response and tonumber(response["content-length"])
        if length and length ~= total then error(502, 0) end
        return table.concat(chunks)
    end

    local function post(path, body)
        return json.decode(fetch(path, body))
    end

    local function exchange(kind)
        local document = ui.kosync:getDocumentDigest()
        if type(document) ~= "string" or #document ~= 32 or not document:match("^%x+$") then error(404, 0) end
        return function(body) return post("/" .. kind .. "/" .. document, body) end
    end

    local function catalog()
        local lfs = require("libs/libkoreader-lfs")
        local util = require("util")
        local scope = md5(address .. "\n" .. userkey)
        local key, queue_key = "enve_downloads_" .. scope, "enve_queue_" .. scope
        local saved = G_reader_settings:readSetting(key) or {}
        local function query(body) return post("/catalog", body) end
        local function cover(id)
            local bytes = fetch(string.format("/catalog/%d/cover", id))
            if bytes:sub(1, 3) == "\255\216\255" or bytes:sub(1, 8) == "\137PNG\r\n\26\n"
                or (bytes:sub(1, 4) == "RIFF" and bytes:sub(9, 12) == "WEBP") then return bytes end
        end

        local function path(file)
            local entry = saved[file.version]
            if not entry or lfs.attributes(entry.path, "mode") ~= "file" then return end
            if entry.document and not require("enve_scan").valid(entry) then return end
            return entry.path
        end

        local function pending()
            return G_reader_settings:readSetting(queue_key) or {}
        end

        local function saveQueue(books)
            G_reader_settings:saveSetting(queue_key, #books > 0 and books or nil)
            G_reader_settings:flush()
        end

        local function completed(file)
            local queue = pending()
            for i, item in ipairs(queue) do
                if item.files[1].version == file.version then
                    table.remove(queue, i)
                    break
                end
            end
            saveQueue(queue)
        end

        local function localBooks()
            local items, books = {}, {}
            for version, entry in pairs(saved) do
                local book = entry.book
                if path({version = version}) then
                    if not books[book.id] then
                        local row = { id = book.id, title = book.title, authors = book.authors,
                            series = book.series, progress = book.progress, files = {} }
                        books[book.id] = row
                        table.insert(items, row)
                    end
                    table.insert(books[book.id].files, entry.file)
                else
                    saved[version] = nil
                end
            end
            table.sort(items, function(a, b) return a.title < b.title end)
            return items
        end

        local function remember(book, file, target, document, bytes)
            saved[file.version] = {path=target, file=file, document=document, bytes=bytes,
                book={id=book.id, title=book.title, authors=book.authors, series=book.series, progress=book.progress}}
            G_reader_settings:saveSetting(key, saved)
            completed(file)
        end

        local function discovery(folder)
            if settings.checksum_method == 1 then error(422, 0) end
            local known = {}
            for version, copy in pairs(saved) do
                if path({version=version}) then known[copy.path] = true end
            end
            return require("enve_scan").start(folder, query, path, known)
        end

        local function adopt(match)
            if settings.checksum_method == 1 then error(422, 0) end
            local file, book = match.file, match.book
            local scan = require("enve_scan")
            if path(file) or not scan.valid(match) then error(409, 0) end
            local result = query{section="link", id=book.id, fileId=file.id, version=file.version,
                method="binary", document=match.document, bytes=match.bytes}
            if result.document ~= match.document or not scan.valid(match) then error(409, 0) end
            remember(book, file, match.path, match.document, match.bytes)
            return true
        end

        local function download(book, file)
            local existing = path(file)
            if existing then return existing end
            local dir = G_reader_settings:readSetting("download_dir") or G_reader_settings:readSetting("lastdir")
            if not dir then return nil, "Choose a download folder in KOReader first." end
            local name = util.getSafeFilename(file.filename, dir, 180)
            local method = settings.checksum_method == 1 and "filename" or "binary"
            local allowed = {epub=true, kepub=true, pdf=true, cbz=true, cbr=true, djvu=true,
                fb2=true, mobi=true, azw=true, azw3=true, txt=true}
            local ext = name:lower():match("%.([a-z0-9]+)$")
            if not allowed[ext] or name:find("[/\\%c]") or name:sub(1, 1) == "."
                or (method == "filename" and name ~= file.filename) then
                return nil, "This filename cannot be saved safely with the selected matching method."
            end
            if not file.version:match("^%x+$") or #file.version ~= 64 then return nil end
            local url = string.format("/catalog/%d/%d/%s", book.id, file.id, file.version)
            local base = dir .. "/Enve-" .. file.version:sub(1, 12)
            local folder
            for i = 0, 15 do
                local candidate = i == 0 and base or base .. "-" .. i
                if lfs.mkdir(candidate) then
                    folder = candidate
                    break
                end
                if lfs.attributes(candidate .. "/" .. name) then
                    return nil, "A copy already exists. Check your download folder before retrying."
                end
                if lfs.attributes(candidate, "mode") ~= "directory" then break end
            end
            if not folder then return nil, "Choose a writable download folder without an existing copy." end
            local target, temp = folder .. "/" .. name, folder .. "/.download.part"
            local output = io.open(temp, "wb")
            if not output then lfs.rmdir(folder); return nil end
            local bytes = 0
            local ok, headers = pcall(request, url, function(chunk)
                if chunk then
                    if not output:write(chunk) then return nil, "Write failed" end
                    bytes = bytes + #chunk
                end
                return 1
            end)
            local closed = output:close()
            local function fail(message)
                os.remove(temp)
                lfs.rmdir(folder)
                return nil, message
            end
            if not ok and (headers == 404 or headers == 409 or headers == 412) then
                return fail("This edition changed or is unavailable. Choose it again from the library.")
            end
            if not ok and (headers == 401 or headers == 403) then
                return fail("Check your Enve reader key and download permission.")
            end
            if not ok or not closed or bytes == 0 then return fail("Download interrupted. Try again.") end
            local length = tonumber(headers["content-length"])
            local mime = (headers["content-type"] or ""):lower()
            if (length and bytes ~= length) or mime:find("html") or mime:find("json") then
                return fail("The server did not return a complete book.")
            end
            local document
            if method == "binary" then document = util.partialMD5(temp) else document = md5(name) end
            if not document then return fail("Could not read the downloaded file.") end
            local linked, result = pcall(query, {section="link", id=book.id, fileId=file.id,
                version=file.version, method=method, document=document})
            if not linked or type(result) ~= "table" or result.document ~= document then
                return fail("Could not verify this edition. Check its KOReader link in Enve Library.")
            end
            if lfs.attributes(target) or not os.rename(temp, target) then return fail("Could not save the book.") end
            remember(book, file, target)
            return target
        end
        return {
            query = query, localBooks = localBooks, path = path, download = download, cover = cover,
            pending = pending, saveQueue = saveQueue, completed = completed,
            discovery = discovery, adopt = adopt,
            open = function(filename)
                if ui.document then ui:switchDocument(filename) else ui:openFile(filename) end
            end,
        }
    end
    return {exchange = exchange, catalog = catalog}
end

return connect
