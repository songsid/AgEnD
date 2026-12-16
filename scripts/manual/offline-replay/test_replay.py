import unittest

from compare import review, normalize


def sample(*rows):
    return {"profile": ["muse", 120, 36], "frames": [
        {"step": "turn", "pane": row, "decision": {"idle": True}} for row in rows]}


class Comparison(unittest.TestCase):
    def test_timer_only(self):
        a = "◇ Thinking (3s · esc to interrupt)"
        b = "◆ Thinking (4s · esc to interrupt)"
        self.assertEqual(review(sample(a, b), sample(b))["status"], "matched")

    def test_inserted_menu_missing_step_reorder_or_changed_option(self):
        for rows in (["idle", "Allow?", "working"], ["idle"], ["working", "idle"],
                     ["idle", "working\n2. Always allow"]):
            with self.subTest(rows=rows):
                result = review(sample("idle", "working"), sample(*rows))
                self.assertEqual(result["status"], "changed")
                self.assertTrue(result["changes"])

    def test_action_drift(self):
        new = sample("same")
        new["frames"][0]["decision"]["keys"] = ["Enter"]
        self.assertEqual(review(sample("same"), new)["status"], "changed")

    def test_missing_or_unverified_is_not_green(self):
        for case in (None, sample(), dict(sample("ok"), incomplete="timeout"),
                     dict(sample("ok"), profile=["muse", 80, 24])):
            self.assertEqual(review(sample("ok"), case)["status"], "incomplete")

    def test_only_mask_known_positions(self):
        for row in ["1. Muse Code 1.5.0", "retry 3/10", "◆ yes in 2s", "  1. allow", "⟩ 2. allow"]:
            self.assertEqual(normalize(row, {}), row)


class Admission(unittest.TestCase):
    def setUp(self):
        self.frame = dict(step="launch", ms=0, until=500, pane="known idle",
                          decision={"keys": ["Enter", "1"]})
        self.sent = []

    def attempt(self, frames, current="known idle", journey="quota"):
        from admission import submit
        return submit(journey, frames, {"known idle"}, lambda: current, self.sent.append)

    def test_no_detector_keys(self):
        self.assertTrue(self.attempt([self.frame]))
        self.assertEqual(self.sent, ["replay marker"])

    def test_new_menu_even_if_gone_prevents_input(self):
        menu = dict(self.frame, pane="known idle\nProceed?")
        self.assertFalse(self.attempt([menu]))
        self.assertFalse(self.attempt([menu, self.frame]))
        self.assertFalse(self.attempt([self.frame], current="Proceed?"))
        self.assertEqual(self.sent, [])

    def test_no_unstable_or_second_action(self):
        self.assertFalse(self.attempt([dict(self.frame, until=30)]))
        self.assertFalse(self.attempt([self.frame, dict(self.frame, step="sent")]))
        self.assertFalse(self.attempt([self.frame], journey="Enter"))
        self.assertEqual(self.sent, [])


class Pilot(unittest.TestCase):
    def test_only_settled_reviewed_composers(self):
        import codex
        import muse
        from admission import submit
        for adapter in (codex, muse):
            for width in (80, 120):
                prefix = adapter.reviewed(width, "permission")
                settled = adapter.reviewed(width, "permission", settled=True)
                for pane in prefix:
                    sent = []
                    frame = dict(pane=pane, ms=0, until=500, step="launch")
                    self.assertEqual(submit("permission", [frame], prefix, lambda: pane, sent.append,
                                            cli=adapter.__name__, settled=settled), pane in settled)
                    self.assertEqual(sent, ["replay marker"] if pane in settled else [])

    def test_recorder_stops_on_unfamiliar_menu(self):
        from pathlib import Path
        from unittest.mock import patch
        import record
        import muse
        for cli in ("muse", "codex"):
            frames = [dict(pane="New permission request", ms=0, until=999, step="launch")]
            with patch.object(record, "launch"), patch.object(record, "observe", return_value=frames), \
                 patch.object(record, "dead", return_value=False), patch.object(record, "emit") as emit, \
                 patch.object(muse, "configure"), patch.object(record.codex, "configure"):
                reason = record.journey({"frames": []}, cli, "test", Path("unused"), 120, "permission")
                self.assertIn("no input sent", reason)
                emit.assert_not_called()
