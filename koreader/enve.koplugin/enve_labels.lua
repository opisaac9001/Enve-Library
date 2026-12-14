-- SPDX-License-Identifier: AGPL-3.0-only
local _ = require("gettext")

local function truncate(s, max)
    if #s <= max then return s end
    local cut = max
    while cut > 0 and s:byte(cut + 1) and s:byte(cut + 1) >= 0x80 and s:byte(cut + 1) < 0xC0 do
        cut = cut - 1
    end
    return s:sub(1, cut) .. "…"
end

local function clean(s, max)
    if type(s) ~= "string" then return nil end
    s = s:gsub("[%z\1-\31\127]", " "):gsub("%s+", " "):gsub("^ ", ""):gsub(" $", "")
    if s == "" then return nil end
    return truncate(s, max)
end

local function titleOf(book)
    return clean(book.title, 200) or _("Untitled")
end

local function authorsOf(book, limit)
    if type(book.authors) ~= "table" then return nil end
    local names = {}
    for __, name in ipairs(book.authors) do
        name = clean(name, 80)
        if name then
            if #names == (limit or 3) then
                return table.concat(names, ", ") .. _(" et al.")
            end
            table.insert(names, name)
        end
    end
    return #names > 0 and table.concat(names, ", ") or nil
end

local function formatOf(file)
    local format = clean(file.format, 8)
    return format and format:upper() or _("File")
end

local function fileLabel(file)
    local name = clean(file.filename, 48)
    return name and formatOf(file) .. " · " .. name or formatOf(file)
end

local function validId(id)
    local kind = type(id)
    return kind == "number" or (kind == "string" and id ~= "")
end

return {
    clean = clean, truncate = truncate, title = titleOf, authors = authorsOf, format = formatOf,
    file = fileLabel, validId = validId,
}
