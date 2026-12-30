# Local API

Use `/api/v1`. JSON bodies are bounded to 512 KiB; most command bodies are
limited further. Responses describe hub acceptance, not IR reception.

## Connections

Each connection carries one request; the reply closes it. Eight requests are handled
at the same time. A connection that has sent nothing does not count: up to 32 can wait,
each for 5 seconds, and a new one takes the place of the oldest.

When all eight are taken, the hub reads the request (for at most 3 seconds) and answers
503 with `{"ok":false,"error":"The hub is busy. Try again."}`. If more than four are
being refused at once, it answers without waiting for the rest of the request, so the
connection can also be reset. A refused request is not acted on and never kept for later.

The headers must arrive within 5 seconds and the whole request within 15, without a pause
of more than 5; otherwise the hub closes the connection and does not act on the request.
It also gives up on a client that takes none of the reply for 10 seconds, and on any
request 45 seconds after receiving it.

## Page Files

The pages, scripts, styles and icons (`/`, `/app.js`, `/go`, `/go/go.js`, ...) are sent with
`Cache-Control: no-cache` and an `ETag` made from the file's content. A browser asks again on
every open, but when its `If-None-Match` still matches, the hub answers 304 without the file.
API replies are not cached this way.

`/` is a small page that opens `/go/`. It maps the original interface's addresses: `/#devices` to
`/go/#/manage`, `/#activities` to `/go/#/manage-activities`, `/#settings` to `/go/#/settings`, and
anything else, `/#remote` included, to `/go/`.

## Pairing

`GET /api/v1/session` reports pairing state, `buttonAvailable` and the current
controller's `buttonPending` state. `POST /api/v1/controllers/request` with
`{"name":"Phone","button":true}` starts a 90-second physical pairing request.
A fresh short press/release of the hub's Pair button approves that one request.
Every physically approved browser becomes an owner with full access.
Only one physical request can wait at once; competing requests return 409.
Restarting the service clears the physical approval window.

As a fallback on an unclaimed hub,
`POST /api/v1/controllers/claim` accepts `{"name":"Phone","code":"<installer-code>"}`.
Requests and claims set an HttpOnly, SameSite=Strict controller cookie and return
a CSRF token. Without `button:true`, `controllers/request` needs an existing owner
and waits for approval in Settings. A pending browser can cancel its own request
through `controllers/cancel` using its cookie and CSRF token.
An existing control-only browser can POST `controllers/upgrade` with its cookie
and CSRF token, then press Pair to become an owner without changing its identity.
Cancelling or expiring this request leaves its existing control access unchanged.

Authenticated requests send the cookie or `Authorization: Bearer <cookie-value>`.
Mutations also send
`X-Harmony-CSRF: <token>` and a matching Origin. Host must be the numeric hub
address and port; DNS aliases and cross-origin requests are rejected.

## Endpoints

| Path | Method | Purpose |
| --- | --- | --- |
| session | GET | Controller role and pairing state |
| controllers | GET/POST | Owner list, approval and revocation |
| devices | GET/POST | Inventory; owner create/update/delete |
| bluetooth/devices | GET | Saved Bluetooth profiles |
| bluetooth/pair | POST | Owner pairing/status actions |
| commands/send | POST | Enqueue a saved IR tap/hold or Bluetooth key |
| commands/save, commands/import | POST | Owner command editing/import |
| commands/learn | POST | Owner IR capture |
| activities/run | POST | Enqueue local activity, power off, "it's off" or estimated-state repair |
| activities/state | GET | Estimated local activity; empty ID means unknown; `restored` after a restart |
| activities/native | GET | Preserved original native activities |
| operations?id=<id> | GET | Operation state/result |
| operations | POST | Cancel or renew an owned hold |
| configuration | GET/POST | Versioned local layouts and activities |
| setup | POST | Choose keep or restore; fresh setup remains disabled |
| backups/portable, backups/full | GET | Owner exports |
| backups/restore | POST | Owner portable configuration restore |
| integrations/mqtt | GET/POST | Owner integration settings and latest runtime status; no password in replies |
| network/status | GET | Owner: current network, signal, reconnect count and Wi-Fi history |
| network/wifi, network/confirm | POST | Owner network trial/confirmation |
| maintenance/reboot | POST | Owner normal reboot |
| updates/begin, updates/chunk, updates/apply | POST | Owner signed release activation |
| updates/status | GET | Owner: installed software `version`, `pending` health check, last `result` |

## Commands And Holds

```json
{"deviceId":"<saved-id>","command":"VolumeUp","transport":"ir","mode":"hold"}
```

