"""Muse launch proof and behavior checks, reviewed against 1.4.28-R10562.1."""
import json
import re

from compare import UUID


def reviewed(width, journey, *, settled=False):
    mode = "Auto-review" if journey == "permission" else "Launch overrides"
    rule = "─" * width
    return {f"\n  Muse Code <version>\n\n{rule}\n❯\n{rule}\n  mock-model · high · /home/u/work · {mode}"}


def configure(audit, journey):
    mode = {"permission": "tool", "quota": "402", "retry": "429"}.get(journey, "text")
    (audit/"mockmode").write_text(mode)
    (audit/"mockargs").write_text(json.dumps(dict(command="echo hi",
        sandbox_permissions="require_escalated", justification="audit")))


def session(home):
    files = list((home/".local/share/muse/sessions").glob("*/*/*/*/session.jsonl"))
    if len(files) == 1 and re.fullmatch(UUID, files[0].parent.name):
        return files[0].parent.name
    return None


def reached(step, pane):
    return {
        "permission": "Would you like to run the following command?" in pane and "Yes, proceed" in pane,
        "quota": "Usage limit reached" in pane,
        "retry": "429" in pane and "retrying" in pane,
        "resume": "mock reply ok" in pane and "replay marker" in pane,
        "effort": "mock-model · low ·" in pane,
        "invalid-effort": "unsupported reasoning effort" in pane,
    }[step]
