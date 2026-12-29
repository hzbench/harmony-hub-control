/* Wi-Fi history: when the hub's Wi-Fi link dropped and came back, and why, kept across restarts.
 *
 * "codex_webui --wifi-log" (started by maintenance.sh) leaves wpa_cli running and reads the events it prints, so a short
 * drop is seen together with its reason code. "wpa_cli status" is also asked every few seconds: it gives the first state,
 * and catches a change if the events cannot be read.
 *
 * The current log is in RAM (WIFI_LOG_LIVE), which the web API and the MQTT heartbeat read. Flash (WIFI_LOG_SAVED) is
 * written only when the log changed, never per poll, and at most WIFI_LOG_BURST times in a row and then once per
 * WIFI_LOG_REFILL seconds, however often the link flaps. The log holds the newest WIFI_LOG_MAX events.
 *
 * The live file has no ".json" ending on purpose: every *.json in LOCAL_OPS is taken for a queued command. */
#include <sys/ioctl.h>
#include <termios.h>
#ifndef LOCAL_WPA_EVENTS_CMD
#define LOCAL_WPA_EVENTS_CMD "wpa_cli -i ath0"
#endif
#ifndef LOCAL_WIRELESS_FILE
#define LOCAL_WIRELESS_FILE "/proc/net/wireless"
#endif
#ifndef WIFI_LOG_POLL
#define WIFI_LOG_POLL 10.0    /* seconds between two "wpa_cli status" */
#endif
#ifndef WIFI_LOG_RECHECK
#define WIFI_LOG_RECHECK 2.0  /* a status that disagrees with the log is asked again after this long */
#endif
#define WIFI_LOG_RESPAWN 60.0
#define WIFI_LOG_MAX 40
#define WIFI_LOG_BURST 5
#define WIFI_LOG_REFILL 600.0
#define WIFI_LOG_BYTES 16384
#define WIFI_LOG_LIVE LOCAL_OPS "/wifi-log"
#define WIFI_LOG_SAVED LOCAL_ROOT "/wifi-log.json"

enum { WIFI_UNKNOWN = -1, WIFI_DOWN = 0, WIFI_UP = 1, WIFI_SILENT = 2 };
struct wifi_monitor {
    cJSON *log;
    int state, disagree, changed;
    int silent, reattach;         /* wpa_supplicant stopped answering; its events need a new wpa_cli */
    int has_signal, signal;       /* last signal seen while connected */
};
static volatile sig_atomic_t wifi_log_stop;
static void wifi_log_signal(int sig) { (void)sig; wifi_log_stop = 1; }
static double wifi_log_uptime(void) { return local_milliseconds() / 1000; }
/* The hub has no battery clock: until it has network time, "now" is not a usable date and 0 is stored instead. */
static double wifi_log_time(void) { time_t now = time(NULL); return now > 1577836800 ? (double)now : 0; }

