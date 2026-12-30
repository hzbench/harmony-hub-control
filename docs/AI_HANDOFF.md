# AI Handoff

You are working on the Harmony Hub Control post-root runtime.

## Goal

Improve and maintain the local web UI and supporting hub services for an
already rooted Logitech Harmony Hub.

## Important Boundaries

- This repository is not the rooting tool.
- Do not add LAN or USB rooting material here.
- Do not include private keys, tokens, MQTT passwords, Home Assistant tokens,
  firmware dumps, or hub backups.
- The web UI and API require a paired controller. The hub's Pair button or a
  single-use installer code claims the first browser; see `docs/API.md` for
  pairing, roles, cookies and CSRF tokens.
- Pairing is not encryption. The service is plain HTTP: treat it as
  trusted-LAN-only and do not expose it to the internet.
- `install_webui.py` needs working owner SSH key access. `setup.py` is the
  desktop flow that can use the separate rooting tool first.

## Main Files

- `payload/source/codex_webui.c`, `payload/source/local_api.h`: native web
  server and `/api/v1` API.
- `payload/www/`: the HTML, CSS and JavaScript front end. `go.html`, `go.css` and
  `go.js` are the interface at `/go/`; `profiles.js` reads profile files and
  `icons.svg` holds its icons. `index.html` and `app.js` only send `/` and the
  original pages' addresses (`/#devices`, `/#activities`, `/#settings`) to `/go/`.
  They and the unused `app.css` must stay: the updater requires them in a release.
- `payload/core/localcore.lua`: local Lua core.
- `payload/mqtt/codexmqtt.lua`: Home Assistant MQTT bridge.
- `payload/scripts/init.sh`: hub boot startup for local services.
- `payload/scripts/recovery_ap.sh`: reset-button recovery AP flow.
- `payload/scripts/netservicestarter.lua`: local service starter that reads
  `/data/codex/cloud_blocker.conf` before starting or blocking Logitech cloud
  tasks.
- `install_webui.ps1`: Windows SSH uploader/installer.
- `install_webui.py`: Linux/macOS Python SSH uploader/installer.
- `restore_backup.py`: validates an installer backup ZIP and, with `--apply`,
  restores it. `restore_backup.ps1` runs it on Windows.

## Runtime Paths On Hub

```text
/data/codex/bin/codex_webui
/data/codex/bin/codex_hbus
/data/codex/bin/codex_hal_ltcp
/data/codex/bin/codex_dhcpd
/data/codex/bin/codex_portal
/data/codex/bin/codex_bthid_keyboard
/data/codex/www/
/data/codex/local/
/data/codex/init.sh
/data/codex/maintenance.sh
/data/codex/release_recovery.sh
/data/codex/bin/dropbearmulti
/cache/harmony-recovery
/opt/luaworks/tasks/connectserver/netservicestarter.lua
/data/codex/recovery_ap.sh
/data/codex/hub_id
/data/codex/cloud_blocker.conf
/data/codexmqtt/config.json
/pkg/codexmqtt/codexmqtt.lua
/opt/luaworks/tasks/codex/localcore.lua
/usr/sbin/dropbear
/usr/sbin/dropbearkey
/etc/init.d/rcS.local
```

## Current Feature Notes

- IR profile search uses the built-in Flipper-IRDB source plus repositories the
  user adds. Unsupported rows in a profile are excluded and counted.
- Flipper parsed protocols currently include `RC5`, `RC6`, `SIRC`, `SIRC15`,
  and `SIRC20` conversion to raw timing.
- New infrared device setup saves nothing until the final step, where the user chooses
  `Save and test` or `Save without testing`.
- Bluetooth HID keystroke accuracy matters. Prefer the included FIFO runtime
  (`/data/codex/bin/codex_bthid_keyboard`, symlinked as
  `/cache/bin/bthid_keyboard`) for text; it emits complete press/release frames
  per key and avoids long key-held repeats.
- MQTT should publish enough state for Home Assistant debugging, including IP
  address and bridge health.
- Cloud blocker defaults to enabled. The installer writes
  `/data/codex/cloud_blocker.conf` (`--skip-cloud-suppression` writes `0`);
  missing or `1` blocks cloudapi, PubNub, and package-manager tasks, while `0`
  allows them after reboot or network reconnect. The installer reboots the hub
  at the end unless `--no-apply-cloud-restart` is given.

## Verification Checklist

After changing web UI or runtime behavior:

1. If you changed `payload/source/`, rebuild `payload/bin/` first (`docs/BUILD.md`);
   the installer uploads the prebuilt programs. Deploy with `install_webui.ps1` on Windows or `python3 install_webui.py` on Linux/macOS.
2. Open `http://<hub-ip>:8080/` and pair the browser.
3. Check the pages you changed: Activities, Devices, Setup, the activity
   remote, a device remote (with its search), the remote editor, Roku, Software update, Settings (Controllers,
   Backups, Home Assistant, Wi-Fi, Reboot and recovery), Setup > Devices (add,
   edit, learn, test, Bluetooth, remote buttons), Setup > Activities (add, edit,
   order, delete), an old address such as `/#settings` and, in an unpaired
   browser, pairing.
4. Confirm an unpaired browser cannot control the hub.
5. Import a small IR profile and check the supported and unsupported counts.
6. Send one known-good IR command.
7. If Bluetooth changed, pair and send a short exact text script.
8. If MQTT changed, verify discovery and state topics in Home Assistant.
9. Tail `/cache/codex-init.log` and `/data/codex/ir-events.log`.
10. Validate the newest backup ZIP (nothing is changed without `--apply`):
    `python3 restore_backup.py <backup.zip> --hub-host <hub-ip> --key-path <owner-key>`
