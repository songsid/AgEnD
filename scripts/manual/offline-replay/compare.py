"""Compare saved panes only. No process, socket, tmux or baseline writes."""
import difflib
from itertools import groupby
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
        row = re.sub(r"^[◈◇◆] (Thinking|Calling tools|Double checking|Reviewing approval request|Ran echo hi — running) \(\d+s · esc to interrupt\)$",
                     r"◇ \1 (<time> · esc to interrupt)", row)
        row = re.sub(r"^(  warning: the previous run of this session ended abnormally around )"
                     r"\d{4}-\d\d-\d\d \d\d:\d\d UTC(?= \(no clean shutdown)", r"\1<UTC>", row)
        row = re.sub(r"^(└ Meta Model API rate limited \(HTTP 429\) · retrying in )\d+s"
                     r"( · attempt \d+/\d+)$", r"\1<time>\2", row)
        row = re.sub(r"^  Worked for <?\d+s • \d\d:\d\d$", "  Worked for <time> • <clock>", row)
        row = re.sub(r"^[•◦] Working \(\d+s • esc to interrupt\)$",
                     "• Working (<time> • esc to interrupt)", row)
        row = re.sub(r"^[•◦] Running echo probe$", "• Running echo probe", row)
        row = re.sub(r"^[•◦] (Server is busy, reconnecting \d+/\d+) \(\d+s • esc to interrupt\)$",
                     r"• \1 (<time> • esc to interrupt)", row)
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


def reviewed_steps(primary, control, candidate):
    # Allow only a whole step from a manually reviewed same-build repeat.
    # Never take a union of individual panels or mix transitions within a step.
    def steps(states):
        return [(step, list(group)) for step, group in groupby(states, key=lambda s: s[0])]

    a, b, c = map(steps, (primary, control, candidate))
    if not [x for x, _ in a] == [x for x, _ in b] == [x for x, _ in c]:
        return primary, []
    selected, variants = [], []
    for (name, original), (_, other), (_, observed) in zip(a, b, c):
        if original != other and observed == other:
            variants.append(name)
            selected.extend(other)
        else:
            selected.extend(original)
    return selected, variants


def review(old, new, control=None):
    variants = []
    issues = []
    changes = []
    for name, case in (("previous", old), ("candidate", new)):
        if not case or not case.get("frames"):
            issues.append(name + " missing")
        elif case.get("incomplete"):
            issues.append(name + ": " + case["incomplete"])
        elif any(f.get("gap") for f in case["frames"]):
            issues.append(name + " capture gap")
        elif any("decision" not in f for f in case["frames"]):
            issues.append(name + " unclassified")
    if old and new and old.get("profile") != new.get("profile"):
        issues.append("incompatible profile")
    if old and new and old.get("profile") == new.get("profile") and all(
            "decision" in f for c in (old, new) for f in c.get("frames", [])):
        a, b = sequence(old), sequence(new)
        if control is not None:
            if (not old.get("sha256") or old["sha256"] != control.get("sha256") or
                    old.get("version") != control.get("version") or review(old, control)["issues"]):
                issues.append("invalid reviewed control")
            else:
                a, variants = reviewed_steps(a, sequence(control), b)
        for field in ("lastAction", "effort"):
            if old.get(field) != new.get(field):
                changes.append(dict(kind=field, previous=old.get(field), candidate=new.get(field)))
        for op, i, j, k, l in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
            if op != "equal":
                changes.append(dict(kind=op, previous=a[i:j], candidate=b[k:l]))
    return dict(status="incomplete" if issues else "changed" if changes else "matched",
                issues=issues, reviewedVariants=variants, changes=changes, lastAction=(new or {}).get("lastAction"))


def compare(a, b, control=None):
    if not a or not b:
        raise ValueError("empty run")
    return {key: review(a.get(key), b.get(key), (control or {}).get(key)) for key in sorted(a.keys() | b.keys())}


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        raise SystemExit("compare.py PREVIOUS.json CANDIDATE.json [REVIEWED_REPEAT.json]")
    report = compare(*(json.loads(Path(p).read_text()) for p in sys.argv[1:]))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(2 if any(c["issues"] for c in report.values()) else
             1 if any(c["changes"] for c in report.values()) else 0)
