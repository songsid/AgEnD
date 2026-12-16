"""Calibrated Codex --no-daemon startup and local Responses expectations."""
import json
import re
from compare import UUID


def reviewed(width, journey, *, settled=False):
    header = "\n  >_ OpenAI Codex (v<version>)\n     /home/u/work\n\n"
    rule = "─" * width
    box = f"{rule}\n› Ask Codex to do anything\n{rule}\n"
    tip = ("  Tip: Maximize usage with GPT-6.1 Sol. Try it on complex work for near-Astra"
           + ("\n  " if width == 80 else " ") + "performance at a lower cost.\n\n")
    footer = "  Context 100% left\n  ← for agents · ? for shortcuts" + " " * (width - 57) + "⚠ 1 warning · f2 to view"
    final = header + tip + box + footer
    # These partial paints are known transitions, never permission to type.
    partial = header + box
    return {final} if settled else {
        partial + "  ? for shortcuts", partial + footer,
        partial + "  Context 100% left\n  ← for agents · ? for shortcuts", final,
    }


def configure(audit, journey):
    mode = {"permission": "approval", "quota": "insufficient", "retry": "e429"}.get(journey, "ok")
    (audit/"mockmode").write_text(mode)
    (audit/"requests").write_text("")


def session(home):
    files = list((home/".codex/sessions").glob("*/*/*/rollout-*.jsonl"))
    if len(files) == 1:
        match = re.search(f"({UUID})$", files[0].stem)
        if match:
            return match[1]
    return None


def effort_seen(audit, effort):
    # Synthetic request bodies never leave the container.
    for line in (audit/"requests").read_text().splitlines():
        try:
            req = json.loads(line)
        except ValueError:
            continue
        if isinstance(req, dict) and (req.get("reasoning") or {}).get("effort") == effort:
            return True
    return False


def reached(step, pane):
    return {
        "permission": "Would you like to run" in pane and "Yes, proceed" in pane,
        "quota": "quota" in pane.lower(),
        "retry": "429" in pane or "Reconnecting" in pane or "Too many requests" in pane,
        "resume": "mock reply ok" in pane and "replay marker" in pane,
        "effort": "mock reply ok" in pane,
        "high": "mock reply ok" in pane,
    }[step]
