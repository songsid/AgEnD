import json
from pathlib import Path
import unittest

from redraws import advisory


def load(cli, label):
    return json.loads((Path(__file__).parent / "fixtures" / cli / (label + ".json")).read_text())


class Redraws(unittest.TestCase):
    def test_reviewed_controls_keep_all_edits(self):
        for cli, count in (("muse", 3), ("codex", 9)):
            a, b = load(cli, "previous"), load(cli, "repeat")
            for left, right in ((a, b), (b, a)):
                report = advisory(left, right)
                self.assertEqual(sum(c["strictStatus"] == "changed" for c in report.values()), count)
                self.assertEqual(sum(bool(c["notes"]) for c in report.values()), count)
                self.assertTrue(all(c["status"] == "matched" for c in report.values()))

    def test_gaps_and_429_guidance(self):
        for cli in ("muse", "codex"):
            report = advisory(load(cli, "previous"), load(cli, "candidate"))
            self.assertEqual(report["quota-120"]["status"], "incomplete")
            if cli == "codex":
                self.assertIn("Try again later", json.dumps(report["retry-120"]["changes"]))

    def test_only_known_single_sample_under_100ms(self):
        key = "start-120"
        a = {key: load("codex", "previous")[key]}
        for mutation in ("99", "100", "repeated", "choice", "action", "neighbor", "final", "gap"):
            b = {key: load("codex", "repeat")[key]}
            fs = b[key]["frames"]
            paint = fs[-2]
            if mutation.isdecimal():
                fs[-1]["ms"] = paint["ms"] + int(mutation)
            elif mutation == "repeated":
                paint["until"] += 1
            elif mutation == "choice":
                paint["pane"] += "\n1. Allow"
            elif mutation == "action":
                paint["decision"]["runtime"] = [["Prompt", False, True, ["Enter"]]]
            elif mutation == "neighbor":
                fs[-3]["pane"] += "!"
            elif mutation == "final":
                fs.pop()
            else:
                paint["gap"] = True
            c = advisory(a, b)[key]
            self.assertEqual(bool(c["notes"]), mutation == "99", mutation)
            self.assertEqual(c["status"] == "matched", mutation == "99", mutation)

    def test_new_tip_is_visible(self):
        key = "resume-120"
        a, b = [{key: load("codex", label)[key]} for label in ("previous", "repeat")]
        f = b[key]["frames"][-1]
        f["pane"] = f["pane"].replace("Tip:", "Tip: Confirm now.")
        self.assertIn("Confirm now.", json.dumps(advisory(a, b)[key]["changes"]))
