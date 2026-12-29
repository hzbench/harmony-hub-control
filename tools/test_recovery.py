"""Exercise boot and network recovery in temporary directories, never a hub."""
from pathlib import Path
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def wifi_watchdog(base):
    """Run the real watchdog loop against a stand-in network. Every plan entry is the shell run before one more round."""
    base.mkdir()
    local, net, tools, calls, plan = base / "local", base / "net", base / "tools", base / "calls", base / "plan"
    answers, race, pid, uptime, route = base / "answers", base / "race", base / "ap.pid", base / "uptime", base / "route"
    conf = base / "wpa.conf"
    for path in (local, net, tools): path.mkdir()
    pending = local / "wifi.pending"

    def tool(name, body):
        (tools / name).write_text("#!/bin/sh\n" + body); (tools / name).chmod(0o755)

    tool("ps", "echo 'codex_webui --coordinator'; echo 'codex_webui 8080'\n")
    tool("codex_webui", "exit 0\n")
    # "race" makes a Wi-Fi trial begin while the gateway is being asked.
    tool("ping", f"for host; do :; done; echo \"$host\" >> '{base}/pinged'\n[ ! -f '{race}' ] || touch '{pending}'\n[ -f '{answers}' ]\n")
    tool("wpa_cli", f"echo \"$(cat '{base}/round') $*\" >> '{calls}'\n")
    tool("next-round", f"""[ -s '{plan}' ] || exit 1
step=$(head -n 1 '{plan}'); sed -i 1d '{plan}'
echo $(($(cat '{base}/round') + 1)) > '{base}/round'
echo "$(($(cut -d. -f1 '{uptime}') + 30)).25 1.00" > '{uptime}'
eval "$step"
""")
    script = (ROOT / "payload/scripts/maintenance.sh").read_text()
    for old, new in (("PATH=/data/codex/bin:", f"PATH={tools}:"), ("/data/codex/bin/", f"{tools}/"), ("/data/codex/local", str(local)),
                     ("/tmp/harmony-maintenance", str(base / "maintenance")), ("/cache/", f"{base}/"), ("/sys/class/net", str(net)),
                     ("/var/run/codex-recovery-ap.pid", str(pid)), ("/proc/net/route", str(route)), ("/proc/uptime", str(uptime)),
                     ("/etc/wpa_supplicant.conf", str(conf)), ("sleep 30", "next-round || exit 0")):
        assert old in script, old
        script = script.replace(old, new)
    (base / "maintenance.sh").write_text(script)
    header = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n"
    lan = "ath0\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n"

    def play(*steps, answering=True, start=50):
        """Round 0 is a healthy network unless told otherwise. Returns the rounds that reconnected, and the log."""
        for path in (calls, base / "pinged", pending, pid, race, answers, base / "maintenance.pid"): path.unlink(missing_ok=True)
        for name in ("ath0", "ath1"):
            if (net / name).exists(): (net / name).rmdir()
        (net / "ath0").mkdir(); (base / "round").write_text("0"); uptime.write_text(f"{start}.25 1.00\n")
        conf.write_text("network one\n")
        route.write_text(header + "eth1\t00000000\t0A000001\t0003\n" + lan + "ath0\t00000000\tC0A80701\t0003\t0\t0\t0\t00000000\n")
        plan.write_text("".join(step + "\n" for step in steps))
        if answering: answers.touch()
        result = subprocess.run(["sh", str(base / "maintenance.sh"), "watchdog"], check=True, capture_output=True, text=True, timeout=60)
        assert result.stderr == "" and plan.read_text() == "", result.stderr
        lines = calls.read_text().splitlines() if calls.exists() else []
        assert all(line.endswith(" -i ath0 reconfigure") for line in lines), lines
        return [int(line.split()[0]) for line in lines], result.stdout

    silent, back, same = f"rm -f '{answers}'", f"touch '{answers}'", ":"
    assert play(same, same)[0] == [] and set((base / "pinged").read_text().split()) == {"192.168.7.1"}, "the Wi-Fi gateway is asked"
    # One miss, or a few that are not in a row, do nothing.
    assert play(silent, back, same)[0] == []
    assert play(*[silent, same, same, same, back] * 3)[0] == [], "an answer starts the count again"
    # The fifth miss in a row reconnects, once. That also holds when the link and its route are gone.
    assert play(silent, *[same] * 3)[0] == []
    reconnected, log = play(silent, *[same] * 6)
    assert reconnected == [5] and log.count("reconnecting") == 1, (reconnected, log)
    assert play(f"{silent}; : > '{route}'", *[same] * 6)[0] == [5]
    # A long outage: 15 minutes (30 rounds) to the second reconnect, then twice as long, and one log line in all.
    reconnected, log = play(silent, *[same] * 129)
    assert reconnected == [5, 35, 95] and log.count("reconnecting") == 1, (reconnected, log)
    # The limit also holds between two outages, and is counted from boot, not from the first miss.
    reconnected, log = play(silent, *[same] * 4, back, silent, *[same] * 33)
    assert reconnected == [5, 35] and log.count("reconnecting") == 2, (reconnected, log)
    # A gateway that never answered, before or after a change of network, is not an outage.
    assert play(*[same] * 10, answering=False)[0] == []
    assert play(f"{silent}; sed -i s/C0A80701/C0A80801/ '{route}'", *[same] * 10)[0] == []
    # Changed Wi-Fi settings behind the same gateway address: that gateway has to answer before it is watched again.
    assert play(f"{silent}; echo 'network two' > '{conf}'", *[same] * 10)[0] == []
    assert play(f"echo 'network two' > '{conf}'", silent, *[same] * 6)[0] == [6]
    # Nothing during a pending trial, and the count starts over when it ends.
    trial, ended = f"{silent}; echo 1 > '{pending}'", f"rm -f '{pending}'"
    assert play(trial, *[same] * 20)[0] == []
    assert play(silent, same, same, same, f"echo 1 > '{pending}'", same, ended, *[same] * 4)[0] == [11]
    assert play(silent, same, same, same, f"touch '{race}'", *[same] * 10)[0] == [], "a trial that begins during the check"
    # Nothing while the recovery access point is starting (ath0 removed) or running (ath1, or its process).
    for access_point in (f"rmdir '{net}/ath0'", f"mkdir '{net}/ath1'", f"echo {os.getpid()} > '{pid}'"):
        assert play(f"{silent}; {access_point}", *[same] * 10)[0] == [], access_point
    assert play(f"{silent}; echo 99999999 > '{pid}'", *[same] * 5)[0] == [5], "the PID of an access point that ended"
    print("Wi-Fi watchdog: single misses, repeated misses, rate limit, pending trial and recovery access point passed")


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
        wifi_watchdog(base / "watchdog")
    print("Network recovery, Wi-Fi log startup, update health/rollback and bounded integration startup checks passed")


if __name__ == "__main__":
    run()
