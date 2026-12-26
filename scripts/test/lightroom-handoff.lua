-- Run from the repo root with Lua 5.1+ or texlua. No host, photos, network,
-- shell commands or filesystem writes are involved.
package.path = "hosts/lightroom/colorfm.lrplugin/?.lua;" .. package.path

local mode = arg[1]
local sameFolder = mode ~= "custom"
local result = (sameFolder and "/photos/" or "/results/") .. "IMG_ColorFM_2.tif"
local captions, feedback = {}, {}
local polls, adds, acknowledgements = 0, 0, 0
local connected, created, mayImport = false, false, false

local original = { localIdentifier = 17 }
function original:getRawMetadata(key)
    if key == "path" then return "/photos/IMG.CR3" end
end
function original:getFormattedMetadata() return "IMG.CR3" end
function original:checkPhotoAvailability() return true end

local catalog = {}
function catalog:getTargetPhoto() return original end
function catalog:getPath() return "/catalog.lrcat" end
function catalog:withWriteAccessDo(_, fn)
    assert(mayImport, "render_done alone cannot authorize a catalog write")
    fn()
end
function catalog:findPhotoByPath(path)
    assert(path == result)
    if mode == "existing" then return {} end
end
function catalog:addPhoto(path, parent, position)
    assert(path == result)
    if sameFolder and adds == 0 then
        assert(parent == original and position == "below")
    else
        assert(not parent and not position)
    end
    adds = adds + 1
    if mode ~= "failed-import" then return {} end
end

local dialogs = { message = function() error("unexpected modal") end }
if mode ~= "old-sdk" then
    dialogs.showBezel = function(text) table.insert(feedback, text) end
end
local sdk = {
    LrApplication = { activeCatalog = function() return catalog end },
    LrDialogs = dialogs,
    LrErrors = { throwUserError = function(text) error(text, 0) end },
    LrFileUtils = { isWritable = function() return sameFolder end },
    LrHttp = {}, LrPrefs = {},
    LrLocalization = { currentLanguage = function() return "zh_CN" end },
    LrPathUtils = {
        child = function(dir, file) return dir .. "/" .. file end,
        parent = function(path) return path:match("(.+)/[^/]+$") end,
        leafName = function(path) return path:match("[^/]+$") end,
    },
    LrProgressScope = function()
        return {
            done = function() end,
            isCanceled = function() return false end,
            setCaption = function(_, text) table.insert(captions, text) end,
        }
    end,
    LrTasks = { sleep = function() end },
}
function import(name) return assert(sdk[name], "Unexpected SDK call: " .. name) end

package.loaded.Exporter = {
    exportBase = function()
        assert(connected)
        return { path = "/scratch/IMG.tif" }
    end,
}

local engine = require "EngineClient"
engine.connect = function() connected = true return {} end
engine.launchApp = function() return true end
engine.request = function(_, method, path, body)
    if path == "/v1/lightroom/sessions" then
        assert(method == "POST" and body:find('"source":{', 1, true))
        created = true
        return '{"ok":true,"data":{"session":{"id":"s_1"}}}'
    end
    assert(created)
    if method == "POST" then
        assert(path == "/v1/lightroom/sessions/s_1/imported")
        acknowledgements = acknowledgements + 1
        if mode == "offline" or (mode == "retry" and acknowledgements == 1) then
            return nil, "connection lost"
        end
        return '{"ok":true,"data":{"session":{"state":"imported"}}}'
    end
    assert(path == "/v1/lightroom/sessions/s_1")
    polls = polls + 1
    assert(polls <= 4, "did not finish the hand-off")
    if mode == "imported" then return '{"ok":true,"state":"imported"}' end
    if mode == "canceled" then return '{"ok":true,"state":"canceled"}' end
    if polls == 1 then return '{"ok":true,"state":"rendering","render_done":false}' end
    if mode == "manual" or mode == "legacy" then
        if polls < 4 then
            if mode == "manual" then
                return '{"ok":true,"state":"rendering","render_done":true}'
            end
            return '{"ok":true,"state":"rendering","result_path":"' .. result .. '"}'
        end
    end
    mayImport = true
    return '{"ok":true,"state":"ready_to_import","result_path":"' .. result .. '"}'
end

local session = require "Session"
local ok, message = pcall(session.processCurrentPhoto)
if mode == "failed-import" then
    assert(not ok and message:find("未能把结果加入目录") and message:find(result, 1, true))
    assert(#feedback == 0 and acknowledgements == 0)
    return
end
assert(ok, message)
if mode == "imported" or mode == "canceled" then
    assert(adds == 0 and acknowledgements == 0 and #feedback == 0)
    return
end
assert(captions[1]:find("正在生成 TIFF"))
if mode == "manual" or mode == "legacy" then
    assert(captions[2]:find("TIFF 已生成") and captions[3]:find("继续导入"))
end
assert(captions[#captions]:find("正在导入 TIFF"))
assert(adds == (mode == "existing" and 0 or 1))
assert(acknowledgements == ((mode == "offline" or mode == "retry") and 2 or 1))
if mode == "old-sdk" then
    assert(#feedback == 0)
else
    assert(#feedback == 1 and feedback[1]:find("IMG_ColorFM_2.tif", 1, true))
    assert((feedback[1]:find("未能将状态同步") ~= nil) == (mode == "offline"))
    assert((feedback[1]:find("堆叠") ~= nil) == (sameFolder and mode ~= "existing" and mode ~= "offline"))
end
