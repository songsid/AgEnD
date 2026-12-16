"""Container-only offline pilot. The classifier runs separately, after teardown."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess
import sys
import time

import codex
import muse
from admission import submit

ROOT = Path("/home/u")
OUT = ROOT / "out"
WORK = ROOT / "work"
PINS = {
    "muse": {
        "1.4.28-R10562.1": "987080744b3928c3dd9b6ad1165632991b089c044609af7daec1efcd303d4202",
        "1.5.0-R11039.1": "7dba01d1065a465f30db9a2042cc257cfd754975f34313e26f4ae8ab5240428d",
    },
    "codex": {
        "0.177.4": "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f",
        "0.178.0": "fd1a66f8a2b9da897fab5da8918ed8fa34c821e16ab15c1ecf3dc82dce89d3f4",
    },
}


def tm(*args, check=True):
    return subprocess.run(["tmux", "-S", "/tmp/replay.sock", "-f", "/dev/null", *args],
                          text=True, capture_output=True, check=check, timeout=4).stdout


@contextmanager
def provider(cli):
    audit = ROOT / "audit"
    audit.mkdir(exist_ok=True)
    if cli == "muse":
        port = 18800
        (audit/"mockcatalog").write_text('{"data":[{"id":"mock-model"}]}')
        (audit/"mockmode").write_text("text")
        cmd = [sys.executable, "-B", "/mock.py"]
    else:
        port = 18762
        cmd = ["/usr/local/bin/node", "/mock.mjs"]
    proc = subprocess.Popen(cmd, env={"PORT": str(port), "HOME": str(ROOT),
                                     "MOCK_MODE_FILE": str(audit/"mockmode"),
                                     "BODY_LOG": str(audit/"requests"),
                                     "MOCK_TEXT": "mock reply ok",
                                     "MOCK_LOG": str(audit/"mock.log")})
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("mock exited before startup")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=.2):
                    break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("mock did not listen")
        yield
    finally:
        proc.terminate()
        proc.wait(timeout=4)


def launch(cli, version, home, width, permission=False, effort="high", resume=None):
    home.mkdir(exist_ok=True)
    env = dict(HOME=home, XDG_CONFIG_HOME=home/".config", TERM="xterm-256color",
               LANG="C.UTF-8", PATH="/usr/local/bin:/usr/bin:/bin", AGEND_HOME=home/".agend")
    binary = Path("/versions") / (cli + "-" + version)
    if cli == "muse":
        env.update(META_API_KEY="offline-dummy", MUSE_UPDATE_INTERVAL_SECONDS="31536000")
        args = ["--provider", "meta", "--base-url", "http://127.0.0.1:18800",
                "--model", "mock-model", "--trust-workspace"]
        if not permission:
            args.append("--disable-approval")
    else:
        env.update(CODEX_HOME=home/".codex")
        config = env["CODEX_HOME"]
        config.mkdir(exist_ok=True)
        (config/"config.toml").write_text(f'''model = "gpt-5.4"
model_provider = "mock"
model_reasoning_effort = "{effort}"
check_for_update_on_startup = false
approval_policy = "on-request"
sandbox_mode = "read-only"
[model_providers.mock]
name = "mock"
base_url = "http://127.0.0.1:18762/v1"
wire_api = "responses"
requires_openai_auth = false
[projects."/home/u/work"]
trust_level = "trusted"
[tui]
status_line = ["context-remaining"]
''')
        # Keep the app server in this terminal process tree, as in codex-receipt-3578.
        args = ["--no-daemon", "--no-alt-screen"]
    if resume:
        args.extend(["resume", resume])
    cmd = shlex.join(["env", "-i", *(f"{k}={v}" for k, v in env.items()), str(binary), *args])
    tm("new-session", "-d", "-s", "audit", "-x", str(width), "-y", "36" if width == 120 else "24",
       "-c", str(WORK), "tmux -S /tmp/replay.sock wait-for begin; exec " + cmd)
    tm("set-option", "-t", "audit", "remain-on-exit", "on")
    tm("wait-for", "-S", "begin")


def snapshot():
    return tm("capture-pane", "-p", "-t", "audit").rstrip("\n")


def observe(seconds, step="launch"):
    frames = []
    start = time.monotonic()
    while time.monotonic() - start < seconds:
        pane = snapshot()
        ms = round((time.monotonic() - start) * 1000)
        if frames and ms - frames[-1]["until"] > 500:
            frames[-1]["gap"] = True
        if frames and frames[-1]["pane"] == pane:
            frames[-1]["until"] = ms
        else:
            frames.append(dict(step=step, ms=ms, until=ms, pane=pane))
        if len(frames) >= 100:
            break
        time.sleep(.075)
    return frames


def calibrate(only=None):
    for cli, pins in PINS.items():
        if only and cli != only:
            continue
        with provider(cli):
            version = next(iter(pins))
            for width in (120, 80):
                for permission in ([False, True] if cli == "muse" else [False]):
                    name = f"{cli}-{width}-{'ask' if permission else 'normal'}"
                    print("starting", name)
                    launch(cli, version, ROOT/name, width, permission)
                    frames = observe(6)
                    (OUT/(name+".json")).write_text(json.dumps(frames, ensure_ascii=False))
                    print(name, len(frames))
                    if tm("display-message", "-p", "-t", "audit", "#{pane_dead}").strip() == "1":
                        raise RuntimeError("early exit in " + name)
                    if not frames[-1]["pane"].strip():
                        raise RuntimeError("blank " + name)
                    tm("kill-server", check=False)


def emit(text):
    tm("set-buffer", "--", text)
    tm("paste-buffer", "-p", "-d", "-t", "audit")


def confirm_draft(cli, text, frames):
    # Sending CR in the same burst as text inserts a newline in Muse. Wait for
    # the exact draft, and refuse even a transient extra option before Enter.
    empty = frames[-1]["pane"]
    marker = "\n❯\n" if cli == "muse" else "\n› Ask Codex to do anything\n"
    prompt = "❯" if cli == "muse" else "›"
    if empty.count(marker) != 1:
        return False
    expected = empty.replace(marker, f"\n{prompt} {text}\n")
    if cli == "codex":
        # The left shortcut hint is cleared when the composer contains text.
        hint = "  ← for agents · ? for shortcuts"
        expected = expected.replace("\n" + hint, "\n" + " " * len(hint))
    typed = observe(.55, "draft")
    frames.extend(typed)
    if not typed or any(f.get("gap") or f["pane"] not in (empty, expected) for f in typed):
        return False
    if typed[-1]["pane"] != expected or snapshot() != expected:
        return False
    tm("send-keys", "-t", "audit", "Enter")
    return True


def dead():
    return tm("display-message", "-p", "-t", "audit", "#{pane_dead}").strip() != "0"


def journey(case, cli, version, home, width, step):
    adapter = muse if cli == "muse" else codex
    audit = ROOT/"audit"
    adapter.configure(audit, step)
    effort = "low" if cli == "codex" and step == "effort" else "high"
    launch(cli, version, home, width, step == "permission", effort)
    frames = case["frames"]
    frames.extend(observe(2))
    if any(f.get("gap") for f in frames):
        return "capture gap"
    if dead() or not frames or not frames[-1]["pane"].strip():
        return "no active terminal"
    if step == "start":
        return None
    submitted = []
    if not submit(step, frames, adapter.reviewed(width, step), snapshot, submitted.append, cli=cli,
                  settled=adapter.reviewed(width, step, settled=True)):
        return "unreviewed or unstable startup, no input sent"
    text, = submitted
    if snapshot() != frames[-1]["pane"]:
        return "composer changed before paste"
    emit(text)
    case["lastAction"] = "paste"
    if not confirm_draft(cli, text, frames):
        return "draft changed or unfamiliar, Enter withheld"
    case["lastAction"] = step
    response = observe(4 if step == "permission" else 3, step)
    frames.extend(response)
    if dead() or not any(adapter.reached(step, f["pane"]) for f in response):
        return "expected response not observed"
    if cli == "codex" and step in ("high", "effort"):
        if not codex.effort_seen(audit, effort):
            return "effort not confirmed by mock"
        case["effort"] = effort
    if step == "resume":
        sid = adapter.session(home)
        if not sid:
            return "no unique saved session"
        tm("kill-server")
        time.sleep(.25)
        launch(cli, version, home, width, resume=sid)
        resumed = observe(3, "restored")
        frames.extend(resumed)
        if dead() or not adapter.reached(step, resumed[-1]["pane"]) or adapter.session(home) != sid:
            return "saved marker or session identity missing after resume"
        case["sameSession"] = True
    return None


def replay(cli, *, control=False):
    previous, candidate = PINS[cli]
    remaining = 10 * 1024 * 1024
    missing = 0
    runs = [("previous", previous), ("repeat", previous)]
    if not control:
        runs.append(("candidate", candidate))
    for label, version in runs:
        cases = {}
        for step in ("start", "resume", "effort", "invalid-effort" if cli == "muse" else "high",
                     "permission", "quota", "retry"):
            for width in ((120, 80) if step in ("permission", "quota") else (120,)):
                name = f"{step}-{width}"
                case = dict(profile=[cli, width, 36 if width == 120 else 24, "C.UTF-8", "pilot-1"],
                            version=version, sha256=PINS[cli][version], frames=[])
                cases[name] = case
                try:
                    with provider(cli):
                        issue = journey(case, cli, version, ROOT/f"{label}-{name}", width, step)
                    if issue:
                        case["incomplete"] = issue
                finally:
                    tm("kill-server", check=False)
                if len(case["frames"]) >= 100:
                    case["incomplete"] = "frame cap"
                if any(f.get("gap") for f in case["frames"]):
                    case["incomplete"] = "capture gap"
                size = len(json.dumps(case, ensure_ascii=False).encode())
                if size > remaining:
                    case["frames"] = []
                    case["incomplete"] = "output cap"
                else:
                    remaining -= size
                missing += int("incomplete" in case)
                print(label, name, len(case["frames"]), case.get("incomplete", "observed"))
                (OUT/(label+".json")).write_text(json.dumps(cases, ensure_ascii=False))


    print("coverage", 9 * len(runs) - missing, "observed,", missing, "incomplete")


def guard():
    if (not Path("/.dockerenv").exists() or os.getuid() == 0 or
            os.environ.get("HOME") != str(ROOT) or Path.cwd() != ROOT or
            set(os.listdir("/sys/class/net")) != {"lo"} or any(OUT.iterdir())):
        raise SystemExit("need a fresh, offline nonroot audit container")
    WORK.mkdir()
    for cli, pins in PINS.items():
        for version, expected in pins.items():
            digest = hashlib.sha256()
            with (Path("/versions") / (cli + "-" + version)).open("rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    digest.update(chunk)
            if digest.hexdigest() != expected:
                raise SystemExit("wrong binary")


if __name__ == "__main__":
    guard()
    try:
        if sys.argv[1:] == ["calibrate"]:
            calibrate()
        elif sys.argv[1:] in (["control-muse"], ["control-codex"]):
            replay(sys.argv[1].split("-")[1], control=True)
        elif len(sys.argv) == 2 and sys.argv[1] in PINS:
            replay(sys.argv[1])
        elif sys.argv[1:] == ["calibrate-codex"]:
            calibrate("codex")
        else:
            raise SystemExit("unknown mode")
    finally:
        tm("kill-server", check=False)