The response contains an operation ID and initial `queued` state.
Poll operations; terminal states are `completed`, `failed` and `cancelled`.
Renew a hold every 250 ms with `{"id":"<id>","action":"keepalive"}`. The reply is
the operation, so a hold needs no separate polling. Once the operation is over a
keepalive gets 409; read the operation once to learn how it ended. If the hub is
slow, limit how many keepalives wait for a reply.
Release with `action:"cancel"`. A lost lease stops after 1.2 seconds; every
hold stops after 30 seconds. Only its controller or the owner can cancel it.

Browser, activity and MQTT requests share one serialized command coordinator.
Activities may queue child operations; cancelling or revoking their controller
also stops the sequence. Bluetooth long holds are not advertised.

## Running Activity

`POST activities/run` takes `{"activityId":"<id>"}`. Two IDs are not activities, and need the same
permission as starting one:

| ID | Effect |
| --- | --- |
| `-1` | Stop: send the running activity's exit steps |
| `-2` | "It's off": forget the running activity and send nothing (only while `restored`, otherwise 409) |

After either one, `activities/state` reports `power-off`. With a saved activity, `"fixState":true`
sends its start steps again without the usual skipping.

The hub remembers the running activity in `/data/codex/local/activity-last.json`, written only when it
changes, so Stop and switching work as before after the hub or its activity service restarts. Starting up
sends no commands, and until an activity succeeds no power-on step is skipped. An activity request that was waiting or under way at the restart ends as `failed` and
is never carried out later.

After such a restart `activities/state` includes `"restored":true` until the next activity, Stop or
"it's off". If the restart came during a switch or stop, or after a cancelled one, `activityId` is empty:
nothing is claimed to be on, but Stop still sends the exit steps of the activity that ran before.
Without a readable file nothing is running, and `restored` is absent.

## Configuration And Backups

Owner configuration mutations include the last observed `revision`.
A stale revision returns 409 rather than overwriting another browser's work.
Malformed imports, unsupported schemas and low storage are rejected.

`POST devices` with `action:"create-profile"` creates an IR device with its
commands and remote layout in one transaction. Supply `revision`, `transport:"ir"`,
`name`, `manufacturer`, `model`, `type`, `source`, `payload` (the same line format
as `commands/import`) and `layout` (an array of `slot`, `label`, `command`).
Duplicate or invalid commands and assignments to missing commands reject the
whole setup. The response includes the new `deviceId`. This action never sends IR.

Configuration may contain `deviceSetup`, keyed by device ID. Each record stores
`source`, `status` (`untested`, `responded`, or `no-response`) and `testedCommand`.
New profiles start untested. A recorded response is the owner's confirmation of
that command only, not a guarantee about the whole profile. Command edits clear
the test record. Older devices without records have no recorded test result.

Browser restore changes portable device/activity resources only. Sensitive
exports contain Wi-Fi/MQTT settings, but restoring those credentials requires
desktop recovery. Full installer ZIP backups use `restore_backup.py`.

Wi-Fi changes retain the previous configuration for 90 seconds. Confirmation
requires the requested network to be connected; otherwise the old network is
restored. A reboot with an unconfirmed trial also restores it.

`GET network/status` returns `available`, `ssid`, `state` and `ip` from `wpa_cli status`,
plus, when the hub reports them, `signalDbm` and `quality` from `/proc/net/wireless`.
`reconnects` counts how often Wi-Fi came back after a drop since `reconnectsSince`;
it survives restarts. `events` holds the newest 40 entries, oldest first:

| Field | Meaning |
| --- | --- |
| `event` | `start` (the hub or its log started), `down` or `up` |
| `time`, `uptime` | Unix time (0 if the hub did not know the time) and seconds since boot |
| `reason`, `local` | `down`: IEEE 802.11 reason code, and `true` if `wpa_supplicant` said the hub itself ended the link (older versions never say). Absent when it gave no reason |
| `silent` | `down`: `wpa_supplicant` stopped or no longer answers |
| `signalDbm` | `down`: last signal seen before the drop |
| `seconds` | `up`: how long the link was down |

The log is kept in RAM and copied to `/data/codex/local/wifi-log.json` only when it
changes: at most five times in a row, then once per ten minutes. If the link flaps
faster than that and the hub loses power, the newest entries can be missing.

The hub also reconnects Wi-Fi by itself. About every 30 seconds `maintenance.sh` pings the
default gateway; after five failed checks in a row it runs `wpa_cli reconfigure`, at most
once per 15 minutes, waiting longer (up to 4 hours) while reconnecting does not help. It never acts on a gateway that has not answered a ping since the hub
started or its Wi-Fi settings changed (some routers ignore pings), while a Wi-Fi change waits for
confirmation, or while the recovery access point is on. `/cache/codex-init.log` says which
gateway is watched and when an outage first led to a reconnect.

## Compatibility

The old inventory/device-command reads and `/api/ir-send` /
`/api/bt-saved-command` are authenticated adapters. Older unprotected write,
raw protocol and MD5 update routes are removed. New integrations should use v1.

Pairing is not encryption. This service remains trusted-LAN HTTP.
