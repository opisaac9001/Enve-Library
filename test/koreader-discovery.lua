package.path = "koreader/enve.koplugin/?.lua;" .. package.path

local folders = {
    ["/books"] = {".", "..", "nested", ".secret", "book.sdr", "link", "broken", "known.epub",
        "one.epub", "dup.epub", "two.pdf", "mislabeled.txt", "audio.mp3", "empty.epub"},
    ["/books/nested"] = {"renamed.EPUB", "three.cbz"},
}
local function digest(n) return string.format("%032x", n) end
local hashes = {
    ["/books/one.epub"]=1, ["/books/dup.epub"]=1, ["/books/two.pdf"]=2,
    ["/books/nested/renamed.EPUB"]=3, ["/books/nested/three.cbz"]=4, ["/books/mislabeled.txt"]=5,
}
local closed = 0
package.loaded["ffi/util"] = {
    realpath = function(path) return path == "/books/link" and "/other" or path end,
}
package.loaded["libs/libkoreader-lfs"] = {
    attributes = function(path, key)
        local stat = {
            mode = (folders[path] or path == "/books/broken") and "directory" or "file",
            size = path == "/books/empty.epub" and 0 or 64,
        }
        if key then return stat[key] end
        return stat
    end,
    dir = function(path)
        local names = assert(folders[path])
        local i = 0
        return function()
            i = i + 1
            return names[i]
        end, {close = function() closed = closed + 1 end}
    end,
}
package.loaded["util"] = {partialMD5 = function(path) return digest(assert(hashes[path])) end}
local scan = require("enve_scan")
local function missing() end
local function match(n, format, id)
    local file = {version=id or n, downloadable=true, format=format}
    return {document=digest(n), bytes=64, book={files={file}}}
end
local function query(body)
    assert(body.section == "discover" and #body.files == 5)
    for _, entry in ipairs(body.files) do
        for k in pairs(entry) do assert(k == "document" or k == "bytes") end
        assert(#entry.document == 32 and entry.bytes == 64)
    end
    if body.page == 0 then
        return {items={match(1,"epub"),match(2,"pdf")}, next={page=1,offset=0}, total=105, processed=100}
    end
    assert(body.page == 1 and body.offset == 0)
    return {items={match(2,"pdf",22),match(3,"kepub"),match(4,"cbz"),match(5,"pdf")}, total=105, processed=105}
end
local function begin(fn)
    return scan.start("/books", fn, function(file) return file.version == 4 end, {["/books/known.epub"]=true})
end
local job = begin(query)
assert(job.step().phase == "catalog")
assert(job.step().processed == 100)
local result = job.step()
assert(result.phase == "done" and #result.items == 1 and result.duplicates == 2)
assert(result.checked == 6 and result.skipped == 2)
local copy = result.items[1]
assert(copy.path == "/books/nested/renamed.EPUB" and scan.valid(copy))
hashes[copy.path] = 9
assert(not scan.valid(copy))
hashes[copy.path] = 3
assert(select(2,pcall(scan.start, "/", missing, missing, {})) == 404)
for _, code in ipairs({401,403,502}) do
    job = begin(function()
        if code == 502 then return {items={}, total=5, processed=0, next={page=0,offset=0}} end
        error(code,0)
    end)
    assert(job.step().phase == "catalog")
    assert(select(2,pcall(job.step)) == code)
end

local many = {}
folders["/books"] = many
for i = 1,1025 do
    many[i] = i .. ".epub"
    hashes["/books/"..many[i]] = i
end
job = begin(function() error("cancelled") end)
assert(job.step().phase == "files")
job.close()
assert(closed == 1)
job = begin(function(body)
    assert(#body.files == 1024)
    return {items={}, total=0, processed=0}
end)
for i = 1,50 do
    result = job.step()
    if result.phase == "done" then break end
end
assert(result.phase == "done" and result.limited and closed == 2)
print("KOReader discovery, ambiguous matches, limits and cancellation passed")
