import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The judging parts of the Windows run's sign-in step (a plain .mjs beside windows-run.mjs), tried on made-up answers.
const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "e2e", "sign-in-run-checks.mjs");
interface Row { flags: string; pid: number; born: string; name: string }
interface Checks {
  LOOK_COMMAND: string;
  BROWSERS: string[];
  readLook(status: number | null, stdout: unknown): Row[] | null;
  addressed(seen: Row[] | null): Row[] | null;
  namesOf(rows: Row[] | null): string[] | "not known";
  stillThere(rows: Row[], seen: Row[] | null): Row[] | null;
  holdsSignInAddress(bytes: Buffer): boolean;
}
const load = async (): Promise<Checks> => await import(pathToFileURL(file).href) as Checks;

/** A list as PowerShell prints it: the look itself, a program of the system whose command line cannot be read, and what is given. */
const list = (...rows: string[]): string => ["u|4|0|System", "|812|133800000000000001|svchost.exe", "s|5120|133800000000000002|powershell.exe", ...rows, "end of list"].join("\r\n");

test("a list of programs is read only when it proves itself: ended well, its end line, every row well formed, and the look's own row", async () => {
  const { readLook } = await load();
  const whole = readLook(0, list("a|7001|133800000000000003|msedge.exe", "n|7002|133800000000000004|node.exe", "na|7003|133800000000000005|Chrome.exe"));
  assert.ok(whole !== null);
  assert.equal(whole.length, 6);
  assert.deepEqual(whole[3], { flags: "a", pid: 7001, born: "133800000000000003", name: "msedge.exe" });
  assert.equal(whole[5]!.name, "chrome.exe", "names are compared without case");
  assert.equal(readLook(0, list().replace(/\r\n/g, "\n"))?.length, 3, "either line ending");

  const none: Array<[string, number | null, unknown]> = [
    ["PowerShell ended with an error", 1, list()],
    ["PowerShell was ended by the time limit", null, list()],
    ["nothing came", 0, ""],
    ["no answer at all", 0, undefined],
    ["the end line is missing: the list was cut", 0, list().replace("\r\nend of list", "")],
    ["only the end line: Get-CimInstance gave no rows", 0, "end of list"],
    ["something after the end line", 0, `${list()}\r\n|9|1|late.exe`],
    ["the look's own row is missing", 0, list().replace("s|5120|133800000000000002|powershell.exe\r\n", "")],
    ["two rows claim to be the look", 0, list("s|5121|133800000000000009|powershell.exe")],
    ["the look's own row is another program", 0, list().replace("s|5120|133800000000000002|powershell.exe", "s|5120|133800000000000002|pwsh.exe")],
    ["a row with a flag that does not exist", 0, list("x|7001|1|msedge.exe")],
    ["a row with flags in the wrong order", 0, list("an|7001|1|msedge.exe")],
    ["a row without a number", 0, list("a||1|msedge.exe")],
    ["a row without a name", 0, list("a|7001|1|")],
    ["a row cut short", 0, list("a|7001")],
    ["an error text among the rows", 0, list("Get-CimInstance : Access denied")],
  ];
  for (const [what, status, stdout] of none) assert.equal(readLook(status, stdout), null, what);
});

test("\"no browser holds an address\" needs a list: no list, or a browser whose command line cannot be read, is not known", async () => {
  const { readLook, addressed, namesOf, BROWSERS } = await load();
  const from = (...rows: string[]): Row[] | null => readLook(0, list(...rows));
  assert.deepEqual(addressed(from()), [], "a whole list with no browser in it: none");
  assert.deepEqual(addressed(from("|7001|1|msedge.exe", "n|7002|2|chrome.exe")), [], "browsers that hold no such address: none");
  assert.deepEqual(namesOf(addressed(from("a|7001|1|msedge.exe", "|7002|2|msedge.exe", "na|7003|3|firefox.exe"))), ["msedge.exe", "firefox.exe"]);
  // A program that is no browser may hold the address (the look itself does, in its own text) and is not counted.
  assert.deepEqual(addressed(from("a|7001|1|cmd.exe", "a|7002|2|node.exe")), []);
  // Not known, and never "none":
  assert.equal(addressed(null), null);
  assert.equal(addressed(readLook(1, list("a|7001|1|msedge.exe"))), null, "the list could not be made");
  assert.equal(addressed(from("u|7001|1|msedge.exe")), null, "a browser's command line could not be read");
  assert.equal(addressed(from("a|7001|1|msedge.exe", "u|7002|2|chrome.exe")), null, "one browser is known to hold it, another cannot be read: still not known");
  assert.equal(namesOf(null), "not known");
  assert.ok(BROWSERS.includes("msedge.exe"));
});

