#!/usr/bin/env python3
"""M-5025: offline Kiro CLI 3.x V3 session frames — login wall, workspace trust, idle, busy, after a turn, /session-id,
/quit, resume by id (and an unknown id) — at 120 and 80 columns, for AgEnD's detectors to read.

Isolation (checked here): run inside `unshare -cn` (a loopback-only network namespace, the ordinary uid), every home a
fresh scratch folder under AUDIT_DIR (outside /tmp), TMPDIR there too, a private tmux socket, KIRO_NO_AUTO_UPDATE=1.
No account: the only token is a never-valid dummy written into the scratch data.sqlite3 (expires 2099). Kiro can't
reach a model, so the turn ends on its offline error. Keys pressed: Enter on "Trust, continue" for the scratch work
folder; Down then Enter on 3.13.0's trust-all-tools warning (onto "Yes, I accept", as AgEnD answers it); "hello" + Enter; "/session-id" + Enter; "/quit" + Enter. Kiro is never killed by a timeout: sessions end with
/quit, and the private server is killed only after every session has exited.

  AUDIT_DIR=<dir outside /tmp> KIRO_BINARY=<kiro-cli> python3 capture.py
"""
import os, sys, subprocess, json, sqlite3, shutil, time, shlex, re
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from session_id import session_id_from   # Prism on #5716: the displayed id, `sess_` kept
assert os.geteuid() != 0, "run as the ordinary user (unshare -cn)"
assert all(r.split()[0] == "lo" for r in Path("/proc/net/route").read_text().splitlines()[1:] if r.split()), "needs a network-none namespace (unshare -cn)"
A = Path(os.environ["AUDIT_DIR"]); assert not str(A).startswith("/tmp"), "AUDIT_DIR must be outside /tmp"
BIN = os.environ["KIRO_BINARY"]
RUN = A / time.strftime("run-%H%M%S"); RUN.mkdir(parents=True)
WORK = RUN / "work"; WORK.mkdir(); TMP = RUN / "tmp"; TMP.mkdir()
SOCK = f"m5025-kiro-{os.getpid()}"
os.environ["TMUX_TMPDIR"] = str(TMP); os.environ.pop("TMUX", None)   # the private server's socket lives in the scratch folder, never /tmp/tmux-<uid>
log = open(RUN / "steps.log", "w")
def note(s): print(s); log.write(s + "\n"); log.flush()
def t(*a, **k): return subprocess.run(["tmux", "-L", SOCK, *a], check=False, capture_output=True, text=True, **k)
def env(home):
    e = {"HOME": str(home), "XDG_DATA_HOME": f"{home}/.local/share", "XDG_CONFIG_HOME": f"{home}/.config", "XDG_STATE_HOME": f"{home}/.local/state",
         "XDG_CACHE_HOME": f"{home}/.cache", "TMPDIR": str(TMP), "PATH": "/usr/bin:/bin", "TERM": "xterm-256color", "KIRO_NO_AUTO_UPDATE": "1"}
    return ["env", "-i", *[f"{k}={v}" for k, v in e.items()]]
def launch(name, home, flags, width):
    home.mkdir(parents=True, exist_ok=True)
    cmd = shlex.join([*env(home), BIN, "chat", *flags]) + "; echo KIRO-EXITED rc=$?; sleep 600"
    t("new-session", "-d", "-s", name, "-x", str(width), "-y", "40", "-c", str(WORK), cmd)
def pane(name): return t("capture-pane", "-p", "-t", name).stdout
def save(name, label, p=None):
    p = pane(name) if p is None else p
    (RUN / f"{label}.pane.txt").write_text(p); return p
def wait(name, rx, secs=20, step=0.1):
    end = time.monotonic() + secs
    while time.monotonic() < end:
        p = pane(name)
        if re.search(rx, p, re.M): return p
        time.sleep(step)
    return None
def grab(name, label, rx, secs=20, step=0.1):
    p = wait(name, rx, secs, step)
    if p is None: save(name, label + ".TIMEOUT"); note(f"{label}: TIMEOUT waiting /{rx}/"); return None
    save(name, label, p); note(f"{label}: seen"); return p
