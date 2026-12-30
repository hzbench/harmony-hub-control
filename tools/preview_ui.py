"""Disposable browser fixture: memory-only setup, no hub connection or IR output."""
import argparse
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1] / "payload/www"
configuration = {"schemaVersion": 1, "revision": 1, "setupMode": "keep", "layouts": {}, "deviceSetup": {}, "activities": [
    {"id": "watch", "name": "Watch TV", "steps": [{"deviceId": "1", "command": "PowerOn", "transport": "ir"}], "exitSteps": [{"deviceId": "1", "command": "PowerOff", "transport": "ir"}],
     # Deliberately scrambled so the remote view has to find the dpad cross.
     "screen": {"columns": 4, "cells": [{"deviceId": "1", "command": c} for c in ["Right", "Back", "Up", "Input", "OK", "Mute", "Down", "HDMI 1", "Left"]],
                "pinned": [{"deviceId": "1", "command": c} for c in ["Home", "Rewind", "Play", "FastForward"]]}},
    {"id": "music", "name": "Listen to Music", "steps": [{"deviceId": "2", "command": "PowerOn", "transport": "ir"}], "exitSteps": []}]}
devices = [{"id": "1", "name": "LG C5", "manufacturer": "LG", "model": "C5", "type": "Television",
            "commands": [{"name": name} for name in ["PowerOn", "PowerOff", "VolumeUp", "VolumeDown", "Mute", "Up", "Down", "Left", "Right", "OK",
                                                      "Back", "Input", "Home", "Rewind", "Play", "FastForward", "HDMI 1"]]},
           {"id": "2", "name": "Receiver", "manufacturer": "Denon", "model": "X", "type": "Audio",
            "commands": [{"name": name} for name in ["PowerOn", "PowerOff", "VolumeUp", "VolumeDown", "Mute"]]}]


ROKU_COMMANDS = ["Home", "Back", "Up", "Down", "Left", "Right", "OK", "Menu", "Replay", "Rewind", "Play", "Fast forward", "Search"]
ROKU_TV_COMMANDS = ["Power", "Power on", "Power off", "Volume up", "Volume down", "Mute", "Channel up", "Channel down", "TV tuner", "HDMI 1", "HDMI 2", "HDMI 3", "HDMI 4", "AV"]


FIXTURE_APPS = [{"id": "12", "name": "Netflix"}, {"id": "2285", "name": "Hulu"}, {"id": "13535", "name": "Plex"}, {"id": "837", "name": "YouTube"},
                {"id": "291097", "name": "Disney Plus"}, {"id": "31440", "name": "Home"}]


def network_devices():
    """Rokus saved in the fixture's configuration, in the shape the hub lists them (no address)."""
    return [{"id": d["id"], "name": d["name"], "type": "Roku", "model": d["model"], "keyboard": True,
             "commands": [{"name": n} for n in ROKU_COMMANDS + (ROKU_TV_COMMANDS if d["model"] == "tv" else []) + [c["name"] for c in d.get("channels", [])]]}
            for d in configuration.get("networkDevices", [])]


def network_status():
    """A hub that dropped off Wi-Fi a few times, in the shape GET network/status reports it."""
    now = int(time.time())
    return {"ok": True, "available": True, "ssid": "Fixture Wi-Fi", "state": "COMPLETED", "ip": "192.0.2.10",
            "signalDbm": -71, "quality": 39, "reconnects": 3, "reconnectsSince": now - 9 * 86400, "events": [
                {"event": "start", "time": 0, "uptime": 21}, {"event": "up", "time": now - 90000, "uptime": 24},
                {"event": "down", "time": now - 50000, "uptime": 40024, "reason": 4, "signalDbm": -83},
                {"event": "up", "time": now - 49958, "uptime": 40066, "seconds": 42},
                {"event": "down", "time": now - 9000, "uptime": 81024, "reason": 3, "local": True, "signalDbm": -70},
                {"event": "up", "time": now - 8988, "uptime": 81036, "seconds": 12},
                {"event": "down", "time": now - 700, "uptime": 89324, "signalDbm": -72},
                {"event": "up", "time": now - 632, "uptime": 89392, "seconds": 68}]}


bluetooth_devices = [{"id": "b1", "name": "Fire TV stick", "type": "fire", "bdaddr": "02:00:00:00:00:01",
                      "commands": [{"name": name} for name in ["Up", "Down", "Select"]]}]