test("\"the same browser is still open\" goes by number, time made and name together, and needs a list", async () => {
  const { stillThere, readLook } = await load();
  const followed: Row[] = [{ flags: "a", pid: 7001, born: "133800000000000003", name: "msedge.exe" }];
  const later = (...rows: string[]): Row[] | null => readLook(0, list(...rows));
  assert.deepEqual(stillThere(followed, later("a|7001|133800000000000003|msedge.exe")), followed);
  assert.deepEqual(stillThere(followed, later("|7001|133800000000000003|msedge.exe")), followed, "its flags may have changed; it is the same process");
  assert.deepEqual(stillThere(followed, later("a|7001|133800000000000099|msedge.exe")), [], "the number was given to a browser made later");
  assert.deepEqual(stillThere(followed, later("a|7044|133800000000000003|msedge.exe")), [], "another browser made at the same moment");
  assert.deepEqual(stillThere(followed, later("a|7001|133800000000000003|chrome.exe")), [], "the same number and time under another name");
  assert.deepEqual(stillThere(followed, later("a|8000|133800000000000050|msedge.exe", "|8001|133800000000000051|msedge.exe")), [], "other browsers of the same name are open, the followed one is gone");
  // A time Windows did not give is written as 0. Two unknown times are not one time: after the number was given to
  // another browser whose time is not known either, it is not "the same".
  const unknown: Row[] = [{ flags: "a", pid: 7001, born: "0", name: "msedge.exe" }];
  assert.deepEqual(stillThere(unknown, later("|7001|0|msedge.exe")), [], "a followed row without a time matches nothing");
  assert.deepEqual(stillThere([...unknown, ...followed], later("|7001|0|msedge.exe", "a|7001|133800000000000003|msedge.exe")), followed, "the one with a time is still found beside it");
  // The system's own rows have no time, and the list is whole all the same.
  assert.ok(later() !== null && later()!.some(row => row.born === "0"));
  assert.equal(stillThere(followed, null), null, "no list: not known");
  assert.equal(stillThere(followed, readLook(0, "end of list")), null);
});

test("a sign-in address in what is kept is found, as UTF-8 and as UTF-16, whole or by one of its values", async () => {
  const { holdsSignInAddress } = await load();
  const found = (text: string, encoding: BufferEncoding = "utf8"): boolean => holdsSignInAddress(Buffer.from(text, encoding));
  const address = "https" + "://claude.com/cai/oauth/authorize?code=true&client_id=made-up-made-up&state=made-up-made-up";
  for (const text of [
    `opening ${address}`,
    "https" + "://claude.ai/oauth/authorize",
    "https" + "://platform.claude.com/oauth/code/callback",
    "https" + "://console.anthropic.com/login?returnTo=x",
    // A short address that is nothing but a long part: no oauth, no authorize, no query.
    "https" + "://claude.ai/s/made-up_made-up-0123",
    // Inside another address, percent-encoded, in either case.
    "next=https%3A%2F%2F" + "claude.com%2Fcai",
    "next=https%3a%2f%2f" + "claude.ai%2Fx",
    // A value alone, the address around it lost.
    "…authorize?x=1&state" + "=made-up-made-up-made-up",
    "&code_challenge" + "=made-up_made-up",
    "?client_id" + "=made-up-made-up",
  ]) {
    assert.ok(found(text), text.slice(0, 30));
    assert.ok(found(text, "utf16le"), `UTF-16: ${text.slice(0, 30)}`);
    assert.ok(holdsSignInAddress(Buffer.concat([Buffer.from([0x20]), Buffer.from(text, "utf16le")])), `UTF-16 at the other byte: ${text.slice(0, 30)}`);
  }
});

test("what these logs rightly hold is not taken for one", async () => {
  const { holdsSignInAddress } = await load();
  for (const text of [
    "",
    "http://127.0.0.1:19391/ui opened",
    "the command ended with exit code=0",
    "state=connected-and-running",
    "fleet state=stopped code=1",
    "see https://claude.com/claude-code for the tool",
    "https://docs.claude.com/en/docs/overview",
    "https://www.anthropic.com/",
    "https://example.invalid/cai/oauth/authorize?code=true",
    "claude.com and claude.ai are named here without an address",
    "?state=short",
  ]) assert.equal(holdsSignInAddress(Buffer.from(text, "utf8")), false, text.slice(0, 40));
});

test("the look's text stops at any error, ends with its end line, and lets no command line out", async () => {
  const { LOOK_COMMAND } = await load();
  assert.ok(LOOK_COMMAND.startsWith("$ErrorActionPreference = 'Stop';"));
  assert.ok(LOOK_COMMAND.endsWith("'end of list'"));
  // What is printed is built from the flags, the number, the time and the name, and from nothing else.
  assert.ok(LOOK_COMMAND.includes("($flags + '|' + $p.ProcessId + '|' + $born + '|' + $p.Name)"));
  assert.equal(LOOK_COMMAND.split("CommandLine").length - 1, 2, "the command line is read in two places: whether it is there, and for the search");
  // A command line that is there but empty is as little known as one that is not there.
  assert.ok(LOOK_COMMAND.includes("elseif ([string]::IsNullOrWhiteSpace($p.CommandLine)) { $flags = 'u' }"));
  assert.ok(!/Write-|Out-|echo/i.test(LOOK_COMMAND));
  // Node hands this text to PowerShell as one argument; a quotation mark of the other kind in it would need care.
  assert.ok(!LOOK_COMMAND.includes('"'));
});
