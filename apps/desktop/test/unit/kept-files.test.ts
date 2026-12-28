import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// What the Windows run keeps and what of it may be uploaded (a plain .mjs beside windows-run.mjs), tried on made-up
// secrets and files. Every secret here is made up for this test.
const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "e2e", "kept-files.mjs");
interface Hit { file: string; labels: string[] }
interface Phases { known: boolean; phases: Record<string, boolean>; secrets: Record<string, string>; sessions: Record<string, string>; codes: number }
interface Kept {
  listed(dir: string): string[];
  secretsIn(bytes: Buffer, among: Record<string, string>): string[];
  secretsOfPhases(ran: string[], read: (phase: string) => string, resultOf: (phase: string) => Record<string, unknown>, killNoted: boolean): Phases;
  publish(from: string, to: string, secrets: Record<string, string>): { hits: Hit[]; copied: number };
  resultTextOf(known: boolean, exit: number, checks: Array<{ name: string; ok: boolean; info?: unknown }>, failed: string[]): string;
}
const load = async (): Promise<Kept> => await import(pathToFileURL(file).href) as Kept;

const CODE = "MADE-UPCD", DOOR_OF_KILL = "k".repeat(43), DOOR_OF_REOPEN = "r".repeat(43), PATH_OF_KILL = "a".repeat(32), PATH_OF_REOPEN = "b".repeat(32), SESSION = "5".repeat(64);
/** The three phases' records as the app's test writes them, each in a file of its own. */
const records = (): Record<string, string> => ({
  start: JSON.stringify({ phase: "start", codes: [CODE], doors: [], paths: [], sessions: [SESSION] }),
  kill: JSON.stringify({ phase: "kill", codes: [], doors: [DOOR_OF_KILL], paths: [PATH_OF_KILL], sessions: [SESSION] }),
  reopen: JSON.stringify({ phase: "reopen", codes: [], doors: [DOOR_OF_REOPEN], paths: [PATH_OF_REOPEN], sessions: [SESSION] }),
});
/** What each phase's result says it issued. The phase that is ended hard writes none. */
const results = (): Record<string, Record<string, unknown>> => ({ start: { codesIssued: 1, doorsNoted: 0, pathsNoted: 0, sessionsNoted: 1 }, kill: { ok: false, error: "no result file" }, reopen: { codesIssued: 0, doorsNoted: 1, pathsNoted: 1, sessionsNoted: 1 } });
const RAN = ["start", "kill", "reopen"];
const reader = (from: Record<string, string>) => (phase: string): string => { const text = from[phase]; if (text === undefined) throw new Error("no such file"); return text; };

test("every phase's secrets are known by its own record: the door of the phase that was ended hard beside the door of the one after it", async () => {
  const { secretsOfPhases } = await load();
  const got = secretsOfPhases(RAN, reader(records()), phase => results()[phase]!, true);
  assert.equal(got.known, true);
  assert.deepEqual(got.phases, { start: true, kill: true, reopen: true });
  assert.equal(got.codes, 1);
  const values = Object.values(got.secrets);
  // Both doors: the later phase's record did not take the earlier one's place.
  assert.ok(values.includes(DOOR_OF_KILL) && values.includes(DOOR_OF_REOPEN) && values.includes(PATH_OF_KILL) && values.includes(PATH_OF_REOPEN));
  assert.ok(values.includes(CODE) && values.includes(CODE.replace("-", "")));
  assert.deepEqual([...new Set(Object.values(got.sessions))], [SESSION]);
});

