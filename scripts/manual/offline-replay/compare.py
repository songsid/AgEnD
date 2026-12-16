"""Compare saved panes only. No process, socket, tmux or baseline writes."""
import difflib
import json
import re
import sys
from pathlib import Path

UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"


def normalize(pane, ids):
    def alias(match):
        value = match[0]
        return ids.setdefault(value, "<id%d>" % (len(ids) + 1))

    rows = []
    for row in pane.split("\n"):
        row = re.sub(r"^(  Muse Code )\d+\.\d+\.\d+$", r"\1<version>", row)
        row = re.sub(r"^(  >_ OpenAI Codex \(v)\d+\.\d+\.\d+\)$", r"\1<version>)", row)
        row = re.sub(r"^[◈◇◆] (Thinking|Calling tools|Double checking) \(\d+s · esc to interrupt\)$",
                     r"◇ \1 (<time> · esc to interrupt)", row)
        if re.match(r"^  (?:resumed session |" + UUID + r" · Context )|^To continue this session, run muse resume ", row):
            row = re.sub(UUID, alias, row)
        rows.append(row)
    return "\n".join(rows)


def sequence(case):
    ids = {}
    result = []
    for frame in case["frames"]:
        state = (frame["step"], normalize(frame["pane"], ids),
                 json.dumps(frame["decision"], sort_keys=True, ensure_ascii=False))
        if not result or state != result[-1]:
            result.append(state)
    return result


def review(old, new):
    issues = []
    changes = []
    for name, case in (("previous", old), ("candidate", new)):
        if not case or not case.get("frames"):
            issues.append(name + " missing")
        elif case.get("incomplete"):
            issues.append(name + ": " + case["incomplete"])
        elif any("decision" not in f for f in case["frames"]):
            issues.append(name + " unclassified")
    if old and new and old.get("profile") != new.get("profile"):
        issues.append("incompatible profile")
    if old and new and old.get("profile") == new.get("profile") and all(
            "decision" in f for c in (old, new) for f in c.get("frames", [])):
        a, b = sequence(old), sequence(new)
        for op, i, j, k, l in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
            if op != "equal":
                changes.append(dict(kind=op, previous=a[i:j], candidate=b[k:l]))
    return dict(status="incomplete" if issues else "changed" if changes else "matched",
                issues=issues, changes=changes, lastAction=(new or {}).get("lastAction"))


def compare(a, b):
    if not a or not b:
        raise ValueError("empty run")
    return {key: review(a.get(key), b.get(key)) for key in sorted(a.keys() | b.keys())}


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("compare.py PREVIOUS.json CANDIDATE.json")
    report = compare(*(json.loads(Path(p).read_text()) for p in sys.argv[1:]))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(2 if any(c["issues"] for c in report.values()) else
             1 if any(c["changes"] for c in report.values()) else 0)
