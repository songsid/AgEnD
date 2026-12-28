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
interface Phases { known: boolean; phases: Record<string, string>; secrets: Record<string, string>; sessions: Record<string, string>; codes: number }
interface Row { codes: number; sessions: number; doors: number; endedHard?: boolean }
interface Kept {
  listed(dir: string): string[];
  secretsIn(bytes: Buffer, among: Record<string, string>): string[];
  mustHaveNoted(agentBrowser: boolean): Record<string, Row>;
  secretsOfPhases(ran: string[], read: (phase: string) => string, resultOf: (phase: string) => Record<string, unknown>, marker: boolean, must: Record<string, Row>): Phases;
  publish(from: string, to: string, secrets: Record<string, string>): { hits: Hit[]; copied: number };
  resultTextOf(known: boolean, exit: number, checks: Array<{ name: string; ok: boolean; info?: unknown }>, failed: string[]): string;
}
const load = async (): Promise<Kept> => await import(pathToFileURL(file).href) as Kept;

const CODE = "MADE-UPCD", DOOR_OF_KILL = "k".repeat(43), DOOR_OF_REOPEN = "r".repeat(43), PATH_OF_KILL = "a".repeat(32), PATH_OF_REOPEN = "b".repeat(32), SESSION = "5".repeat(64);
interface Rec { phase: string; codes: unknown[]; doors: unknown[]; paths: unknown[]; sessions: unknown[]; jarAsked: unknown; missedWhileSignedIn: unknown; seenOn: unknown }
/** The three phases' records as a whole run of the app's test leaves them, each in a file of its own. */
const whole = (): Record<string, Rec> => ({
  start: { phase: "start", codes: [CODE], doors: [], paths: [], sessions: [SESSION], jarAsked: true, missedWhileSignedIn: false, seenOn: 0 },
  kill: { phase: "kill", codes: [], doors: [DOOR_OF_KILL], paths: [PATH_OF_KILL], sessions: [SESSION], jarAsked: true, missedWhileSignedIn: false, seenOn: 1 },
  reopen: { phase: "reopen", codes: [], doors: [DOOR_OF_REOPEN], paths: [PATH_OF_REOPEN], sessions: [SESSION], jarAsked: true, missedWhileSignedIn: false, seenOn: 1 },
});
/** What a phase that ended by itself says it issued: the counts of its own record. The phase that is ended hard writes no result. */
const counted = (rec: Rec): Record<string, unknown> => ({ ok: true, codesIssued: rec.codes.length, doorsNoted: rec.doors.length, pathsNoted: rec.paths.length, sessionsNoted: rec.sessions.length });
const RAN = ["start", "kill", "reopen"];
/** One run, with the records and results changed as a case needs it. A record set to `null` is a file that is not there. */
const run = async (change: (recs: Record<string, Rec | string | null>, results: Record<string, Record<string, unknown>>) => void = () => { /* a whole run */ }, ran = RAN, marker = true, agentBrowser = true): Promise<Phases> => {
  const { secretsOfPhases, mustHaveNoted } = await load();
  const recs: Record<string, Rec | string | null> = whole();
  const results: Record<string, Record<string, unknown>> = { start: counted(whole().start!), kill: { ok: false, error: "no result file" }, reopen: counted(whole().reopen!) };
  change(recs, results);
  const read = (phase: string): string => { const rec = recs[phase]; if (rec === null || rec === undefined) throw new Error("no such file"); return typeof rec === "string" ? rec : JSON.stringify(rec); };
  return secretsOfPhases(ran, read, phase => results[phase] ?? {}, marker, mustHaveNoted(agentBrowser));
};
const rec = (recs: Record<string, Rec | string | null>, phase: string): Rec => recs[phase] as Rec;