test("the secrets are not all known when one phase's record is missing, broken, another phase's, or does not fit what the phase says it issued", async () => {
  const { secretsOfPhases } = await load();
  const notKnown = (what: string, change: (recs: Record<string, string>, res: Record<string, Record<string, unknown>>) => void, ran = RAN, killNoted = true): void => {
    const recs = records(), res = results();
    change(recs, res);
    const got = secretsOfPhases(ran, reader(recs), phase => res[phase] ?? {}, killNoted);
    assert.equal(got.known, false, what);
  };
  notKnown("the kill phase left no record", recs => { delete recs.kill; });
  notKnown("the reopen phase left no record", recs => { delete recs.reopen; });
  notKnown("a record that is no JSON", recs => { recs.start = "not a record"; });
  notKnown("a record that is empty", recs => { recs.start = ""; });
  notKnown("a record without one of its lists", recs => { recs.kill = JSON.stringify({ phase: "kill", codes: [], doors: [DOOR_OF_KILL], paths: [PATH_OF_KILL] }); });
  notKnown("a door without its path: half of what opens it is not known", recs => { recs.kill = JSON.stringify({ phase: "kill", codes: [], doors: [DOOR_OF_KILL], paths: [], sessions: [] }); });
  notKnown("a record under another phase's name: one file copied over another", recs => { recs.kill = recs.reopen!; });
  notKnown("a door that has not a door's form", recs => { recs.kill = JSON.stringify({ phase: "kill", codes: [], doors: ["short"], paths: [PATH_OF_KILL], sessions: [] }); });
  notKnown("a code that is no text", recs => { recs.start = JSON.stringify({ phase: "start", codes: [12345678], doors: [], paths: [], sessions: [SESSION] }); });
  notKnown("a session that has not a session's form", recs => { recs.start = JSON.stringify({ phase: "start", codes: [CODE], doors: [], paths: [], sessions: ["x"] }); });
  notKnown("the phase says it issued a code, and its record holds none", recs => { recs.start = JSON.stringify({ phase: "start", codes: [], doors: [], paths: [], sessions: [SESSION] }); });
  notKnown("the phase says it noted a door, and its record holds none", recs => { recs.reopen = JSON.stringify({ phase: "reopen", codes: [], doors: [], paths: [], sessions: [SESSION] }); });
  notKnown("the record holds more than the phase says it issued", (_recs, res) => { res.reopen = { codesIssued: 0, doorsNoted: 0, pathsNoted: 0, sessionsNoted: 1 }; });
  notKnown("the phase that was ended hard said its browser was on, and its record holds no door", recs => { recs.kill = JSON.stringify({ phase: "kill", codes: [], doors: [], paths: [], sessions: [] }); });
  notKnown("no phase ran at all", () => { /* nothing changed */ }, []);

  // What is known all the same: a phase that was ended hard before it said its browser was on has an empty record,
  // and a phase that gave up without counting is taken by its record.
  const recs = records(), res = results();
  recs.kill = JSON.stringify({ phase: "kill", codes: [], doors: [], paths: [], sessions: [] });
  assert.equal(secretsOfPhases(RAN, reader(recs), phase => res[phase]!, false).known, true);
  res.start = { ok: false, error: "it gave up" };
  assert.equal(secretsOfPhases(RAN, reader(records()), phase => res[phase]!, true).known, true);
  // Even when not all are known, every whole record's secrets are still handed on, for the search of the result's text.
  const partly = secretsOfPhases(RAN, reader({ ...records(), reopen: "" }), phase => results()[phase]!, true);
  assert.equal(partly.known, false);
  assert.ok(Object.values(partly.secrets).includes(DOOR_OF_KILL) && !Object.values(partly.secrets).includes(DOOR_OF_REOPEN));
});

