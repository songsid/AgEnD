#!/usr/bin/env python3
"""M-5665: real kiro V3 questions with more than 20 options, answered through AgEnD's own chat view and answer code.

kiro runs offline on its built-in mock agent (KIRO_MOCK_ACP); its test IPC socket injects each `question_request`, as in
tests/fixtures/kiro-remote-card-2675. Isolation, checked here: `unshare -cn` (loopback only, the ordinary uid), a fresh
scratch HOME, TMPDIR and private tmux server per run under AUDIT_DIR (outside /tmp), no account (a never-valid dummy
token). A kiro that unpacks tui.js into the scratch home gets one edit there: the mock agent has no sandbox to confirm,
so that check reads "ok". 3.3.0 and 3.14.0 unpack none and ran unedited.

  AUDIT_DIR=<dir outside /tmp> TREE=<checkout> unshare -cn python3 -I run.py <version>=<kiro-cli> [<version>=<kiro-cli>]

Per version, in one session: a 36-row pane (AgEnD's default) with 25 sub-options, then with 25 options (does the card
fit, and can it be read?); the same pane made 120 rows; then 45 options. drive.mts picks the button by its title.
"""
import json, os, re, shlex, sqlite3, subprocess, sys, threading, time
from pathlib import Path
assert os.geteuid() != 0, "run as the ordinary user (unshare -cn)"
assert not [r for r in Path("/proc/net/route").read_text().splitlines()[1:] if r.split() and r.split()[0] != "lo"], "needs unshare -cn"
A = Path(os.environ["AUDIT_DIR"]); TREE = Path(os.environ["TREE"]); HERE = Path(__file__).resolve().parent
assert not str(A).startswith("/tmp")
RUN = A / time.strftime("run-%H%M%S"); RUN.mkdir(parents=True)
Path("/proc/self/coredump_filter").write_text("0")
END = time.monotonic() + 300
results = []; lock = threading.Lock()

def options(prefix, count): return [{"title": f"{prefix} {n:02d}"} for n in range(1, count + 1)]