def save_device(body):
    """Create or update a device in memory, as POST devices does. Returns its ID (None for one that does not exist)."""
    bluetooth = body["transport"] == "bluetooth"
    listed = bluetooth_devices if bluetooth else devices
    fields = {k: body[k] for k in (("name", "type", "bdaddr") if bluetooth else ("name", "manufacturer", "model", "type"))}
    if body["action"] == "create":
        listed.append(dict(id=f"b{len(listed) + 1}" if bluetooth else str(max([int(d["id"]) for d in listed] + [0]) + 1), commands=[], **fields))
        return listed[-1]["id"]
    for d in listed:
        if d["id"] == body.get("deviceId"):
            d.update(fields)
            return d["id"]
    return None


def add_commands(body, names):
    """Add commands to a saved device; like the hub, that clears its test result."""
    for d in devices + bluetooth_devices:
        if d["id"] == body.get("deviceId"):
            d["commands"] += [{"name": n} for n in names if n not in [c["name"] for c in d["commands"]]]
    if body.get("deviceId") in configuration["deviceSetup"]:
        configuration["deviceSetup"][body["deviceId"]].update(status="untested", testedCommand="")


installed = {"version": "0.1.0", "result": ""}


# Settings fixtures: who is paired, and the MQTT form as the hub reports it (never with the password).
controllers = [{"id": "fixture", "name": "This phone", "role": "owner"}, {"id": "ha", "name": "Home Assistant", "role": "control"},
               {"id": "tablet", "name": "Kitchen tablet", "role": "pending"}]
mqtt = {"ok": True, "enabled": True, "broker": {"host": "192.0.2.20", "port": 1883, "username": "harmony"}, "status": {"state": "connected"}}


session_role = {"role": "owner"}   # --role control answers as a paired controller who is not the owner
# --role unpaired starts as a browser this hub does not know. A pairing request is granted by itself: the Pair button
# is "pressed", or the owner approves, this many seconds after it was asked for.
PAIRING_SECONDS = 6
pairing = {"claimed": True, "button": True, "since": 0.0, "pressing": False, "before": "unpaired"}


def session():
    """Who this browser is, as GET session reports it."""
    if pairing["since"] and time.time() - pairing["since"] >= PAIRING_SECONDS:
        session_role["role"] = "owner" if pairing["pressing"] else "control"
        pairing.update(since=0.0, pressing=False, claimed=True)
    answer = {"role": session_role["role"], "claimed": pairing["claimed"], "buttonAvailable": pairing["button"]}
    if answer["role"] != "unpaired":
        answer.update(id="fixture", csrf="fixture", buttonPending=pairing["pressing"])
    return answer


NATIVE_ACTIVITIES = {"activities": [{"id": "31415926", "label": "Watch a Movie", "type": "WatchTv", "note": "fixture"}]}
# With --slow N an activity start takes N seconds and can be cancelled, so its progress can be watched on a phone.
slow = {"seconds": 0, "started": 0.0, "cancelled": False, "request": {}}

# With --restored the fixture answers activities/state like a hub that restarted ({} = the page keeps its own value).
activity_state = {}


