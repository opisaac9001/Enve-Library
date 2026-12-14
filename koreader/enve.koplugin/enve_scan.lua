-- SPDX-License-Identifier: AGPL-3.0-only
local ffiUtil = require("ffi/util")
local lfs = require("libs/libkoreader-lfs")
local util = require("util")

local MAX_FILES = 1024
local MAX_ENTRIES = 20000
local MAX_DIRS = 1000
local formats = {epub=true, kepub=true, pdf=true, cbz=true, cbr=true, djvu=true,
    fb2=true, mobi=true, azw=true, azw3=true, txt=true}

local function format(ext)
    return ext == "kepub" and "epub" or ext
end

local function fingerprint(path)
    if ffiUtil.realpath(path) ~= path then return end
    local stat = lfs.attributes(path)
    if not stat or stat.mode ~= "file" or stat.size <= 0 then return end
    local hash = util.partialMD5(path)
    if type(hash) == "string" and #hash == 32 and hash:match("^%x+$") then
        return hash:lower(), stat.size
    end
end

local function valid(copy)
    local ok, hash, bytes = pcall(fingerprint, copy.path)
    return ok and hash == copy.document and bytes == copy.bytes
end

local function start(folder, query, path, known)
    local root = ffiUtil.realpath(folder)
    if not root or root == "/" or lfs.attributes(root, "mode") ~= "directory" then error(404, 0) end
    local dirs, index, count = {root}, 1, 0
    local iter, handle
    local files, localFiles, matches = {}, {}, {}
    local status = {phase="files", checked=0, total=0, processed=0, skipped=0, duplicates=0, limited=false}
    local cursor = {page=0, offset=0}

    local function visit(name)
        if name:sub(1,1) == "." or name:find("[/%c]") then return end
        local full = dirs[index] .. "/" .. name
        if known[full] or ffiUtil.realpath(full) ~= full then return end
        local mode = lfs.attributes(full, "mode")
        if mode == "directory" and not name:match("%.sdr$") then
            if #dirs >= MAX_DIRS then status.limited = true
            else dirs[#dirs + 1] = full end
        elseif mode == "file" and formats[name:lower():match("%.([a-z0-9]+)$")] then
            local hash, bytes = fingerprint(full)
            if not hash then status.skipped = status.skipped + 1; return end
            status.checked = status.checked + 1
            if localFiles[hash] then
                localFiles[hash].duplicate = true
            else
                localFiles[hash] = {path=full, bytes=bytes}
                files[#files + 1] = {document=hash, bytes=bytes}
            end
        end
    end

    local function close()
        if handle and handle.close then handle:close() end
        iter, handle = nil, nil
    end

    local function openDir(dir)
        if ffiUtil.realpath(dir) == dir then return lfs.dir(dir) end
    end

    local function scanFiles()
        for _ = 1, 24 do
            if not dirs[index] or count >= MAX_ENTRIES or status.checked >= MAX_FILES then
                status.limited = status.limited or dirs[index] ~= nil
                close()
                status.phase = #files > 0 and "catalog" or "done"
                status.items = {}
                return
            end
            if not iter then
                local ok, fn, dir = pcall(openDir, dirs[index])
                if ok and fn then iter, handle = fn, dir
                else status.skipped = status.skipped + 1 end
            end
            local name
            if iter then
                local ok, value = pcall(iter, handle)
                if ok then name = value else close(); status.skipped = status.skipped + 1 end
            end
            if not name then
                iter, handle, index = nil, nil, index + 1
            else
                count = count + 1
                if not pcall(visit, name) then status.skipped = status.skipped + 1 end
            end
        end
    end

    local function scanCatalog()
        local result = query{section="discover", files=files, page=cursor.page, offset=cursor.offset}
        if type(result) ~= "table" or type(result.items) ~= "table" or type(result.total) ~= "number"
            or type(result.processed) ~= "number" then error(502, 0) end
        status.total, status.processed = result.total, result.processed
        status.skipped = status.skipped + (result.skipped or 0)
        for _, item in ipairs(result.items) do
            local copy = localFiles[item.document]
            local file = item.book.files[1]
            if copy and copy.bytes == item.bytes and file and file.downloadable
                and format(copy.path:lower():match("%.([a-z0-9]+)$")) == format(file.format) then
                local previous = matches[item.document]
                if previous and previous.file.version ~= file.version then copy.duplicate = true end
                matches[item.document] = {document=item.document, bytes=item.bytes,
                    path=copy.path, book=item.book, file=file}
            end
        end
        local next = result.next
        if next then
            if next.page < cursor.page or next.page == cursor.page and next.offset <= cursor.offset then error(502, 0) end
            cursor = next
            return
        end
        for hash, match in pairs(matches) do
            if localFiles[hash].duplicate then status.duplicates = status.duplicates + 1
            elseif not path(match.file) then table.insert(status.items, match) end
        end
        table.sort(status.items, function(a, b) return a.path < b.path end)
        status.phase = "done"
    end

    return {close = close, step = function()
        if status.phase == "files" then scanFiles()
        elseif status.phase == "catalog" then scanCatalog() end
        return status
    end}
end

return {start=start, valid=valid}
