import assert from "node:assert/strict";
import { test } from "node:test";
import { reasonRowProblems, type ReasonRowMeasurements } from "../e2e/layout-checks.js";

/**
 * What container run 6 measured at head a146d871 (out/e2e/result-narrow.json and result-refused.json of that run):
 * a 640 px window, a 159-character label, a 93-character reason whose text was 508.546875 px wide and not cut, in a
 * row that ended at 96 px. The row's room was not recorded then; it is the window less the row's 16 px padding on
 * each side, 608 px.
 */
const RUN_6: ReasonRowMeasurements = { windowWidth: 640, labelLength: 159, shown: true, textLength: 93, rowRoom: 608, textWidth: 508.546875, textCut: false, rowBottom: 96, expectedBottom: 96 };

test("the layout that container run 6 measured is accepted", () => {
  assert.deepEqual(reasonRowProblems(RUN_6), []);
  // A longer reason fills the row and wraps to its second line: still fine, as long as nothing is cut.
  assert.deepEqual(reasonRowProblems({ ...RUN_6, textLength: 190, textWidth: 608 }), []);
});

test("the layout that container run 5 measured, a reason squeezed to 108 px, is refused", () => {
  // Run 5, head 215b14b5: the reason was still inside the bar, between the label and the buttons.
  const problems = reasonRowProblems({ ...RUN_6, rowRoom: 108, textWidth: 108, rowBottom: 43.6875, expectedBottom: 56 });
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /gives the reason 108 px of a 640 px window/);
  assert.match(problems[1]!, /ends at 43\.6875 px, not at 56 px/);
  // The same squeeze with everything else as it should be: the width alone is enough to refuse it.
  assert.deepEqual(reasonRowProblems({ ...RUN_6, rowRoom: 108, textWidth: 108 }), ["the row gives the reason 108 px of a 640 px window"]);
});

test("each thing that can be wrong is named, one by one", () => {
  const cases: Array<[Partial<ReasonRowMeasurements>, RegExp]> = [
    [{ textCut: true }, /cut off/],
    [{ shown: false }, /not showing/],
    [{ textWidth: 700 }, /text is 700 px wide in a row of 608 px/],
    [{ textWidth: 0 }, /text is 0 px wide/],
    [{ rowBottom: 56 }, /ends at 56 px, not at 96 px/],
    [{ rowRoom: 599 }, /gives the reason 599 px/],
    [{ windowWidth: 1280, rowRoom: 1248 }, /not at its smallest/],
    [{ labelLength: 16 }, /not a long one/],
    [{ textLength: 20 }, /not a full sentence/],
  ];
  for (const [change, expected] of cases) {
    const problems = reasonRowProblems({ ...RUN_6, ...change });
    assert.equal(problems.length, 1, JSON.stringify(change));
    assert.match(problems[0]!, expected, JSON.stringify(change));
  }
  // The row may be the window less its padding and a little slack, and no less.
  assert.deepEqual(reasonRowProblems({ ...RUN_6, rowRoom: 600 }), []);
});