def keys(name, *k): t("send-keys", "-t", name, *k)
def past_trust_all(name, label):
    """3.13.0 asks about trust-all-tools on every launch: answer it as AgEnD does (Down onto "Yes, I accept", Enter)."""
    if wait(name, r"running in trust all tools mode|ask a question|describe a task|KIRO-EXITED", 45) and re.search(r"running in trust all tools mode", pane(name)):
        save(name, label); keys(name, "Down"); time.sleep(0.6); keys(name, "Enter")
def typed(name, text): t("send-keys", "-t", name, "-l", text); time.sleep(0.4); keys(name, "Enter")
try:
    # The login wall: no token at all.
    for w in (120, 80):
        launch(f"login{w}", RUN / f"h-login{w}", ["--v3"], w)
        grab(f"login{w}", f"login-wall-{w}", r"not logged in|Login now", 25)
        keys(f"login{w}", "C-c")
    # A never-valid dummy token in a seed home (the schema comes from kiro's own first start above).
    seed = RUN / "h-login120"
    db = sqlite3.connect(seed / ".local/share/kiro-cli/data.sqlite3")
    db.execute("INSERT OR REPLACE INTO auth_kv VALUES (?,?)", ("kirocli:social:token", json.dumps({"access_token": "offline-dummy-never-valid",
        "refresh_token": "offline-dummy-never-valid", "expires_at": "2099-01-01T00:00:00Z", "provider": "google",
        "profile_arn": "arn:aws:codewhisperer:us-east-1:000000000000:profile/OFFLINEONLY", "region": "us-east-1"})))
    db.commit(); db.close()
    for w in (120, 80):
        home = RUN / f"h-v3-{w}"; shutil.copytree(seed, home); s = f"v3-{w}"
        launch(s, home, ["--v3", "--trust-all-tools"], w)
        if grab(s, f"trust-{w}", r"Trust this workspace\?", 60): keys(s, "Enter")
        # 3.13.0 (run 1): then "Warning: Kiro is running in trust all tools mode" — No, exit / Yes, I accept / Yes, and don't
        # ask again. Answered as AgEnD's trust-all handler does: Down onto "Yes, I accept", then Enter.
        if wait(s, r"running in trust all tools mode|ask a question|describe a task", 45) and re.search(r"running in trust all tools mode", pane(s)):
            save(s, f"trust-all-{w}"); keys(s, "Down"); time.sleep(0.6); save(s, f"trust-all-{w}-down"); keys(s, "Enter")
        if not grab(s, f"idle-{w}", r"ask a question|describe a task", 45): continue
        typed(s, "hello")
        grab(s, f"busy-{w}", r"esc to cancel|is working", 10, 0.02)
        grab(s, f"after-turn-{w}", r"(could not|couldn't|error|Error).*(\n.*){0,40}\n.*(ask a question|describe a task)", 60)
        typed(s, "/session-id")
        p = grab(s, f"session-id-{w}", r"^• Session ID: ", 15)
        sid = session_id_from(p) if p else None
        note(f"session id {w}: {sid}")
        typed(s, "/quit")
        grab(s, f"exit-{w}", r"KIRO-EXITED", 20)
        if sid:
            r = f"resume-{w}"; launch(r, home, ["--v3", "--trust-all-tools", "--resume-id", sid], w)
            past_trust_all(r, f"resume-{w}-trust-all")
            grab(r, f"resume-{w}", r"ask a question|describe a task|Trust this workspace\?", 45)
            time.sleep(2); save(r, f"resume-{w}-settled")
            typed(r, "/quit"); wait(r, r"KIRO-EXITED", 20)
        m = f"resume-missing-{w}"; launch(m, home, ["--v3", "--trust-all-tools", "--resume-id", "00000000-0000-4000-8000-0000000000e9"], w)
        past_trust_all(m, f"resume-missing-{w}-trust-all"); time.sleep(8); save(m, f"resume-missing-{w}")
        if not re.search(r"KIRO-EXITED", pane(m)): typed(m, "/quit"); wait(m, r"KIRO-EXITED", 20)
finally:
    for s in t("list-sessions", "-F", "#{session_name}").stdout.split():
        if "KIRO-EXITED" not in pane(s): keys(s, "C-c"); time.sleep(1)
    t("kill-server")
    (RUN / "receipt.json").write_text(json.dumps({"binary": BIN, "network": "none (unshare -cn)", "account": False,
        "socket": SOCK, "files": sorted(p.name for p in RUN.glob("*.pane.txt"))}, indent=1))
    note(f"captures: {RUN}")