test("a whole run: every phase's secrets are known by its own record, the door of the phase that was ended hard beside the door of the one after it", async () => {
  const got = await run();
  assert.equal(got.known, true);
  assert.deepEqual(got.phases, { start: "known", kill: "known", reopen: "known" });
  assert.equal(got.codes, 1);
  const values = Object.values(got.secrets);
  // Both doors, each with its path: the later phase's record did not take the earlier one's place.
  assert.ok(values.includes(DOOR_OF_KILL) && values.includes(DOOR_OF_REOPEN) && values.includes(PATH_OF_KILL) && values.includes(PATH_OF_REOPEN));
  assert.ok(values.includes(CODE) && values.includes(CODE.replace("-", "")));
  assert.deepEqual([...new Set(Object.values(got.sessions))], [SESSION]);
  // Without the agents' browsers there is no phase that is ended hard, and no door anywhere.
  const without = await run((recs, results) => { const reopen = rec(recs, "reopen"); reopen.doors = []; reopen.paths = []; reopen.seenOn = 0; results.reopen = counted(reopen); }, ["start", "reopen"], false, false);
  assert.equal(without.known, true);
});

test("the table, one entry at a time: with one fewer than a phase must have noted, the secrets are not known", async () => {
  const { mustHaveNoted } = await load();
  const table = mustHaveNoted(true);
  assert.deepEqual(Object.keys(table), RAN);
  let tried = 0;
  for (const [phase, row] of Object.entries(table)) {
    for (const kind of ["codes", "sessions"] as const) {
      if (row[kind] === 0) continue;
      // One fewer in the record, and the phase's own count one fewer with it: the count alone decides nothing.
      const got = await run((recs, results) => { rec(recs, phase)[kind] = rec(recs, phase)[kind].slice(1); if (results[phase]!.codesIssued !== undefined) results[phase] = counted(rec(recs, phase)); });
      assert.equal(got.known, false, `${phase} with one ${kind} fewer`);
      assert.ok(got.phases[phase]!.startsWith("fewer"), got.phases[phase]);
      tried += 1;
    }
    if (row.doors > 0) {
      const got = await run((recs, results) => { const one = rec(recs, phase); one.doors = one.doors.slice(1); one.paths = one.paths.slice(1); one.seenOn = 0; if (results[phase]!.codesIssued !== undefined) results[phase] = counted(one); });
      assert.equal(got.known, false, `${phase} with one door fewer`);
      assert.equal(got.phases[phase], "not the doors this phase must have");
      tried += 1;
    }
  }
  // start: a code and a session; kill: a door; reopen: a session and a door.
  assert.equal(tried, 5);
  // And where the table says none, one is too many: the first start turns no browser on.
  const extra = await run((recs, results) => { const start = rec(recs, "start"); start.doors = [DOOR_OF_KILL]; start.paths = [PATH_OF_KILL]; start.seenOn = 1; results.start = counted(start); });
  assert.equal(extra.phases.start, "not the doors this phase must have");
  // More than the least is fine, when it is noted: a second code in the reopened app is known like the first.
  const more = await run((recs, results) => { rec(recs, "reopen").codes = ["SECO-ND12"]; results.reopen = counted(rec(recs, "reopen")); });
  assert.equal(more.known, true);
  assert.ok(Object.values(more.secrets).includes("SECO-ND12"));
});

