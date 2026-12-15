import { expect, it } from "vitest";
import { readAgyInputBox, readAgyTakenMarkers } from "../src/backend/antigravity.js";

// #5345, agy 1.5.31. Both panes have the same transcript echo and live composer.
const rule = "─".repeat(120);
const marker = "[agend-delivery-id:00000000-0000-0000-0000-000000000000]";
const timer = "  ● [15:07:37] 2h 56m timer running";
const footer = "Context 100% used";
const pane = `● Scheduling 1 timer (10560s: resume the batch at 18:00) (ctrl+o to expand)

  Done for now.

${rule}
> ${marker}
  [from:sender] hello
  (message_id: xmsg-0 | correlation_id: cid-0)

  .

${rule}
⣷  Loading...
${rule}
>
${rule}`;

it.each([false, true])("finds the live box and the taken echo with timer = %s", running => {
  const screen = [pane, ...(running ? [timer, rule] : []), footer].join("\n");
  expect(readAgyInputBox(screen)).toEqual({ text: "", collapsedPastes: 0 });
  expect(readAgyTakenMarkers(screen)).toEqual([marker]);
});

it("skips only complete status panels, preserving the draft and queued footer", () => {
  const draft = "[hid:hmsg-draft]";
  const screen = [pane.replace("\n>\n", "\n> " + draft + "\n"), timer, timer, rule,
    "  ● [15:11:02] background task running", rule, "  Press up to edit queued messages", ""].join("\r\n");
  expect(readAgyInputBox(screen)).toEqual({ text: draft, queued: true, collapsedPastes: 0 });
  expect(readAgyTakenMarkers(screen)).toEqual([marker]);
});

it.each([
  ["unknown panel", "  Pick a model", rule],
  ["mixed rows", timer, "  Pick a model", rule],
  ["unknown before status", "  Pick a model", timer, rule],
  ["unknown between panels", "  Pick a model", rule, timer, rule],
  ["no timestamp", "  ● timer running", rule],
  ["invalid clock", "  ● [33:99:00] timer running", rule],
  ["mismatched rule", timer, rule.slice(1)],
  ["missing bottom rule", timer],
  ["empty block", rule],
  ["second footer", timer, rule, "esc to cancel"],
])("does not turn an earlier echo into proof through %s", (_name, ...block) => {
  const screen = [pane, ...block, footer].join("\n");
  expect(readAgyInputBox(screen)).toBeNull();
  expect(readAgyTakenMarkers(screen)).toEqual([]);
});

it("keeps a status-shaped continuation inside a draft and never treats its marker as taken", () => {
  const screen = [rule, "> " + marker, timer, rule, timer, rule, footer].join("\n");
  expect(readAgyInputBox(screen)).toEqual({ text: marker + "\n" + timer.slice(2), collapsedPastes: 0 });
  expect(readAgyTakenMarkers(screen)).toEqual([]);
});
