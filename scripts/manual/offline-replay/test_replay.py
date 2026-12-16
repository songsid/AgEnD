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


class DraftCheck(unittest.TestCase):
    def test_enter_only_after_exact_draft(self):
        from unittest.mock import patch
        import record
        import codex
        import muse
        for adapter in (codex, muse):
            empty, = adapter.reviewed(120, "quota", settled=True)
            marker = "❯" if adapter == muse else "› Ask Codex to do anything"
            typed = empty.replace(marker, marker[0] + " replay marker")
            if adapter == codex:
                hint = "  ← for agents · ? for shortcuts"
                typed = typed.replace(hint, " " * len(hint))
            for observed, last, ok in (([empty, typed], typed, True),
                                       ([typed, "Allow?", typed], typed, False),
                                       ([typed], "Allow?", False),
                                       ([empty], empty, False),
                                       ([typed + " extra"], typed, False)):
                frames = [{"pane": empty}]
                with patch.object(record, "observe", return_value=[{"pane": p} for p in observed]), \
                     patch.object(record, "snapshot", return_value=last), patch.object(record, "tm") as tm:
                    self.assertEqual(record.confirm_draft(adapter.__name__, "replay marker", frames), ok)
                    if ok:
                        tm.assert_called_once_with("send-keys", "-t", "audit", "Enter")
                    else:
                        tm.assert_not_called()

    def test_burst_newline_is_not_a_submission(self):
        from unittest.mock import patch
        import muse
        import record
        empty, = muse.reviewed(120, "resume")
        newline = empty.replace("❯", "❯ replay marker\n")
        with patch.object(record, "observe", return_value=[{"pane": newline}]), \
             patch.object(record, "snapshot", return_value=newline), patch.object(record, "tm") as tm:
            self.assertFalse(record.confirm_draft("muse", "replay marker", [{"pane": empty}]))
            tm.assert_not_called()


class PilotNoise(unittest.TestCase):
    def test_codex_animations_and_retry_counts(self):
        for a, b in [
            ("  Worked for <1s • 14:41", "  Worked for 2s • 14:43"),
            ("• Working (0s • esc to interrupt)", "◦ Working (7s • esc to interrupt)"),
            ("• Running echo probe", "◦ Running echo probe"),
            ("• Server is busy, reconnecting 1/5 (0s • esc to interrupt)",
             "◦ Server is busy, reconnecting 1/5 (1s • esc to interrupt)"),
        ]:
            self.assertEqual(review(sample(a, b), sample(a))["status"], "matched")
        self.assertEqual(review(sample(a), sample(b.replace("1/5", "2/5")))["status"], "changed")

    def test_unclassified_or_lost_frames(self):
        for flag in ("gap", "decision"):
            case = sample("idle")
            if flag == "gap":
                case["frames"][0]["gap"] = True
            else:
                del case["frames"][0]["decision"]
            self.assertEqual(review(sample("idle"), case)["status"], "incomplete")

    def test_reviewed_variant_is_whole_step_only(self):
        base = dict(sample("idle", "waiting", "reply"), sha256="abc")
        repeat = dict(sample("idle", "working", "reply"), sha256="abc")
        self.assertEqual(review(base, repeat)["status"], "changed")
        self.assertEqual(review(base, repeat, repeat)["reviewedVariants"], ["turn"])
        for frames in (["idle", "working", "waiting", "reply"], ["idle", "reply"],
                       ["idle", "working", "new menu", "reply"]):
            self.assertEqual(review(base, sample(*frames), repeat)["status"], "changed")
        self.assertEqual(review(base, repeat, dict(repeat, sha256="bad"))["status"], "incomplete")
        self.assertEqual(review(base, dict(repeat, incomplete="timeout"), repeat)["status"], "incomplete")


class PilotFixtures(unittest.TestCase):
    def test_baseline_and_observed_input_boundaries(self):
        import json
        from pathlib import Path
        import record
        from admission import submit
        from compare import compare

        for cli, adapter in (("muse", record.muse), ("codex", record.codex)):
            path = Path(__file__).parent / "fixtures" / cli
            runs = [json.loads((path / (label + ".json")).read_text())
                    for label in ("previous", "repeat", "candidate")]
            for i, cases in enumerate(runs):
                self.assertEqual(len(cases), 9)
                for key, case in cases.items():
                    step, width = key.rsplit("-", 1)
                    version = list(record.PINS[cli])[int(i == 2)]
                    self.assertEqual(case["version"], version)
                    self.assertEqual(case["sha256"], record.PINS[cli][version])
                    if step == "start":
                        continue
                    launch = [f for f in case["frames"] if f["step"] == "launch"]
                    sent = []
                    submit(step, launch, adapter.reviewed(int(width), step), lambda: launch[-1]["pane"],
                           sent.append, cli=cli, settled=adapter.reviewed(int(width), step, settled=True))
                    held = i == 2 and key == "quota-120"
                    self.assertEqual(bool(sent), not held, (cli, i, key))
                    self.assertEqual(bool(case.get("incomplete")), held)
                    if held:
                        self.assertEqual(case["frames"], launch)
                        self.assertNotIn("lastAction", case)
            previous, repeat, candidate = runs
            self.assertTrue(all(c["status"] == "matched" for c in compare(previous, previous).values()))
            report = compare(previous, candidate, repeat)
            self.assertEqual(report["quota-120"]["status"], "incomplete")
            if cli == "codex":
                self.assertEqual(report["retry-120"]["status"], "changed")