test("a phase that ended early, wrote no result, or could not ask the cookie jar does not fit, though its first, empty record is there", async () => {
  const empty = (phase: string): Rec => ({ phase, codes: [], doors: [], paths: [], sessions: [], jarAsked: false, missedWhileSignedIn: false, seenOn: 0 });
  const notKnown = async (what: string, change: Parameters<typeof run>[0], ran = RAN, marker = true): Promise<Phases> => { const got = await run(change, ran, marker); assert.equal(got.known, false, what); return got; };
  // The reopened app gave up before its browser went on: its record is still the empty one it began with.
  await notKnown("reopen gave up early, with no result", (recs, results) => { recs.reopen = empty("reopen"); delete results.reopen; });
  await notKnown("reopen gave up early, with the result a phase writes when it gives up", (recs, results) => { recs.reopen = empty("reopen"); results.reopen = { phase: "reopen", ok: false, checks: [], error: "it gave up" }; });
  await notKnown("reopen's result is not a result", (_recs, results) => { results.reopen = { ok: true, codesIssued: "0" }; });
  await notKnown("reopen wrote no result though its record is whole", (_recs, results) => { delete results.reopen; });
  await notKnown("start wrote no result though its record is whole", (_recs, results) => { results.start = { ok: false, error: "no result file" }; });
  // Counts that match at nothing: a signed-in dashboard whose cookie jar gave no session, noted as none and counted as none.
  const zero = await notKnown("start noted no session and counted none", (recs, results) => { rec(recs, "start").sessions = []; results.start = counted(rec(recs, "start")); });
  assert.equal(zero.phases.start, "fewer sessions than this phase must have");
  // A browser was seen on, and its door could not be read: nothing noted, nothing counted.
  await notKnown("reopen saw its browser on and noted neither secret nor path", (recs, results) => { const reopen = rec(recs, "reopen"); reopen.doors = []; reopen.paths = []; results.reopen = counted(reopen); });
  await notKnown("a door with its secret and without its path", (recs, results) => { rec(recs, "kill").paths = []; results.kill = { ok: false }; });
  await notKnown("the cookie jar could not be asked at the last look", recs => { rec(recs, "reopen").jarAsked = false; });
  await notKnown("the phase that is ended hard never asked the jar", recs => { rec(recs, "kill").jarAsked = false; });
  // A look that failed while the dashboard was signed in stays a miss: the last look was good, the session is in the
  // record, the counts are the record's, and the phase does not fit all the same. The reason names that look.
  const missed = await notKnown("a look failed while signed in, and a later one succeeded", recs => { rec(recs, "start").missedWhileSignedIn = true; });
  assert.equal(missed.phases.start, "a look into the cookie jar failed or gave no session while the dashboard was signed in");
  await notKnown("a record that does not say whether a look was missed", recs => { delete (rec(recs, "reopen") as Partial<Rec>).missedWhileSignedIn; });
  await notKnown("the phase that is ended hard left no marker that its browser was on", () => { /* the records are whole */ }, RAN, false);
  await notKnown("the count of a phase and its record differ", (_recs, results) => { results.reopen = { ...results.reopen, doorsNoted: 0 }; });
  await notKnown("a record that is not there", recs => { recs.kill = null; });
  await notKnown("a record that is no JSON", recs => { recs.start = "not a record"; });
  await notKnown("a record that is empty", recs => { recs.start = ""; });
  await notKnown("a record without one of its lists", recs => { delete (rec(recs, "kill") as Partial<Rec>).sessions; });
  await notKnown("a record under another phase's name: one file copied over another", recs => { recs.kill = recs.reopen!; });
  await notKnown("a door that has not a door's form", recs => { rec(recs, "kill").doors = ["short"]; });
  await notKnown("a code that has not a code's form", (recs, results) => { rec(recs, "start").codes = ["eight or more letters"]; results.start = counted(rec(recs, "start")); });
  await notKnown("a code that is no text", recs => { rec(recs, "start").codes = [12345678]; });
  await notKnown("a session that has not a session's form", recs => { rec(recs, "start").sessions = ["x"]; });
  await notKnown("a phase the table does not know", () => { /* nothing changed */ }, [...RAN, "another"]);
  await notKnown("the first start did not run", () => { /* nothing changed */ }, ["kill", "reopen"]);
  await notKnown("no phase ran at all", () => { /* nothing changed */ }, []);
  // Even when not all are known, every whole record's secrets are still handed on, for the search of the result's text.
  const partly = await notKnown("reopen's record is gone", recs => { recs.reopen = null; });
  assert.ok(Object.values(partly.secrets).includes(DOOR_OF_KILL) && !Object.values(partly.secrets).includes(DOOR_OF_REOPEN));
});

test("only files whose own bytes are clean reach the upload folder: a log with the first phase's door stays out", async () => {
  const { publish, listed } = await load();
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
    const known = await run();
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
