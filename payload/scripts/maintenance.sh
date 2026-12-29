#!/bin/sh
PATH=/data/codex/bin:/usr/sbin:/usr/bin:/sbin:/bin
ROOT=/data/codex/local

# Wi-Fi watchdog: reconnect when the router stops answering although it did before.
WIFI_MISSES=5   # failed checks in a row before a reconnect; one check per watchdog round (30 s)
WIFI_GAP=900    # seconds between two reconnects at least; doubled while reconnecting does not help
WIFI_GAP_MAX=14400
# All state is in memory: nothing is written to flash per check.
wifi_gateway=; wifi_answered=0; wifi_misses=0; wifi_last=; wifi_logged=0; wifi_conf=; wifi_gap=$WIFI_GAP; wifi_told=

# Default gateway of ath0. The kernel prints it in the CPU's byte order, which is already the right one on this
# big-endian hub.
wifi_route() {
  while read -r iface dest gate rest; do
    if [ "$iface" = ath0 ] && [ "$dest" = 00000000 ] && [ "$gate" != 00000000 ]; then
      printf '%d.%d.%d.%d' $(echo "$gate" | sed 's/../0x& /g')
      return
    fi
  done </proc/net/route
}

# True while something else owns the Wi-Fi: a change on trial, or the recovery access point. The access point removes
# ath0 before it creates ath1 and writes its PID last, so all three are checked.
wifi_busy() {
  [ -f "$ROOT/wifi.pending" ] && return 0
  [ -d /sys/class/net/ath0 ] || return 0
  [ -d /sys/class/net/ath1 ] && return 0
  ap=$(cat /var/run/codex-recovery-ap.pid 2>/dev/null)
  [ -n "$ap" ] && kill -0 "$ap" 2>/dev/null
}

wifi_check() {
  if wifi_busy; then wifi_misses=0; return; fi
  # Another network may sit behind the same gateway address: changed settings start the watching over.
  conf=$(cat /etc/wpa_supplicant.conf 2>/dev/null)
  if [ "$conf" != "$wifi_conf" ]; then
    wifi_conf=$conf; wifi_gateway=; wifi_answered=0; wifi_misses=0; wifi_logged=0; wifi_gap=$WIFI_GAP; wifi_told=
  fi
  # Without a route (the link is down) the last known gateway is asked.
  route=$(wifi_route 2>/dev/null)
  if [ -n "$route" ] && [ "$route" != "$wifi_gateway" ]; then
    wifi_gateway=$route; wifi_answered=0; wifi_misses=0
  fi
  [ -n "$wifi_gateway" ] || return
  if ping -c 2 -W 3 "$wifi_gateway" >/dev/null 2>&1; then
    [ "$wifi_answered" = 1 ] || echo "$(date) Wi-Fi watchdog: watching gateway $wifi_gateway"
    wifi_answered=1; wifi_misses=0; wifi_logged=0; wifi_gap=$WIFI_GAP
    return
  fi
  # A gateway that never answered may just ignore pings (or this hub has no usable ping): that is no outage.
  if [ "$wifi_answered" != 1 ]; then
    # Said once, so that a watchdog that never acts can be told from one with nothing to do.
    [ "$wifi_told" = "$wifi_gateway" ] || echo "$(date) Wi-Fi watchdog: gateway $wifi_gateway does not answer pings; not watching it yet"
    wifi_told=$wifi_gateway; return
  fi
  wifi_misses=$(expr "$wifi_misses" + 1)
  [ "$wifi_misses" -ge "$WIFI_MISSES" ] || return
  # Time since boot: the clock can jump when the hub learns the time.
  uptime=$(cut -d. -f1 /proc/uptime)
  if [ -n "$wifi_last" ] && [ "$(expr "$uptime" - "$wifi_last")" -lt "$wifi_gap" ]; then return; fi
  # The pings took seconds; a trial or the access point may have started meanwhile.
  if wifi_busy; then wifi_misses=0; return; fi
  # One line per outage, not one per attempt: the log is in flash.
  [ "$wifi_logged" = 1 ] || echo "$(date) Wi-Fi watchdog: gateway $wifi_gateway does not answer; reconnecting"
  if [ "$wifi_logged" = 1 ] && [ "$wifi_gap" -lt "$WIFI_GAP_MAX" ]; then wifi_gap=$(expr "$wifi_gap" \* 2); fi
  wifi_logged=1; wifi_last=$uptime; wifi_misses=0
  wpa_cli -i ath0 reconfigure >/dev/null 2>&1
}

case "$1" in
  wifi-try)
    sleep 2
    wpa_cli -i ath0 reconfigure >/dev/null 2>&1
    sleep 90
    if [ -f "$ROOT/wifi.pending" ]; then
      cp "$ROOT/wifi.previous" /etc/wpa_supplicant.conf && chmod 600 /etc/wpa_supplicant.conf
      /cache/harmony-recovery --sync
      wpa_cli -i ath0 reconfigure >/dev/null 2>&1
      rm -f "$ROOT/wifi.pending"
    fi
    ;;
  watchdog)
    exec 9>/tmp/harmony-maintenance.lock
    # The native coordinator has its own singleton lock. This PID is only for
    # the small log/recovery monitor, which never changes hardware partitions.
    if [ -f /tmp/harmony-maintenance.pid ]; then
      previous=$(cat /tmp/harmony-maintenance.pid)
      kill -0 "$previous" 2>/dev/null && exit 0
    fi
    echo $$ >/tmp/harmony-maintenance.pid
    # Programs older than --wifi-log would take it for a port number and start a second web server.
    wifi_log=0
    tr '\000' '\n' </data/codex/bin/codex_webui | grep -q -e '--wifi-log' && wifi_log=1
    while true; do
      /data/codex/bin/codex_webui --trim-logs
      if ! ps | grep '[c]odex_webui --coordinator' >/dev/null 2>&1; then
        /data/codex/bin/codex_webui --coordinator >/cache/codex-coordinator.log 2>&1 &
      fi
      if ! ps | grep '[c]odex_webui 8080' >/dev/null 2>&1; then
        /data/codex/bin/codex_webui 8080 >>/cache/codex-init.log 2>&1 &
      fi
      if [ "$wifi_log" = 1 ] && ! ps | grep '[c]odex_webui --wifi-log' >/dev/null 2>&1; then
        /data/codex/bin/codex_webui --wifi-log >/dev/null 2>&1 &
      fi
      wifi_check
      sleep 30
    done
    ;;
  *) exit 2 ;;
esac
