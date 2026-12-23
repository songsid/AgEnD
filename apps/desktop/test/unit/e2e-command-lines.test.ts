import assert from "node:assert/strict";
import { test } from "node:test";
import { browserCommandLineProblems, commandLineText, hasSwitch, hasSwitchValue } from "../e2e/command-lines.js";

const PROFILE = "/home/x/.config/app/agent-browsers/scratch-one/profile";
const SECRET = "made-up-secret-0123456789abcdefghijklmnopqr";
const GOOD = ["/opt/chromium/chrome-linux64/chrome", "--remote-debugging-pipe", `--user-data-dir=${PROFILE}`, "--no-first-run", "--password-store=basic", "about:blank"];
const CHILD = ["/opt/chromium/chrome-linux64/chrome", "--type=renderer", `--user-data-dir=${PROFILE}`, "--lang=en-US"];
/** The two forms /proc shows: arguments separated by NUL, and one text that the program wrote itself. */
const forms = (args: readonly string[]): Array<[string, string]> => [["separated", `${args.join("\0")}\0`], ["one text", `${args.join(" ")}\0\0\0`]];
const want = { profileDir: PROFILE, secrets: [SECRET] };

test("both forms of a command line read as the same text, and a switch is found as a whole word", () => {
  for (const [form, raw] of forms(GOOD)) {
    const text = commandLineText(raw);
    assert.equal(text, GOOD.join(" "), form);
    assert.ok(hasSwitch(text, "--remote-debugging-pipe") && hasSwitch(text, "--user-data-dir") && hasSwitch(text, "--no-first-run"), form);
    assert.ok(hasSwitchValue(text, "--user-data-dir", PROFILE), form);
    // Part of a longer switch, or of a value, is not that switch.
    assert.ok(!hasSwitch(text, "--remote-debugging") && !hasSwitch(text, "--remote-debugging-port") && !hasSwitch(text, "--no-first") && !hasSwitch(text, "--password"), form);
    assert.ok(!hasSwitchValue(text, "--user-data-dir", "/home/x/.config/app/agent-browsers/scratch-one"), form);
    assert.ok(!hasSwitchValue(text, "--user-data-dir", `${PROFILE}/deeper`), form);
  }
  assert.equal(commandLineText(""), "");
});

test("a good browser has no problems, in either form, with its helper processes next to it", () => {
  for (const [mainForm, main] of forms(GOOD)) {
    for (const [childForm, child] of forms(CHILD)) {
      assert.deepEqual(browserCommandLineProblems([commandLineText(main), commandLineText(child)], want), [], `${mainForm} / ${childForm}`);
    }
  }
});

test("each bad command line is caught in both forms, and named by its condition, never by a value", () => {
  const bad: Array<[string[][], string]> = [
    [[[...GOOD, "--remote-debugging-port=9222"]], "a process has a debugging port"],
    [[[...GOOD.slice(0, 2), "--remote-debugging-port", ...GOOD.slice(2)]], "a process has a debugging port"],
    [[GOOD, [...CHILD, "--remote-debugging-address=0.0.0.0"]], "a process has a debugging port"],
    [[[...GOOD.slice(0, 3), "--no-sandbox", ...GOOD.slice(3)]], "a process runs without its sandbox"],
    [[GOOD, [...CHILD, "--no-sandbox"]], "a process runs without its sandbox"],
    [[[...GOOD, "--disable-web-security"]], "a process has web security switched off"],
    [[[...GOOD.slice(0, 5), `--header=Authorization: Bearer ${SECRET}`, "about:blank"]], "a command line holds a secret"],
    [[GOOD, [...CHILD, `--field-trial-handle=${SECRET}`]], "a command line holds a secret"],
    [[GOOD.filter(arg => arg !== "--remote-debugging-pipe"), CHILD], "no process is on the debugging pipe"],
    [[GOOD, GOOD], "more than one process is on the debugging pipe"],
    [[GOOD.map(arg => arg.startsWith("--user-data-dir=") ? "--user-data-dir=/home/x/.config/google-chrome" : arg)], "the process on the pipe does not have the agent's own profile"],
    [[GOOD.map(arg => arg.startsWith("--user-data-dir=") ? `--user-data-dir=${PROFILE}-other` : arg)], "the process on the pipe does not have the agent's own profile"],
  ];
  for (const [processes, expected] of bad) {
    // Every combination of forms: each process as separated arguments or as one text.
    for (const pick of [0, 1]) {
      const lines = processes.map(args => commandLineText(forms(args)[pick]![1]));
      const problems = browserCommandLineProblems(lines, want);
      assert.deepEqual(problems, [expected], `${expected} (${pick === 0 ? "separated" : "one text"})`);
      assert.ok(!problems.join(" ").includes(SECRET) && !problems.join(" ").includes(PROFILE));
    }
  }
  assert.deepEqual(browserCommandLineProblems([], want), ["no process of this browser was found"]);
  // Two things wrong at once are both named.
  assert.deepEqual(browserCommandLineProblems([commandLineText([...GOOD, "--no-sandbox", "--remote-debugging-port=1"].join(" "))], want), ["a process has a debugging port", "a process runs without its sandbox"]);
});
