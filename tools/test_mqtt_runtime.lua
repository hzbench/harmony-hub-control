-- Run from the repo root with Lua 5.1; no broker or device connection is made.
local tasks, files, broadcasts = {}, {}, 0
local flag = "/data/codex/reload_resources"
local sys = {
  safeCall = pcall,
  addTask = function(name, fn) tasks[name] = fn; return name end,
  sleep = function(ms) coroutine.yield(ms) end,
  broadcastMessage = function(name, resources)
    assert(name == "config_new" and #resources > 0)
    assert(files[flag .. ".loading"])
    broadcasts = broadcasts + 1
  end
}
package.loaded.socket = {}
package.loaded.system = sys
package.loaded.json = {decode = function() return {enabled = false} end}
package.loaded.log = {logger = function() return {notice = function() end} end}
package.loaded["tasks.connectserver.core.engine"] = {}
package.loaded["tasks.harmonywebservices.core.session"] = {getAccount = function() return {} end}
package.loaded["tasks.harmonywebservices.core.statedigest"] = {instance = function() return {} end}
local core = assert(loadfile("payload/core/localcore.lua"))()
package.loaded["tasks.codex.localcore"] = core
assert(loadfile("payload/mqtt/codexmqtt.lua"))("test_bridge")
test_bridge.discover()
assert(tasks.codexmqtt and tasks["harmony-local-resources"] and tasks["harmony-local-activities"])

local function upvalue(fn, name)
  for i = 1, 50 do
    local key, value = debug.getupvalue(fn, i)
    if key == name then return value end
  end
  error("missing upvalue " .. name)
end
local connection = upvalue(tasks.codexmqtt, "runConnection")
local recv = upvalue(connection, "recvPacket")
local function packet(parts, expected)
  local index = 0
  local sock = {receive = function()
    index = index + 1
    return unpack(parts[index] or {nil, "timeout", ""})
  end}
  local result, err
  local worker = coroutine.create(function() result, err = recv(sock) end)
  while coroutine.status(worker) ~= "dead" do assert(coroutine.resume(worker)) end
  if expected then assert(not result and err == expected, tostring(err))
  else assert(result and result.kind == 2 and result.body == "\0\0") end
end
packet({{"\32"}, {"\2"}, {"\0\0"}})
packet({{nil, "closed", ""}}, "closed")
packet({{"\32"}, {nil, "closed", ""}}, "closed")
packet({{"\32"}, {"\2"}, {nil, "timeout", "\0"}}, "incomplete packet")
packet({{"\32"}, {nil, "timeout", ""}}, "incomplete packet")
packet({{nil, "timeout", ""}}, "timeout")
packet({{"\32"}, {"\255"}, {"\255"}, {"\127"}}, "packet too large")

local oldOpen, oldRename, oldRemove = io.open, os.rename, os.remove
io.open = function(path, mode)
  if mode == "w" then return {write = function(_, value) files[path] = value end, close = function() end} end
  if not files[path] then return nil end
  return {read = function() return files[path] end, close = function() end}
end
os.rename = function(from, to)
  if not files[from] then return nil end
  files[to], files[from] = files[from], nil
  return true
end
os.remove = function(path) files[path] = nil; return true end
local worker = coroutine.create(tasks["harmony-local-resources"])
files["/data/resources/DeviceList.json"] = "{}"
files["/data/resources/ProtocolList.json"] = "{}"
files[flag] = "DeviceList\nProtocolList\n"
assert(coroutine.resume(worker))
assert(broadcasts == 1 and not files[flag] and not files[flag .. ".loading"])
-- Reloads continue even when the MQTT task never connects or runs.
files[flag] = "DeviceList\n"
assert(coroutine.resume(worker))
assert(broadcasts == 2 and not files[flag])
files[flag] = "DeviceList\n"
files["/data/codex/local/transaction/pending"] = "1"
assert(coroutine.resume(worker))
assert(broadcasts == 2 and files[flag])
files["/data/codex/local/transaction/pending"] = nil
assert(coroutine.resume(worker))
assert(broadcasts == 3 and not files[flag])
io.open, os.rename, os.remove = oldOpen, oldRename, oldRemove

local payloads, topics = {}, {}
package.loaded["tasks.harmonywebservices.core.session"].getAccount = function() return {} end
sys.getNetworkAttribute = function() return "192.0.2.1" end
sys.getFirmwareVersion = function() return "test" end
package.loaded.json.encode = function(payload)
  if payload.unique_id then payloads[payload.unique_id] = payload end
  return "{}"
end
upvalue(connection, "publishDiscovery")({send = function(_, packet)
  assert(packet:byte(1) == 49) -- Retained PUBLISH.
  topics[#topics+1] = packet
  return #packet
end}, {haDiscovery=true, clientId="test", baseTopic="hub", discoveryPrefix="ha", name="Hub"}, {devices={}})
local sensors = {
  activity_id={"Activity ID", "activityId", "mdi:identifier"},
  ip={"IP Address", "ip", "mdi:ip-network"},
  firmware={"Firmware", "firmware", "mdi:chip"},
  ir_devices={"IR Devices", "deviceCount", "mdi:remote"},
  ir_commands={"IR Commands", "commandCount", "mdi:counter"}
}
for id, expected in pairs(sensors) do
  local p = assert(payloads["test_" .. id])
  assert(p.name == expected[1] and p.icon == expected[3])
  assert(p.value_template == "{{ value_json." .. expected[2] .. " }}")
  assert(p.state_topic == "hub/state" and p.availability_topic == "hub/status")
  assert(p.entity_category == "diagnostic" and p.device.identifiers[1] == "test")
  local found = false
  for _, packet in ipairs(topics) do
    if packet:find("ha/sensor/test_" .. id .. "/config", 1, true) then found = true end
  end
  assert(found)
end
for id, key in pairs({uptime="uptime", wifi_signal="wifiSignalDbm"}) do
  local p = assert(payloads["test_" .. id])
  assert(p.state_topic == "hub/heartbeat" and p.availability_topic == "hub/status")
  assert(p.value_template:find("value_json." .. key, 1, true) and p.expire_after == 30 and p.entity_category == "diagnostic")
end
-- The heartbeat reports signal and the reconnect count of the hub's Wi-Fi log, and leaves out what is not known.
do
  local heartbeat, encode, open = upvalue(connection, "heartbeatPayload"), package.loaded.json.encode, io.open
  local present = {}
  package.loaded.json.encode = function(value) return value end
  io.open = function(path) return present[path] and {read = function() return present[path] end, close = function() end} or nil end
  local beat = heartbeat({clientId = "test"}, true)
  assert(beat.connected and beat.wifiReconnects == nil and beat.wifiSignalDbm == nil)
  present["/proc/net/wireless"] = "Inter-| sta-|\n face | tus |\n  ath0: 0000   39.  -71.  -95.   0\n"
  present["/tmp/harmony-operations/wifi-log"] = '{"reconnects":12,"since":1790000000,"events":[{"event":"up","time":1790000000}]}'
  beat = heartbeat({clientId = "test"}, true)
  assert(beat.wifiReconnects == 12 and beat.wifiSignalDbm == -71)
  package.loaded.json.encode, io.open = encode, open
end
print("MQTT disconnect, independent resource reload, and discovery checks passed")

-- Sequence switching skips shared-device power toggles but still sends inputs.
local requested = {}
local rawDecode, rawEncode = package.loaded.json.decode, package.loaded.json.encode
package.loaded.json.decode = function(value) return value end
package.loaded.json.encode = function(value) return value end
io.open = function(path, mode)
  if mode == "w" then return {write = function(_, value) files[path] = value end, close = function() end} end
  if files[path] == nil then return nil end
  return {read = function() return files[path] end, close = function() end}
end
core.command = function(command)
  requested[#requested + 1] = command
  local id = "step-" .. #requested
  files["/tmp/harmony-operations/" .. id .. ".json"] = {state = "completed"}
  return {id = id}
end
local previous = {steps = {{deviceId = "tv", role = "power-on"}}, exitSteps = {{deviceId = "tv", command = "Off"}, {deviceId = "amp", command = "Off"}}}
local op = {id = "activity-test", request = {steps = {{deviceId = "tv", command = "On", role = "power-on"}, {deviceId = "tv", command = "HDMI1"}}, exitSteps = {}}}
assert(core.runActivity(op, previous))
assert(#requested == 2 and requested[1].deviceId == "amp" and requested[2].command == "HDMI1")
op.request.fixState = true; requested = {}
assert(core.runActivity(op, previous))
assert(#requested == 2 and requested[1].command == "On")
files["/tmp/harmony-operations/activity-test.cancel"] = "1"
local ok, err = core.runActivity(op, previous)
assert(not ok and err == "cancelled")
-- Exercise the actual task: pcall cannot yield around a sequence on Lua 5.1.
os.rename, os.remove = function(from, to)
  files[to], files[from] = files[from], nil; return true
end, function(path) files[path] = nil; return true end
local root = "/tmp/harmony-operations/"
local sequence = {id = "delayed", kind = "activity", state = "queued",
  request = {id = "local-test", steps = {{kind = "delay", delayMs = 200}, {deviceId = "tv", command = "On"}}, exitSteps = {{deviceId = "tv", command = "Off"}}}}
-- Queued once the task is up: what is still queued when it starts is refused (see the restart tests below).
local activityWorker = coroutine.create(tasks["harmony-local-activities"])
assert(coroutine.resume(activityWorker) and #requested == 2)
files[root .. "activity-current"], files[root .. "delayed.json"] = sequence.id, sequence
local resumed, wait = coroutine.resume(activityWorker)
assert(resumed and wait == 100 and sequence.state == "running")
assert(coroutine.resume(activityWorker))
assert(coroutine.resume(activityWorker))
assert(sequence.state == "completed" and files[root .. "activity-state.json"].activityId == "local-test")
local interrupted = {id = "cancel-delay", kind = "activity", state = "queued",
  request = {id = "cancel-test", steps = {{kind = "delay", delayMs = 200}}}}
files[root .. "activity-current"], files[root .. "cancel-delay.json"] = interrupted.id, interrupted
assert(coroutine.resume(activityWorker))
assert(interrupted.state == "running")
files[root .. "cancel-delay.cancel"] = "1"
assert(coroutine.resume(activityWorker))
assert(interrupted.state == "cancelled" and files[root .. "activity-state.json"].activityId == "")
-- A cancelled start must not make the hub forget the activity that was running: Stop still powers it off.
requested = {}
local stopped = {id = "stop-after-cancel", kind = "activity", state = "queued", request = {id = "-1", stopAll = true, steps = {}}}
files[root .. "activity-current"], files[root .. "stop-after-cancel.json"] = stopped.id, stopped
for _ = 1, 20 do
  assert(coroutine.resume(activityWorker))
  if stopped.state ~= "queued" and stopped.state ~= "running" then break end
end
assert(stopped.state == "completed", "the stop finished, it was " .. tostring(stopped.state))
assert(#requested == 1 and requested[1].command == "Off", "Stop after a cancelled start still sends the previous activity's power-off")
-- And once Stop has run there is nothing left to power off.
requested = {}
local again = {id = "stop-twice", kind = "activity", state = "queued", request = {id = "-1", stopAll = true, steps = {}}}
files[root .. "activity-current"], files[root .. "stop-twice.json"] = again.id, again
for _ = 1, 20 do
  assert(coroutine.resume(activityWorker))
  if again.state ~= "queued" and again.state ~= "running" then break end
end
assert(again.state == "completed" and #requested == 0, "a second Stop sends nothing")
io.open, os.rename, os.remove = oldOpen, oldRename, oldRemove
package.loaded.json.decode, package.loaded.json.encode = rawDecode, rawEncode
print("Local activity switching, estimated-state repair and cancellation passed")

-- Restarts: the running activity is remembered on flash and nothing is ever sent on start.
do
  local cjson = require("cjson")
  local LAST, STATE = "/data/codex/local/activity-last.json", root .. "activity-state.json"
  local tmp, sent, worker, serial, flashWrites, flashFull, restarted = {}, {}, nil, 0, 0, false, nil
  local oldJson, oldAddTask = package.loaded.json, sys.addTask
  package.loaded.json = cjson
  io.open = function(path, mode)
    if mode == "w" then
      local flash = path:match("^/data/")
      if flash then flashWrites = flashWrites + 1 end
      return {write = function(_, value)
        if flash and flashFull then tmp[path] = ""; return nil, "No space left on device" end
        tmp[path] = value; return true
      end, close = function() return true end}
    end
    if tmp[path] == nil then return nil end
    return {read = function() return tmp[path] end, close = function() return true end}
  end
  os.rename = function(from, to)
    if tmp[from] == nil then return nil end
    tmp[to], tmp[from] = tmp[from], nil; return true
  end
  os.remove = function(path) tmp[path] = nil; return true end
  local function state() return cjson.decode(tmp[STATE]) end
  local function last() return tmp[LAST] and cjson.decode(tmp[LAST]) end
  local function opState(op) return cjson.decode(tmp[root .. op .. ".json"]).state end
  local function pump(n) for _ = 1, n do assert(coroutine.resume(worker)) end end
  local function sends(expected, why)
    local got = table.concat(sent, " ")
    assert(got == expected, why .. ": sent '" .. got .. "', expected '" .. expected .. "'"); sent = {}
  end
  -- A new Lua state in the hub: a fresh module and task. A reboot also empties /tmp.
  local function restart(reboot)
    sends("", "nothing unexpected before the restart")
    if reboot then for path in pairs(tmp) do if path:match("^/tmp/") then tmp[path] = nil end end end
    local module, task = assert(loadfile("payload/core/localcore.lua"))(), nil
    sys.addTask = function(name, fn) if name == "harmony-local-activities" then task = fn end return name end
    module.command = function(command)
      sent[#sent + 1] = command.deviceId .. ":" .. command.command
      local child = "child-" .. serial .. "-" .. #sent
      tmp[root .. child .. ".json"] = '{"state":"completed"}'
      return {id = child}
    end
    module.start()
    worker, restarted = coroutine.create(task), module
    pump(30)
    sends("", "a restart sends nothing")
  end
  local ACTIVITIES = {
    tv = {id = "tv", name = "TV", steps = {{deviceId = "tv", command = "On", role = "power-on"}, {deviceId = "tv", command = "HDMI1"}},
      exitSteps = {{deviceId = "tv", command = "Off"}, {deviceId = "amp", command = "Off"}}},
    music = {id = "music", steps = {{deviceId = "amp", command = "On", role = "power-on"}}, exitSteps = {{deviceId = "amp", command = "Off"}}},
    slow = {id = "slow", steps = {{deviceId = "fan", command = "On"}, {kind = "delay", delayMs = 1000}, {deviceId = "fan", command = "High"}}, exitSteps = {}},
    broken = {id = "broken", steps = {{deviceId = "bad"}}, exitSteps = {}},
    stop = {id = "power-off", steps = {}, exitSteps = {}, stopAll = true},
    off = {id = "power-off", steps = {}, exitSteps = {}, forget = true}}
  local function queue(name)
    serial = serial + 1; local op = "op-" .. serial
    tmp[root .. op .. ".json"] = cjson.encode({id = op, kind = "activity", state = "queued", request = ACTIVITIES[name]})
    tmp[root .. "activity-current"] = op
    return op
  end
  local function run(name) local op = queue(name); pump(40); assert(opState(op) == "completed", name .. " is " .. opState(op)); return op end
  local function fresh() tmp, sent = {}, {}; restart(true) end

  for _, reboot in ipairs({false, true}) do
    -- Idle.
    fresh(); restart(reboot)
    assert(state().activityId == "" and state().restored == nil and not tmp[LAST])
    run("stop"); sends("", "nothing to stop"); assert(not tmp[LAST])
    -- Running: Stop powers off, and only once.
    run("tv"); sends("tv:On tv:HDMI1", "start"); assert(state().activityId == "tv" and state().restored == nil)
    assert(last().activityId == "tv" and last().request.exitSteps[2].deviceId == "amp" and last().request.name == "TV")
    restart(reboot)
    assert(state().activityId == "tv" and state().restored == true and state().estimated == true)
    restart(reboot); assert(state().restored == true, "a second restart remembers it too")
    run("stop"); sends("tv:Off amp:Off", "Stop after a restart")
    assert(state().activityId == "power-off" and state().restored == nil and not tmp[LAST])
    -- After Stop.
    restart(reboot)
    assert(state().activityId == "" and state().restored == nil)
    run("stop"); sends("", "a Stop after Stop and a restart")
    -- Switching after a restart is the same as without one: shared devices stay on.
    run("tv"); sent = {}; run("music"); sends("tv:Off amp:On", "a switch without a restart")
    run("stop"); run("tv"); sent = {}; restart(reboot)
    run("music"); sends("tv:Off amp:On", "the same switch after a restart")
    assert(state().activityId == "music" and state().restored == nil and last().activityId == "music")
    -- A restored activity is unconfirmed: a power cut may have switched the device off, so power-on is sent again.
    run("stop"); run("tv"); sent = {}; run("tv"); sends("amp:Off tv:HDMI1", "no second power-on without a restart")
    restart(reboot); run("tv"); sends("amp:Off tv:On tv:HDMI1", "power-on again after a restart")
    run("tv"); sends("amp:Off tv:HDMI1", "confirmed once that succeeded")
    -- In the middle of a switch: the old activity is kept, nothing is claimed to be on, the rest is not sent.
    run("tv"); sent = {}
    local switching = queue("slow"); pump(5); sends("tv:Off amp:Off fan:On", "half a switch")
    assert(opState(switching) == "running" and last().activityId == "" and last().request.id == "tv")
    restart(reboot)
    assert(state().activityId == "" and state().restored == true)
    if not reboot then assert(opState(switching) == "failed") end
    run("stop"); sends("tv:Off amp:Off", "Stop after a restart in the middle of a switch"); assert(not tmp[LAST])
    -- "It's off" forgets and sends nothing, then or later.
    run("tv"); sent = {}; restart(reboot)
    run("off"); sends("", "It's off"); assert(state().activityId == "power-off" and state().restored == nil and not tmp[LAST])
    run("stop"); sends("", "Stop after It's off"); restart(reboot); assert(state().restored == nil)
  end

  -- Still queued when the task stops (it had no time to take it): refused, not carried out late.
  for _, name in ipairs({"stop", "music", "off"}) do
    fresh(); run("tv"); sent = {}
    local waiting = queue(name); restart(false)
    assert(opState(waiting) == "failed", name .. " is " .. opState(waiting))
    assert(state().activityId == "tv" and state().restored == true and last().activityId == "tv", "it changed nothing")
    run("stop"); sends("tv:Off amp:Off", "a new Stop still works")
  end
  fresh(); local first = queue("tv"); restart(false); assert(opState(first) == "failed" and not tmp[LAST])

  -- A cancelled switch keeps the old activity, across a restart too; a failed one forgets it, as before.
  fresh(); run("tv"); sent = {}
  local cancel = queue("slow"); pump(5); tmp[root .. cancel .. ".cancel"] = "1"; pump(3)
  assert(opState(cancel) == "cancelled" and last().activityId == ""); sent = {}
  restart(true); run("stop"); sends("tv:Off amp:Off", "Stop after a cancelled switch and a restart")
  run("tv"); sent = {}
  local command = restarted.command
  restarted.command = function(c) if c.deviceId == "bad" then return nil, "no such device" end return command(c) end
  local failed = queue("broken"); pump(5); assert(opState(failed) == "failed" and not tmp[LAST]); sent = {}

  -- Flash is written only on a change.
  fresh(); flashWrites = 0; pump(50); run("stop"); run("off"); assert(flashWrites == 0, "idle and Stop write nothing")
  run("tv"); assert(flashWrites == 1); pump(50); assert(flashWrites == 1)
  sent = {}; restart(false); assert(flashWrites == 1, "a restart writes nothing")
  run("music"); assert(flashWrites == 3, "a switch: under way, then done"); sent = {}
  -- A full flash: no half file, and not the previous activity either.
  flashFull = true; run("tv"); sent = {}
  assert(not tmp[LAST] and not tmp[LAST .. ".lua-new"] and state().activityId == "tv")
  flashFull = false; run("stop"); sends("tv:Off amp:Off", "Stop works without the file")

  -- Damaged files: nothing running, no crash.
  for _, raw in ipairs({"", "{", "null", "[]", "7", '{"activityId":"tv"}', '{"activityId":"tv","request":{"id":"tv"}}',
    '{"activityId":"tv","request":{"id":"music","steps":[],"exitSteps":[]}}', '{"request":{"id":"tv","steps":[],"exitSteps":[]}}',
    '{"activityId":"tv","request":{"id":"tv","steps":[1],"exitSteps":[]}}', '{"activityId":"tv","request":{"id":"tv","steps":[],"exitSteps":"x"}}'}) do
    fresh(); tmp[LAST] = raw; restart(true)
    assert(state().activityId == "" and state().restored == nil and not tmp[LAST], raw)
    run("stop"); sends("", "Stop with a damaged file")
  end
  io.open, os.rename, os.remove = oldOpen, oldRename, oldRemove
  package.loaded.json, sys.addTask = oldJson, oldAddTask
end
print("Activity restarts: idle, running, switching, queued, stopped, It's off, full flash and damaged files passed; nothing is sent on start")