/* Link quality and signal (dBm) of the first interface in /proc/net/wireless, read as codexmqtt.lua reads it. */
static int wifi_signal(int *quality, int *dbm) {
    char raw[1024], *line, *save = NULL; float link, level;
    if (read_text(LOCAL_WIRELESS_FILE, raw, sizeof(raw)) <= 0) return 0;
    for (line = strtok_r(raw, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
        char *colon = strchr(line, ':');
        if (!colon || sscanf(colon + 1, " %*x %f %f", &link, &level) != 2) continue;
        if (level > 0) level -= 256;  /* some drivers report the dBm value unsigned */
        *quality = (int)link; *dbm = (int)level; return 1;
    }
    return 0;
}
static cJSON *wifi_log_read(const char *path) {
    cJSON *log = lj_read(path, WIFI_LOG_BYTES);
    if (cJSON_IsObject(log) && cJSON_IsArray(lj_get(log, "events")) && lj_int(log, "reconnects", -1) >= 0) return log;
    cJSON_Delete(log); return NULL;
}
static cJSON *wifi_log_last(const cJSON *log) {
    cJSON *events = lj_get(log, "events"); int n = cJSON_GetArraySize(events);
    return n ? cJSON_GetArrayItem(events, n - 1) : NULL;
}
static cJSON *wifi_log_add(struct wifi_monitor *m, const char *name) {
    cJSON *event = cJSON_CreateObject(), *events = lj_get(m->log, "events");
    cJSON_AddStringToObject(event, "event", name);
    cJSON_AddNumberToObject(event, "time", wifi_log_time());
    cJSON_AddNumberToObject(event, "uptime", (double)(long)wifi_log_uptime());
    cJSON_AddItemToArray(events, event);
    while (cJSON_GetArraySize(events) > WIFI_LOG_MAX) cJSON_DeleteItemFromArray(events, 0);
    m->changed = 1; return event;
}
static void wifi_log_down(struct wifi_monitor *m, int reason, int local, int silent) {
    cJSON *event;
    if (m->state == WIFI_UP) {
        event = wifi_log_add(m, "down");
        if (reason > 0) { cJSON_AddNumberToObject(event, "reason", reason); if (local) cJSON_AddBoolToObject(event, "local", 1); }
        if (silent) cJSON_AddBoolToObject(event, "silent", 1);  /* wpa_supplicant itself stopped or does not answer */
        if (m->has_signal) cJSON_AddNumberToObject(event, "signalDbm", m->signal);
    }
    m->state = WIFI_DOWN; m->disagree = 0;
}
static void wifi_log_up(struct wifi_monitor *m) {
    if (m->state != WIFI_UP) {
        m->has_signal = 0;  /* the last reading belongs to the connection before */
        cJSON *last = wifi_log_last(m->log), *event; double lost = -1;
        /* Only a return after a logged drop is a reconnect; the first connection after a start is not. */
        if (!strcmp(lj_str(last, "event"), "down")) {
            lost = wifi_log_uptime() - lj_int(last, "uptime", 0);
            cJSON_SetNumberValue(lj_get(m->log, "reconnects"), lj_int(m->log, "reconnects", 0) + 1);
        }
        event = wifi_log_add(m, "up");
        if (lost >= 0) cJSON_AddNumberToObject(event, "seconds", (double)(long)lost);
    }
    m->state = WIFI_UP; m->disagree = 0;
}
/* One line that wpa_cli printed. Older versions give no reason with the disconnect event; then none is logged. */
static void wifi_log_line(struct wifi_monitor *m, const char *line) {
    const char *reason;
    if (strstr(line, "CTRL-EVENT-DISCONNECTED")) {
        reason = strstr(line, " reason=");
        wifi_log_down(m, reason ? atoi(reason + 8) : 0, strstr(line, " locally_generated=1") != NULL, 0);
    } else if (strstr(line, "CTRL-EVENT-CONNECTED")) wifi_log_up(m);
    else if (strstr(line, "CTRL-EVENT-TERMINATING")) { wifi_log_down(m, 0, 0, 1); m->reattach = 1; }
}
/* What "wpa_cli status" says. The handshake states also occur while connected (key renewal) and tell nothing. */
static int wifi_log_status(void) {
    static const char *down[] = {"DISCONNECTED", "INACTIVE", "INTERFACE_DISABLED", "SCANNING", "AUTHENTICATING", "ASSOCIATING"};
    char raw[1024], state[32]; size_t i;
    if (run_cmd(LOCAL_WPA_STATUS_CMD, raw, sizeof(raw)) != 0) return WIFI_SILENT;
    wpa_field(raw, "wpa_state", state, sizeof(state));
    if (!state[0]) return WIFI_SILENT;
    if (!strcmp(state, "COMPLETED")) return WIFI_UP;
    for (i = 0; i < sizeof(down) / sizeof(down[0]); i++) if (!strcmp(state, down[i])) return WIFI_DOWN;
    return WIFI_UNKNOWN;
}
static void wifi_log_poll(struct wifi_monitor *m) {
    int seen = wifi_log_status(), quality, dbm;
    if (seen == WIFI_SILENT) m->silent = 1;
    else if (m->silent) { m->silent = 0; m->reattach = 1; }  /* it may have restarted */
    /* An event carries the reason, so give it time to arrive before a changed status alone is logged. */
    if (seen == WIFI_UNKNOWN || seen == m->state || (seen == WIFI_SILENT && m->state != WIFI_UP)) m->disagree = 0;
    else if (m->state == WIFI_UNKNOWN || ++m->disagree >= (seen == WIFI_SILENT ? 3 : 2)) {
        if (seen == WIFI_UP) wifi_log_up(m); else wifi_log_down(m, 0, 0, seen == WIFI_SILENT);
    }
    if (seen == WIFI_UP && m->state == WIFI_UP && wifi_signal(&quality, &dbm)) { m->has_signal = 1; m->signal = dbm; }
}
/* Events logged before the hub knew the time get their date once it does. Only this start's events can be dated. */
static void wifi_log_date(struct wifi_monitor *m) {
    double now = wifi_log_time(), up = wifi_log_uptime(); cJSON *events = lj_get(m->log, "events"), *event; int i;
    if (!now) return;
    if (!cJSON_GetNumberValue(lj_get(m->log, "since"))) { cJSON_SetNumberValue(lj_get(m->log, "since"), now); m->changed = 1; }
    for (i = cJSON_GetArraySize(events) - 1; i >= 0; i--) {
        event = cJSON_GetArrayItem(events, i);
        if (cJSON_IsNumber(lj_get(event, "time")) && lj_get(event, "time")->valuedouble == 0) {
            cJSON_SetNumberValue(lj_get(event, "time"), now - (double)(long)(up - lj_int(event, "uptime", 0))); m->changed = 1;
        }
        if (!strcmp(lj_str(event, "event"), "start")) break;
    }
}
/* Start wpa_cli on a terminal of its own: into a pipe it would hold its output back until a block is full, and it stops
   when its input ends. Returns the terminal, or -1 (then the status polls are all there is). */
static int wifi_log_events(pid_t *child) {
    int master = open("/dev/ptmx", O_RDWR | O_NOCTTY), slave = -1, unlock = 0, number; char name[32]; struct termios t;
    if (master < 0) return -1;
    fcntl(master, F_SETFD, FD_CLOEXEC);
    if (ioctl(master, TIOCSPTLCK, &unlock) == 0 && ioctl(master, TIOCGPTN, &number) == 0) {
        snprintf(name, sizeof(name), "/dev/pts/%d", number); slave = open(name, O_RDWR | O_NOCTTY);
    }
    if (slave < 0) { close(master); return -1; }
    if (tcgetattr(slave, &t) == 0) { t.c_lflag &= ~ECHO; tcsetattr(slave, TCSANOW, &t); }
    *child = fork();
    if (*child == 0) {
        setsid(); ioctl(slave, TIOCSCTTY, 0);  /* so wpa_cli ends with this process */
        dup2(slave, 0); dup2(slave, 1); dup2(slave, 2); if (slave > 2) close(slave);
        unsetenv("HOME");  /* no command history file */
        execl("/bin/sh", "sh", "-c", "exec " LOCAL_WPA_EVENTS_CMD, (char *)NULL); _exit(127);
    }
    close(slave);
    if (*child < 0) { close(master); return -1; }
    return master;
}
static void wifi_log_events_end(int *master, pid_t *child) {
    if (*master >= 0) { close(*master); kill(*child, SIGKILL); waitpid(*child, NULL, 0); }
    *master = -1;
}
static int wifi_log_run(void) {
    struct wifi_monitor m; struct sigaction sa; cJSON *saved; int lock, master = -1, unsaved = 0; pid_t child = -1;
    char line[512]; size_t used = 0; double now, poll = 0, spawn = 0, budget = WIFI_LOG_BURST, counted;
    mkdir(LOCAL_ROOT, 0700); mkdir(LOCAL_OPS, 0700);
    lock = open(LOCAL_OPS "/wifi-log.lock", O_CREAT | O_RDWR, 0600);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) != 0) return 1;
    fcntl(lock, F_SETFD, FD_CLOEXEC);
    memset(&sa, 0, sizeof(sa)); sigemptyset(&sa.sa_mask); sa.sa_handler = wifi_log_signal;
    sigaction(SIGTERM, &sa, NULL); sigaction(SIGINT, &sa, NULL);
    memset(&m, 0, sizeof(m)); m.state = WIFI_UNKNOWN;
    saved = wifi_log_read(WIFI_LOG_SAVED); m.log = wifi_log_read(WIFI_LOG_LIVE);
    if (m.log) {  /* only this program restarted, not the hub: carry on where it was */
        const char *last = lj_str(wifi_log_last(m.log), "event");
        m.state = !strcmp(last, "up") ? WIFI_UP : !strcmp(last, "down") ? WIFI_DOWN : WIFI_UNKNOWN;
        unsaved = !saved || !cJSON_Compare(saved, m.log, 1); cJSON_Delete(saved);
    } else {
        m.log = saved;
        if (!m.log) {
            m.log = cJSON_CreateObject(); cJSON_AddNumberToObject(m.log, "reconnects", 0);
            cJSON_AddNumberToObject(m.log, "since", wifi_log_time()); cJSON_AddArrayToObject(m.log, "events");
        }
        wifi_log_add(&m, "start");
    }
    counted = wifi_log_uptime();
    while (!wifi_log_stop) {
        struct timeval wait; fd_set ready; double left; char block[256]; ssize_t n, i;
        now = wifi_log_uptime();
        if (master < 0 && now >= spawn) { master = wifi_log_events(&child); used = 0; spawn = now + WIFI_LOG_RESPAWN; }
        if (now >= poll) {
            wifi_log_poll(&m); wifi_log_date(&m);
            now = wifi_log_uptime(); poll = now + (m.disagree ? WIFI_LOG_RECHECK : WIFI_LOG_POLL);
        }
        if (m.reattach) { m.reattach = 0; wifi_log_events_end(&master, &child); spawn = now + WIFI_LOG_RECHECK; }
        if (m.changed) { lj_write(WIFI_LOG_LIVE, m.log); m.changed = 0; unsaved = 1; }
        budget += (now - counted) / WIFI_LOG_REFILL; counted = now; if (budget > WIFI_LOG_BURST) budget = WIFI_LOG_BURST;
        if (unsaved && budget >= 1) {
            budget -= 1;  /* a failed write counts too, so a full disk is not tried over and over */
            if (local_space(WIFI_LOG_BYTES) && lj_write(WIFI_LOG_SAVED, m.log) == 0) unsaved = 0;
        }
        left = poll - now; if (left < 0) left = 0;
        wait.tv_sec = (long)left; wait.tv_usec = (long)((left - (long)left) * 1000000);
        FD_ZERO(&ready); if (master >= 0) FD_SET(master, &ready);
        if (select(master + 1, &ready, NULL, NULL, &wait) <= 0 || master < 0) continue;
        n = read(master, block, sizeof(block));
        if (n <= 0) { if (n == 0 || errno != EINTR) wifi_log_events_end(&master, &child); continue; }
        for (i = 0; i < n; i++) {
            if (block[i] == '\n' || block[i] == '\r') { line[used] = 0; wifi_log_line(&m, line); used = 0; }
            else if (block[i] && used + 1 < sizeof(line)) line[used++] = block[i];
        }
    }
    /* A normal reboot ends this program first: keep what is not in flash yet. */
    if ((unsaved || m.changed) && local_space(WIFI_LOG_BYTES)) lj_write(WIFI_LOG_SAVED, m.log);
    wifi_log_events_end(&master, &child); cJSON_Delete(m.log); return 0;
}
/* Signal, reconnect count and events for GET /api/v1/network/status. */
static void wifi_log_report(cJSON *out) {
    int quality, dbm; cJSON *log = wifi_log_read(WIFI_LOG_LIVE);
    if (!log) log = wifi_log_read(WIFI_LOG_SAVED);
    if (wifi_signal(&quality, &dbm)) { cJSON_AddNumberToObject(out, "signalDbm", dbm); cJSON_AddNumberToObject(out, "quality", quality); }
    if (log) {
        cJSON_AddNumberToObject(out, "reconnects", lj_int(log, "reconnects", 0));
        cJSON_AddItemToObject(out, "reconnectsSince", cJSON_DetachItemFromObjectCaseSensitive(log, "since"));
        cJSON_AddItemToObject(out, "events", cJSON_DetachItemFromObjectCaseSensitive(log, "events"));
    } else cJSON_AddArrayToObject(out, "events");
    cJSON_Delete(log);
}
