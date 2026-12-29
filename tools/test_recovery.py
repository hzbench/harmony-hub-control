"""Exercise boot and network recovery in temporary directories, never a hub."""
from pathlib import Path
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def run():
    with tempfile.TemporaryDirectory(prefix="harmony-recovery-") as directory:
        base = Path(directory)
        local = base / "local"
        local.mkdir()
        wifi, calls, fail = base / "wifi.conf", base / "calls", base / "fail"
        helper = base / "helper"
        helper.write_text(f'''#!/bin/sh
case "$1" in
 --update-health) [ ! -f '{fail}' ] ;;
 --rollback) echo rollback >> '{calls}'; rm -f '{local}/update.pending' ;;
esac
''')
        helper.chmod(0o755)
        script = (ROOT / "payload/scripts/release_recovery.sh").read_text()
        script = script.replace("/data/codex/local", str(local)).replace("/etc/wpa_supplicant.conf", str(wifi))
        script = script.replace("/cache/harmony-recovery", str(helper)).replace("sleep 1", "sleep 0")
        script = script.replace("/sbin/reboot", f"echo reboot >> '{calls}'")
        assert "/sbin/reboot" not in script and "/data/" not in script and "/cache/" not in script
        recovery = base / "recover.sh"
        recovery.write_text(script)
        wifi.write_text("bad network")
        (local / "wifi.previous").write_text("previous network")
        (local / "wifi.pending").write_text("1")
        subprocess.run(["sh", str(recovery), "recover-network"], check=True)
        assert wifi.read_text() == "previous network" and not (local / "wifi.pending").exists()
        assert os.stat(wifi).st_mode & 0o777 == 0o600
        (local / "update.pending").write_text("1")
        subprocess.run(["sh", str(recovery), "update-check"], check=True)
        assert not calls.exists() and not (local / "update.pending").exists()
        (local / "update.pending").write_text("1")
        fail.touch()
        subprocess.run(["sh", str(recovery), "update-check"], check=True)
        assert calls.read_text() == "rollback\nreboot\n" and not (local / "update.pending").exists()
        # Core readiness precedes the HBus listener on this hub. Discovery must wait for both.
        init = (ROOT / "payload/scripts/init.sh").read_text()
        block = init[init.index("  ready=0"):init.index(") &", init.index("  ready=0"))]
        core, tcp, discover = base / "core-ready", base / "tcp", base / "discover"
        block = block.replace("/tmp/harmony-operations/core-ready", str(core)).replace("/proc/net/tcp", str(tcp))
        block = block.replace("/data/codex/bin/codex_hbus", str(discover)).replace("sleep 1", "sleep 0")
        discover.write_text(f"#!/bin/sh\necho discovered >> '{calls}'\n")
        discover.chmod(0o755)
        startup = base / "startup.sh"
        startup.write_text(f"HUB_ID=19111956\nLOG='{base / 'startup.log'}'\n" + block)
        calls.unlink(); core.touch(); tcp.write_text("")
        subprocess.run(["sh", str(startup)], check=True)
        assert not calls.exists(), "core-ready alone must not start discovery"
        tcp.write_text("7F000001:1F98 00000000:0000 0A\n")
        core.unlink()
        subprocess.run(["sh", str(startup)], check=True)
        assert not calls.exists(), "the listener alone must not start discovery"
        core.touch()
        subprocess.run(["sh", str(startup)], check=True)
        assert calls.read_text() == "discovered\n"
        # The Wi-Fi log is started next to the other services, but only by a program that knows the option.
        watchdog = (ROOT / "payload/scripts/maintenance.sh").read_text()
        tools, program = base / "tools", base / "codex_webui"
        tools.mkdir(); (tools / "ps").write_text(f"#!/bin/sh\ncat '{base}/ps' 2>/dev/null\n"); (tools / "ps").chmod(0o755)
        watchdog = watchdog.replace("PATH=/data/codex/bin:", f"PATH={tools}:").replace("/data/codex/bin/codex_webui", str(program))
        watchdog = watchdog.replace("/tmp/harmony-maintenance", str(base / "maintenance")).replace("/cache/", f"{base}/").replace("sleep 30", "wait; exit 0")
        (base / "maintenance.sh").write_text(watchdog.replace("/data/codex/local", str(local)))
        assert "/data/" not in (base / "maintenance.sh").read_text() and "/cache/" not in (base / "maintenance.sh").read_text()
        for knows, running, expected in [(True, "", True), (True, "codex_webui --wifi-log", False), (False, "", False)]:
            calls.write_text(""); (base / "ps").write_text(running + "\n"); (base / "maintenance.pid").unlink(missing_ok=True)
            program.write_bytes(f"#!/bin/sh\necho \"run $1\" >> '{calls}'\nexit 0\n".encode() + b"\0--health\0" + (b"--wifi-log\0" if knows else b""))
            program.chmod(0o755)
            subprocess.run(["sh", str(base / "maintenance.sh"), "watchdog"], check=True)
            started = calls.read_text().splitlines()
            assert "run --coordinator" in started and "run 8080" in started and ("run --wifi-log" in started) is expected, (knows, running, started)
    print("Network recovery, Wi-Fi log startup, update health/rollback and bounded integration startup checks passed")


if __name__ == "__main__":
    run()
