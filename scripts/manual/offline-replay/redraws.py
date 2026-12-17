"""Offline advisory view. Never import this into recorder admission."""
import hashlib
import json
import sys
from itertools import groupby
from pathlib import Path

from compare import compare, sequence

# Only these reviewed inputs define alternate pairs. New captures cannot extend them.
REVIEWED = {
    "codex": ("1949b9f9ee9137bb96c581bef3d484566a920c6ce67b7c70e8d43bbe1ebee59d",
              "fe089f9323f96fbe632b0a7e1688d3a4990fc0fb12fe78642c49064e48c35b16"),
    "muse": ("d09b99918571945e61d683df8721d5d0023b66760cb235a2fbcc68e43aa9b7c8",
             "15fa12cba308565138010e7fb6ada85f28c1233ab5c08827ba2daf7a4ad2e85d"),
}


def steps(case):
    return [(name, tuple(group)) for name, group in groupby(sequence(case), key=lambda s: s[0])]


def pairs():
    allowed = set()
    for family, digests in REVIEWED.items():
        runs = []
        for label, digest in zip(("previous", "repeat"), digests):
            raw = (Path(__file__).parent / "fixtures" / family / (label + ".json")).read_bytes()
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError("reviewed fixture changed")
            runs.append(json.loads(raw))
        a, b = runs
        for name, case in a.items():
            for (step, left), (other, right) in zip(steps(case), steps(b[name]), strict=True):
                if step != other:
                    raise ValueError("reviewed step order changed")
                if left != right:
                    allowed.add((tuple(case["profile"]), step, frozenset((left, right))))
    return allowed


def single_paint(case, states):
    # A normalized state must map to one raw sample only, followed by a
    # different paint in this same step. Never discard an ambiguous match.
    frames = case["frames"]
    for state in states:
        indices = [i for i, f in enumerate(frames) if sequence({"frames": [f]}) == [state]]
        if len(indices) != 1 or indices[0] + 1 >= len(frames):
            return False
        i, = indices
        f, following = frames[i:i+2]
        if (f["step"] != following["step"] or f["pane"] == following["pane"]
                or not f["pane"].strip() or f.get("ms") is None or f.get("until") != f["ms"]
                or following.get("ms") is None or not 0 < following["ms"] - f["ms"] < 100
                or any(f["decision"].get(k) for k in ("startup", "runtime", "errors", "transients"))):
            return False
    return True


def note(change, old, new, allowed):
    if change["kind"] not in ("replace", "delete", "insert"):
        return None
    names = {s[0] for s in change["previous"] + change["candidate"]}
    if len(names) != 1:
        return None
    step, = names
    a, b = steps(old), steps(new)
    order = [name for name, _ in a]
    if order != [name for name, _ in b] or order.count(step) != 1:
        return None
    # Includes immediate context, all other paints in the step and every
    # detector decision. Never combine individual states into a new path.
    pair = frozenset((dict(a)[step], dict(b)[step]))
    if (tuple(old["profile"]), step, pair) not in allowed:
        return None
    if step == "restored":
        # The only reviewed restored pair differs by the two Codex tips.
        return "reviewed resume tip"
    if single_paint(old, change["previous"]) and single_paint(new, change["candidate"]):
        return "reviewed single paint"
    return None


def advisory(a, b):
    report = compare(a, b)
    allowed = pairs()
    for key, result in report.items():
        result["strictStatus"] = result["status"]
        result["notes"] = []
        if result["issues"]:
            continue
        alerts = []
        for change in result["changes"]:
            reason = note(change, a[key], b[key], allowed)
            if reason:
                result["notes"].append(dict(reason=reason, **change))
            else:
                alerts.append(change)
        result["changes"] = alerts
        result["status"] = "changed" if alerts else "matched"
    return report


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("redraws.py PREVIOUS.json OTHER.json")
    results = advisory(*(json.loads(Path(p).read_text()) for p in sys.argv[1:]))
    print(json.dumps(results, ensure_ascii=False, indent=2))
    sys.exit(2 if any(c["issues"] for c in results.values()) else
             1 if any(c["changes"] for c in results.values()) else 0)