test("only files whose own bytes are clean reach the upload folder: a log with the first phase's door stays out", async () => {
  const { secretsOfPhases, publish, listed } = await load();
  const scratch = mkdtempSync(join(tmpdir(), "kept-files-"));
  try {
    const kept = join(scratch, "kept"), upload = join(scratch, "upload");
    const put = (name: string, bytes: string | Buffer): void => { mkdirSync(dirname(join(kept, name)), { recursive: true }); writeFileSync(join(kept, name), bytes); };
    put(join("logs", "app-kill.log"), `the door was opened with ${DOOR_OF_KILL}\n`);
    put(join("logs", "app-reopen.log"), "nothing of note\n");
    put(join("logs", "app-start.log"), `code ${CODE.replace("-", "")} was typed\n`);
    put("w2-running-dashboard.png", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(SESSION, "utf16le")]));
    put(join("logs", "sign-in.log"), "opening https" + "://claude.com/cai/oauth/authorize?state=made-up-made-up\n");
    put("result-start.json", JSON.stringify({ ok: true }));
    mkdirSync(upload);
    const known = secretsOfPhases(RAN, reader(records()), phase => results()[phase]!, true);
    const done = publish(kept, upload, { ...known.secrets, ...known.sessions });
    assert.equal(done.copied, 2);
    assert.deepEqual(listed(upload).map(path => path.slice(upload.length + 1)).sort(), [join("logs", "app-reopen.log"), "result-start.json"].sort());
    assert.equal(readFileSync(join(upload, "logs", "app-reopen.log"), "utf8"), "nothing of note\n");
    assert.deepEqual(done.hits.map(hit => hit.file).sort(), [join("logs", "app-kill.log"), join("logs", "app-start.log"), join("logs", "sign-in.log"), "w2-running-dashboard.png"].sort());
    const labelsOf = (name: string): string[] => done.hits.find(hit => hit.file === name)!.labels;
    assert.deepEqual(labelsOf(join("logs", "app-kill.log")), ["the secret of agent browser 1's door in kill"]);
    assert.ok(labelsOf(join("logs", "app-start.log"))[0]!.includes("without its dash"));
    assert.ok(labelsOf("w2-running-dashboard.png")[0]!.includes("session"));
    assert.deepEqual(labelsOf(join("logs", "sign-in.log")), ["a sign-in address, or a value of one"]);
    // No hit says what it found, only what kind it was.
    assert.ok(!JSON.stringify(done.hits).includes(DOOR_OF_KILL) && !JSON.stringify(done.hits).includes(SESSION) && !JSON.stringify(done.hits).includes("made-up-made-up"));

    // With only the later phase's door known, as before each phase kept its own record, that log would have gone up.
    const upload2 = join(scratch, "upload-2");
    mkdirSync(upload2);
    const withoutKill = publish(kept, upload2, { door: DOOR_OF_REOPEN });
    assert.ok(listed(upload2).some(path => path.endsWith("app-kill.log")), "the test can tell the two apart");
    assert.ok(withoutKill.copied > done.copied);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("what cannot be listed, read or written is not uploaded, and is a hit", async () => {
  const { publish, listed } = await load();
  const scratch = mkdtempSync(join(tmpdir(), "kept-files-"));
  try {
    const upload = join(scratch, "upload");
    mkdirSync(upload);
    const none = publish(join(scratch, "no-such-folder"), upload, {});
    assert.equal(none.copied, 0);
    assert.equal(none.hits.length, 1);
    assert.equal(none.hits[0]!.file, "<kept>");
    assert.deepEqual(listed(upload), []);
    assert.throws(() => listed(join(scratch, "no-such-folder")));

    // The upload folder's place is taken by a file: nothing can be written into it, and every kept file is a hit.
    const kept = join(scratch, "kept"), blocked = join(scratch, "a-file-not-a-folder");
    mkdirSync(join(kept, "logs"), { recursive: true });
    writeFileSync(join(kept, "logs", "clean.log"), "clean\n");
    writeFileSync(join(kept, "also-clean.txt"), "clean\n");
    writeFileSync(blocked, "in the way");
    const stuck = publish(kept, blocked, {});
    assert.equal(stuck.copied, 0);
    assert.deepEqual(stuck.hits.map(hit => hit.file).sort(), ["also-clean.txt", join("logs", "clean.log")].sort());
    assert.ok(stuck.hits.every(hit => hit.labels[0]!.includes("could not be read or copied")));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("when the secrets are not all known, the result holds the checks' names and yes or no, and no detail of any", async () => {
  const { resultTextOf } = await load();
  const checks = [{ name: "[kill] the browser went on", ok: true, info: { door: "a-marker-from-a-phase's-own-result" } }, { name: "the secrets to look for are all known", ok: false, info: { phases: { kill: "not known" } } }];
  const failed = ["the secrets to look for are all known"];
  const fixed = resultTextOf(false, 1, checks, failed);
  assert.ok(!fixed.includes("a-marker-from-a-phase's-own-result") && !fixed.includes("info") && !fixed.includes("not known\""));
  const read = JSON.parse(fixed) as { ok: boolean; total: number; failed: string[]; checks: Array<Record<string, unknown>> };
  assert.equal(read.ok, false);
  assert.equal(read.total, 2);
  assert.deepEqual(read.failed, failed);
  assert.deepEqual(read.checks, [{ name: "[kill] the browser went on", ok: true }, { name: "the secrets to look for are all known", ok: false }]);
  // It is never "ok" then, whatever the exit was.
  assert.equal((JSON.parse(resultTextOf(false, 0, checks, [])) as { ok: boolean }).ok, false);
  // With every secret known the details are given, to be searched as text like any kept file.
  const full = resultTextOf(true, 0, checks, []);
  assert.ok(full.includes("a-marker-from-a-phase's-own-result"));
  assert.equal((JSON.parse(full) as { ok: boolean }).ok, true);
});
