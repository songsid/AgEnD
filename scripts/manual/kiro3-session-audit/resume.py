#!/usr/bin/env python3
"""M-5025 narrow rerun (the leader, after Prism on #5716): resume by id with the FULL id kiro printed (`sess_` kept).

For each width, the id is read with session_id.py from run 2's own `/session-id` frame; kiro is relaunched with
`chat --v3 --trust-all-tools --resume-id <that id>` in a COPY of run 2's scratch home (run 2's evidence is left as it
was), in run 2's work folder (kiro files V3 sessions under a hash of the working directory). Keys: Down, then Enter on
the trust-all-tools warning (as AgEnD answers it); `/session-id` + Enter; `/quit` + Enter. Same isolation as capture.py:
`unshare -cn`, ordinary uid, scratch TMPDIR / TMUX_TMPDIR, no account (run 2's never-valid dummy token).

  AUDIT_DIR=<dir outside /tmp> KIRO_BINARY=<kiro-cli> RUN2=<run 2's folder> python3 resume.py
"""
import os, sys, subprocess, shutil, time, shlex, re, json
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from session_id import session_id_from
assert os.geteuid() != 0, "run as the ordinary user (unshare -cn)"
assert all(r.split()[0] == "lo" for r in Path("/proc/net/route").read_text().splitlines()[1:] if r.split()), "needs a network-none namespace (unshare -cn)"
A = Path(os.environ["AUDIT_DIR"]); assert not str(A).startswith("/tmp"), "AUDIT_DIR must be outside /tmp"
BIN = os.environ["KIRO_BINARY"]; RUN2 = Path(os.environ["RUN2"])
RUN = A / time.strftime("resume-%H%M%S"); RUN.mkdir(parents=True); TMP = RUN / "tmp"; TMP.mkdir()
SOCK = f"m5025-resume-{os.getpid()}"
os.environ["TMUX_TMPDIR"] = str(TMP); os.environ.pop("TMUX", None)
log = open(RUN / "steps.log", "w")
def note(s): print(s); log.write(s + "\n"); log.flush()
def t(*a): return subprocess.run(["tmux", "-L", SOCK, *a], check=False, capture_output=True, text=True)
def pane(n): return t("capture-pane", "-p", "-t", n).stdout
def wait(n, rx, secs):
    end = time.monotonic() + secs
    while time.monotonic() < end:
        p = pane(n)
        if re.search(rx, p, re.M): return p
        time.sleep(0.1)
    return None
def save(n, label): (RUN / f"{label}.pane.txt").write_text(pane(n))
def typed(n, text): t("send-keys", "-t", n, "-l", text); time.sleep(0.4); t("send-keys", "-t", n, "Enter")
results = {}
try:
    for w in (120, 80):
        sid = session_id_from((RUN2 / f"session-id-{w}.pane.txt").read_text())
        assert sid and sid.startswith("sess_"), f"no full id in run 2's {w} frame"
        home = RUN / f"h-{w}"; shutil.copytree(RUN2 / f"h-v3-{w}", home, symlinks=True)
        e = {"HOME": str(home), "XDG_DATA_HOME": f"{home}/.local/share", "XDG_CONFIG_HOME": f"{home}/.config", "XDG_STATE_HOME": f"{home}/.local/state",
             "XDG_CACHE_HOME": f"{home}/.cache", "TMPDIR": str(TMP), "PATH": "/usr/bin:/bin", "TERM": "xterm-256color", "KIRO_NO_AUTO_UPDATE": "1"}
        argv = ["env", "-i", *[f"{k}={v}" for k, v in e.items()], BIN, "chat", "--v3", "--trust-all-tools", "--resume-id", sid]
        n = f"r{w}"; note(f"{w}: --resume-id {sid}")
        t("new-session", "-d", "-s", n, "-x", str(w), "-y", "40", "-c", str(RUN2 / "work"), shlex.join(argv) + "; echo KIRO-EXITED rc=$?; sleep 600")
        if wait(n, r"running in trust all tools mode|ask a question|describe a task|KIRO-EXITED", 60) and re.search(r"running in trust all tools mode", pane(n)):
            t("send-keys", "-t", n, "Down"); time.sleep(0.6); t("send-keys", "-t", n, "Enter")
        ok = wait(n, r"ask a question|describe a task", 60) is not None
        time.sleep(2); save(n, f"resume-full-{w}")
        restored = "› hello" in pane(n)
        typed(n, "/session-id"); p = wait(n, r"^• Session ID: ", 15)
        if p: save(n, f"resume-full-{w}-session-id")
        same = (session_id_from(p) if p else None) == sid
        results[w] = {"id": sid, "composer": ok, "conversation_back": restored, "same_id_after": same}
        note(f"{w}: composer={ok} conversation_back={restored} same_id_after={same}")
        typed(n, "/quit"); wait(n, r"KIRO-EXITED", 20)
finally:
    for s in t("list-sessions", "-F", "#{session_name}").stdout.split():
        if "KIRO-EXITED" not in pane(s): t("send-keys", "-t", s, "C-c"); time.sleep(1)
    t("kill-server")
    (RUN / "receipt.json").write_text(json.dumps({"binary": BIN, "network": "none (unshare -cn)", "account": False, "results": results}, indent=1))
    note(f"captures: {RUN}")
