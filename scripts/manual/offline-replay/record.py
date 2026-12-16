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


def observe(seconds):
    frames = []
    start = time.monotonic()
    while time.monotonic() - start < seconds:
        pane = snapshot()
        ms = round((time.monotonic() - start) * 1000)
        if frames and frames[-1]["pane"] == pane:
            frames[-1]["until"] = ms
        else:
            frames.append(dict(ms=ms, until=ms, pane=pane))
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
        elif sys.argv[1:] == ["calibrate-codex"]:
            calibrate("codex")
        else:
            raise SystemExit("unknown mode")
    finally:
        tm("kill-server", check=False)
