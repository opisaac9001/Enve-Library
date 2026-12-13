local Device = require("device")
local UIManager = require("ui/uimanager")
local TextViewer = require("ui/widget/textviewer")
local _ = require("bookorbit_gettext")

local project = "https://github.com/bookorbit/bookorbit"
local source = "https://github.com/opisaac9001/Enve-Library/tree/main"

local function show()
    local links = {}
    if Device.openLink then
        links[1] = {
            { text = "Powered by BookOrbit", callback = function() Device:openLink(project) end },
            { text = _("Source code"), callback = function() Device:openLink(source) end },
        }
    end
    UIManager:show(TextViewer:new{
        title = _("Legal notices"),
        text = [[Enve Library · Modified December 11, 2026
Powered by Grimmory and Bookorbit

This is a modified version of BookOrbit and is not an official BookOrbit release.

Powered by BookOrbit
Copyright (C) 2025-2026 neon.
Additional copyright is held by the respective BookOrbit contributors.
Original project: ]] .. project .. [[

Licensed under the GNU Affero General Public License, version 3 only, with additional terms. This software is provided without warranty. You may redistribute and modify it under those terms.

Corresponding source, license and additional terms:
]] .. source,
        buttons_table = links,
        add_default_buttons = true,
    })
end

return { show = show }