class Preview(BaseHTTPRequestHandler):
    def reply(self, value, status=200):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        responses = {"/api/v1/updates/status": {"ok": True, "version": installed["version"], "pending": False, "result": installed["result"]},
                     "/api/v1/session": session(), "/api/v1/activities/native": NATIVE_ACTIVITIES,
                     "/api/v1/configuration": configuration, "/api/v1/devices": {"devices": devices},
                     "/api/v1/bluetooth/devices": {"devices": bluetooth_devices}, "/api/v1/network/devices": {"devices": network_devices()},
                     "/api/v1/network/status": network_status(), "/api/v1/controllers": controllers, "/api/v1/integrations/mqtt": mqtt,
                     "/api/v1/backups/portable": {"schemaVersion": 1, "kind": "portable-setup", "configuration": configuration, "resources": {}},
                     "/api/v1/backups/full": {"schemaVersion": 1, "kind": "sensitive-hub-backup", "configuration": configuration, "resources": {}, "wifi": "fixture"},
                     "/api/v1/operations": {"state": "completed", "result": {"ok": True, "reply": "Fixture Roku", "apps": FIXTURE_APPS}}}
        if path == "/api/v1/operations" and slow["seconds"] and "fixture-activity" in self.path:
            elapsed = time.time() - slow["started"]
            state = "cancelled" if slow["cancelled"] else "completed" if elapsed >= slow["seconds"] else "running"
            return self.reply({"state": state, "result": {"ok": state == "completed"}})
        if path == "/api/v1/activities/state" and activity_state:
            return self.reply(activity_state)
        if path in responses:
            return self.reply(responses[path])
        name = {"/": "index.html", "/go": "go.html", "/go/": "go.html"}.get(path) or (path[4:] if path.startswith("/go/") else path[1:])
        if name not in {"index.html", "app.js", "app.css", "profiles.js", "icons.svg", "go.html", "go.js", "go.css"}:
            return self.reply({"error": "Fixture route not implemented"}, 404)
        body = (ROOT / name).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}[Path(name).suffix])
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 512000:
            return self.reply({"error": "Invalid request size"}, 400)
        body = json.loads(self.rfile.read(length))
        if self.path == "/api/v1/commands/send":
            sys.stderr.write("SENT %s\n" % json.dumps(body, sort_keys=True))  # so a run can show what was pressed
            return self.reply({"id": "fixture-no-transmission"})
        if self.path == "/api/v1/commands/type":
            sys.stderr.write("TYPED %r\n" % body.get("text"))  # so a run can show what the UI sent
            return self.reply({"id": "fixture-typed"}, 202)
        if self.path.startswith("/api/v1/updates/"):  # an update is accepted and "installed" without touching anything
            if self.path.endswith("/begin"):
                installed["next"] = json.loads(body.get("manifest", "{}")).get("version", "")
            if self.path.endswith("/apply"):
                installed.update(version=installed.get("next", installed["version"]), result="Release passed startup health checks (fixture)")
            return self.reply({"ok": True})
        if self.path == "/api/v1/controllers":  # approve or revoke; the hub answers with the new list
            if body.get("action") == "revoke":
                controllers[:] = [c for c in controllers if c["id"] != body.get("id")]
            for c in controllers:
                if c["id"] == body.get("id"):
                    c["role"] = "control"
            return self.reply(controllers)
        if self.path == "/api/v1/integrations/mqtt":
            mqtt.update(enabled=body["enabled"], broker={k: body[k] for k in ("host", "port", "username")},
                        status={"state": "connecting" if body["enabled"] else "disabled"})
            return self.reply(mqtt)
        if self.path in ("/api/v1/network/wifi", "/api/v1/network/confirm", "/api/v1/maintenance/reboot"):
            return self.reply({"ok": True})
        if self.path == "/api/v1/commands/learn":  # a made-up signal; nothing listens for one
            return self.reply({"ok": True, "raw": "F9470P2328S1164P246S246", "mode": "raw", "protocolId": 2, "keycode": "", "nec": "",
                               "analysis": "Raw timing captured (fixture)."})
        if self.path == "/api/v1/bluetooth/pair":
            return self.reply({"ok": True, "responseRaw": "--- adapter ---\nhci0: UP RUNNING (fixture, %s)" % body.get("action")})
        if self.path in ("/api/v1/controllers/request", "/api/v1/controllers/upgrade"):  # granted after a few seconds
            button = self.path.endswith("upgrade") or bool(body.get("button"))
            pairing.update(since=time.time(), pressing=button, before=session_role["role"])
            if self.path.endswith("request"):
                session_role["role"] = "pending"
            return self.reply({"ok": True, "role": session_role["role"], "csrf": "fixture"})
        if self.path == "/api/v1/controllers/claim":
            if body.get("code") != "fixture-code":
                return self.reply({"error": "The installer code is incorrect or has been used."}, 403)
            session_role["role"] = "owner"
            pairing["claimed"] = True
            return self.reply({"ok": True, "role": "owner", "csrf": "fixture"})
        if self.path == "/api/v1/controllers/cancel":
            session_role["role"] = pairing["before"]
            pairing.update(since=0.0, pressing=False)
            return self.reply({"ok": True})
        if self.path == "/api/v1/operations" and body.get("action") == "cancel":
            slow["cancelled"] = True
            return self.reply({"ok": True})
        if self.path == "/api/v1/operations" and body.get("action") == "keepalive":  # a held button stays held
            return self.reply({"id": body.get("id"), "state": "running"})
        if self.path == "/api/v1/activities/run":
            slow.update(started=time.time(), cancelled=False, request=body)
            sys.stderr.write("RUN %s\n" % json.dumps(body, sort_keys=True))
            if activity_state:
                activity_state.clear()
                activity_state.update(activityId="power-off" if body["activityId"] in ("-1", "-2") else body["activityId"], estimated=True)
            return self.reply({"id": "fixture-activity", "state": "running" if slow["seconds"] else "completed"}, 202)
        if body.get("revision") != configuration["revision"]:
            return self.reply({"error": "Configuration changed in another browser. Reload before saving."}, 409)
        if self.path == "/api/v1/setup":
            configuration.update(setupMode=body["mode"], revision=configuration["revision"] + 1)
            return self.reply({"ok": True})
        if self.path == "/api/v1/devices" and body.get("action") == "create-profile":
            device_id = str(max(int(d["id"]) for d in devices) + 1)
            devices.append(dict(id=device_id, **{k: body[k] for k in ("name", "manufacturer", "model", "type")},
                                commands=[{"name": row.split("|")[0]} for row in body["payload"].splitlines()]))
            configuration["layouts"][device_id] = body["layout"]
            configuration["deviceSetup"][device_id] = {"status": "untested", "source": body["source"], "testedCommand": ""}
            configuration["revision"] += 1
            return self.reply({"ok": True, "deviceId": device_id})
        if self.path == "/api/v1/devices" and body.get("action") == "delete":  # as the hub does: the device and its layout/setup record go
            listed = bluetooth_devices if body.get("transport") == "bluetooth" else devices
            listed[:] = [d for d in listed if d["id"] != body.get("deviceId")]
            configuration["layouts"].pop(body.get("deviceId"), None)
            configuration["deviceSetup"].pop(body.get("deviceId"), None)
            configuration["revision"] += 1
            return self.reply({"ok": True})
        if self.path == "/api/v1/devices" and body.get("action") in ("create", "update"):
            if not save_device(body):
                return self.reply({"error": "Device not found."}, 400)
            configuration["revision"] += 1
            return self.reply({"ok": True})
        if self.path in ("/api/v1/commands/save", "/api/v1/commands/import"):
            add_commands(body, [row.split("|")[0] for row in body["payload"].splitlines()] if "payload" in body else [body["name"]])
            configuration["revision"] += 1
            return self.reply({"ok": True})
        if self.path == "/api/v1/backups/restore":
            configuration.update(body["backup"]["configuration"], revision=configuration["revision"] + 1)
            return self.reply({"ok": True})
        if self.path == "/api/v1/configuration":
            configuration.update(body["configuration"])
            configuration["revision"] += 1
            return self.reply({"ok": True})
        self.reply({"error": "Fixture action not implemented"}, 400)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8097)
    parser.add_argument("--host", default="127.0.0.1",
                         help="Bind address. Anything other than 127.0.0.1 requires --allow-lan, "
                              "since it exposes this unauthenticated fixture (every request is "
                              "treated as the owner, no login) to your whole network.")
    parser.add_argument("--allow-lan", action="store_true",
                         help="Required to use --host with anything other than 127.0.0.1/localhost. "
                              "Only pass this on a trusted LAN, for a real device/emulator to reach "
                              "this fixture, and stop it when you're done.")
    parser.add_argument("--slow", type=float, default=0, metavar="SECONDS",
                         help="Make an activity start take this long (and be cancellable) instead of finishing at once.")
    parser.add_argument("--role", choices=["owner", "control", "unpaired"], default="owner",
                         help="Answer as this kind of browser: 'control' is a paired controller who is not the owner, "
                              "'unpaired' has to pair first (granted by itself after a few seconds).")
    parser.add_argument("--unclaimed", action="store_true",
                         help="With --role unpaired: a hub without an owner (installer code: fixture-code).")
    parser.add_argument("--no-pair-button", action="store_true", help="Answer as a hub whose Pair button is not available.")
    parser.add_argument("--first-run", action="store_true", help="Answer as a hub on which no setup was chosen yet.")
    parser.add_argument("--restored", metavar="ACTIVITY", nargs="?", const="",
                         help="Answer as a hub that restarted: with an activity ID (watch) while it was running, "
                              "without one in the middle of a switch.")
    args = parser.parse_args()
    if args.restored is not None:
        activity_state.update(activityId=args.restored, estimated=True, restored=True)
    slow["seconds"] = args.slow
    session_role["role"] = args.role
    pairing.update(claimed=not args.unclaimed, button=not args.no_pair_button)
    if args.first_run:
        configuration["setupMode"] = "unselected"
    if args.host not in ("127.0.0.1", "localhost") and not args.allow_lan:
        parser.error(f"binding to {args.host} exposes this unauthenticated fixture to your "
                      f"network - pass --allow-lan to confirm that's intended.")
    print(f"Memory-only UI fixture: http://{args.host}:{args.port}/", flush=True)
    HTTPServer((args.host, args.port), Preview).serve_forever()