class Kiro:
    def __init__(self, version, binary):
        self.v, self.bin, self.dir = version, binary, RUN / version
        self.home, self.work, self.tmp = self.dir / "home", self.dir / "work", self.dir / "tmp"
        for d in (self.home, self.work, self.tmp): d.mkdir(parents=True)
        self.env = {**os.environ, "TMUX_TMPDIR": str(self.tmp), "TMPDIR": str(self.tmp)}; self.env.pop("TMUX", None)
        self.sock, self.ipc, self.sent, self.step = str(self.dir / "ipc.sock"), None, 0, 0
        assert len(self.sock) < 105
    def note(self, text):
        with lock:
            print(f"[{self.v}] {text}", flush=True)
            with open(RUN / "steps.log", "a") as f: f.write(f"[{self.v}] {text}\n")
    def t(self, *a): return subprocess.run(["tmux", "-L", "m5665", *a], env=self.env, capture_output=True, text=True, timeout=10)
    def pane(self, name="k"): return self.t("capture-pane", "-p", "-t", name).stdout
    def save(self, label, name="k"):
        self.step += 1; (self.dir / f"{self.step:02d}-{label}.pane.txt").write_text(self.pane(name))
    def wait(self, rx, secs, name="k"):
        end = min(time.monotonic() + secs, END)
        while time.monotonic() < end:
            if re.search(rx, self.pane(name), re.M): return True
            time.sleep(0.15)
        return False
    def keys(self, *k, name="k"): self.t("send-keys", "-t", name, *k)
    def launch(self, name, extra, flags):
        e = {"HOME": self.home, "XDG_DATA_HOME": self.home / ".local/share", "XDG_CONFIG_HOME": self.home / ".config", "XDG_STATE_HOME": self.home / ".local/state",
             "XDG_CACHE_HOME": self.home / ".cache", "TMPDIR": self.tmp, "PATH": "/usr/bin:/bin", "TERM": "xterm-256color", "LANG": "C.UTF-8", "KIRO_NO_AUTO_UPDATE": "1", **extra}
        cmd = shlex.join(["env", "-i", *[f"{k}={v}" for k, v in e.items()], self.bin, "chat", *flags]) + "; echo KIRO-EXITED rc=$?; sleep 600"
        self.t("new-session", "-d", "-s", name, "-x", "120", "-y", "36", "-c", str(self.work), cmd)
    def prepare(self):
        self.launch("seed", {}, ["--v3"])
        if not self.wait(r"not logged in|Login now|KIRO-EXITED", 40, "seed"): self.save("seed-timeout", "seed")
        time.sleep(1); self.keys("C-c", name="seed"); self.wait(r"KIRO-EXITED", 8, "seed"); self.save("seed", "seed")
        db = sqlite3.connect(self.home / ".local/share/kiro-cli/data.sqlite3")
        db.execute("INSERT OR REPLACE INTO auth_kv VALUES (?,?)", ("kirocli:social:token", json.dumps({"access_token": "offline-dummy-never-valid",
            "refresh_token": "offline-dummy-never-valid", "expires_at": "2099-01-01T00:00:00Z", "provider": "google",
            "profile_arn": "arn:aws:codewhisperer:us-east-1:000000000000:profile/OFFLINEONLY", "region": "us-east-1"})))
        db.commit(); db.close()
        found = [p for p in self.home.rglob("*.js") if p.stat().st_size > 1_000_000 and "Type a different answer" in p.read_text(errors="replace")]
        self.note(f"interface files unpacked in the scratch home: {[str(p.relative_to(self.home)) for p in found]}")
        for p in found:
            s = p.read_text(encoding="utf8")
            s, n = re.subn(r"setSandboxExecution:\((\w)\)=>\{if\(\w\)return;", lambda m: m.group(0) + f'if(process.env.KIRO_MOCK_ACP==="true"){m.group(1)}={{phase:"ok"}};', s)
            self.note(f"sandbox check edited in {n} place(s)")
            if n == 1: p.write_text(s, encoding="utf8")
        settings = self.home / ".kiro/settings"; settings.mkdir(parents=True, exist_ok=True); (settings / "sandbox.json").write_text('{"enabled":false}')
    def start(self):
        self.ipc = subprocess.Popen(["node", str(HERE / "ipc.mjs"), self.sock, str(self.dir / "ipc.log")], stdin=subprocess.PIPE, text=True, env=self.env)
        time.sleep(0.5)
        self.launch("k", {"KIRO_MOCK_ACP": "true", "KIRO_TEST_MODE": "1", "KIRO_TEST_TUI_IPC_SOCKET_PATH": self.sock, "KIRO_TEST_MOCK_TURN_TIMEOUT_MS": "900000"}, ["--v3", "--trust-all-tools"])
        end, trusted = min(time.monotonic() + 75, END), False
        while time.monotonic() < end:
            p = self.pane()
            if "KIRO-EXITED" in p: break
            if "Trust this workspace?" in p and not trusted: self.save("trust"); self.keys("Enter"); trusted = True; time.sleep(1); continue
            if "running in trust all tools mode" in p:
                if re.search(r"❯ Yes, I accept", p): self.save("trust-all"); self.keys("Enter"); time.sleep(1)
                else: self.keys("Down"); time.sleep(0.6)
                continue
            if re.search(r"ask a question|describe a task", p): self.save("ready"); return True
            time.sleep(0.3)
        self.save("start-failed"); return False
    def cmd(self, data): self.ipc.stdin.write(json.dumps(data) + "\n"); self.ipc.stdin.flush()
    def ask(self, label, question, opts):
        self.sent += 1
        self.t("send-keys", "-t", "k", "-l", f"ask {self.sent}"); time.sleep(0.5); self.keys("Enter"); time.sleep(1.5)
        self.cmd({"kind": "MOCK_SESSION_UPDATE", "event": {"type": "question_request", "value": {"sessionId": "mock-session-id", "toolCallId": f"tool-q-{self.sent}", "question": question, "options": opts}}})
        shown = self.wait(r"to navigate.*to submit", 10); time.sleep(0.8); self.save(label)
        return shown
    def drive(self, label, *args):
        r = subprocess.run(["node", "--import", "tsx", str(HERE / "drive.mts"), "k", *args], cwd=TREE, env=self.env, capture_output=True, text=True, timeout=60)
        line = (r.stdout.strip().splitlines() or [""])[-1]
        try: out = json.loads(line)
        except ValueError: out = {"error": f"rc={r.returncode}", "stderr": r.stderr[-300:]}
        self.note(f"{label}: {json.dumps(out, ensure_ascii=False)}"); return out
    def finish(self, label, want, out):
        time.sleep(0.8); self.save(f"{label}-answered")
        kept = [r.strip() for r in self.t("capture-pane", "-p", "-S", "-400", "-t", "k").stdout.splitlines() if want in r and "." not in r.split(want)[0][-4:]]
        ok = out.get("outcome", {}).get("outcome") == "answered" and any(r == f"› {want}" or r.endswith(want) for r in kept)
        with lock: results.append({"version": self.v, "case": label, "want": want, "ok": ok, "kiro_shows": kept[-2:], "keys": out.get("keys"), "ms": out.get("ms")})
        self.note(f"{label}: want “{want}” → {'PASS' if ok else 'FAIL'}; kiro shows {kept[-2:]}")
        self.cmd({"kind": "COMPLETE_TURN", "stopReason": "end_turn"}); time.sleep(1.5)
    def rows(self, n): self.t("resize-window", "-t", "k", "-x", "120", "-y", str(n)); time.sleep(1.5)
    def close(self):
        try:
            if self.ipc: self.t("send-keys", "-t", "k", "-l", "/quit"); time.sleep(0.4); self.keys("Enter"); self.wait(r"KIRO-EXITED", 10)
            for s in ("k", "seed"):
                if "KIRO-EXITED" not in self.pane(s): self.keys("C-c", name=s); time.sleep(1)
        finally:
            self.t("kill-server")
            if self.ipc: self.ipc.stdin.close(); self.ipc.wait(5)
    def run(self):
        try:
            self.prepare()
            if not self.start(): self.note("kiro did not reach its composer: no case ran"); return
            subs = [{"title": "Everything"}, {"title": "Choose parts", "subOptions": options("part", 25)}]
            if self.ask("sub25-36rows", "Which parts?", subs):
                self.drive("open the sub-options", "Choose parts"); time.sleep(0.8); self.save("sub25-36rows-page")
                self.finish("sub25-36rows", "Choose parts [part 23]", self.drive("sub-option 23", "part 23"))
            if self.ask("opts25-36rows", "Which host, please?", options("host", 25)):
                self.drive("25 options in 36 rows: can AgEnD read it?", "--read")
                self.rows(120); self.save("opts25-made-120rows"); self.drive("the same, made 120 rows", "--read")
                self.finish("opts25-first-of-page-2", "host 21", self.drive("option 21", "host 21"))
            for n in (25,):
                if self.ask("opts25-120rows", "Which host, please?", options("host", 25)): self.finish("opts25-last", f"host {n}", self.drive(f"option {n}", f"host {n}"))
            for n in (37, 45):
                if self.ask(f"opts45-120rows-{n}", "Which file, please?", options("file", 45)): self.finish(f"opts45-{n}", f"file {n}", self.drive(f"option {n}", f"file {n}"))
        except Exception as e: self.note(f"stopped: {type(e).__name__}: {e}")
        finally:
            try: self.close()
            except Exception as e: self.note(f"closing: {type(e).__name__}: {e}")

runs = [threading.Thread(target=Kiro(*a.split("=", 1)).run) for a in sys.argv[1:]]
for r in runs: r.start()
for r in runs: r.join()
(RUN / "result.json").write_text(json.dumps(results, indent=1, ensure_ascii=False))
print(f"evidence: {RUN}\ncases: {len(results)}, passed: {sum(r['ok'] for r in results)}")
sys.exit(0 if results and all(r["ok"] for r in results) and len(results) == 5 * len(runs) else 1)
