// What the Windows run keeps, and what of it may be uploaded (S-481, windows-run.mjs), as functions of their own, so
// that they can be tried on made-up secrets and files (test/unit/kept-files.test.ts).
//
// The rule: a kept file is uploaded only when it was read, and those bytes hold none of the secrets and no sign-in
// address. That says something only when every secret is known. So each phase of the app's test keeps its own record
// of the codes, door secrets, door paths and session values it made or saw (win-harness.ts), and before anything is uploaded
// every phase that ran must have a record that fits, exactly, what that phase must have noted (`mustHaveNoted`).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { holdsSignInAddress } from "./sign-in-run-checks.mjs";

/** Every file under a folder. It throws when a folder cannot be listed: "could not look" is not "nothing there". */
export const listed = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? listed(join(dir, entry.name)) : [join(dir, entry.name)]));

/** The labels of the secrets in `among` that `bytes` hold, as UTF-8 or as UTF-16. */
export const secretsIn = (bytes, among) => Object.entries(among).filter(([, secret]) => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le"))).map(([label]) => label);

// A code has the form the app itself asks of one (apps/desktop/src/local-runtime.ts, where the fleet's answer is read).
const FORMS = { codes: /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/, doors: /^[A-Za-z0-9_-]{43}$/, paths: /^[0-9a-f]{32}$/, sessions: /^[0-9a-f]{64}$/ };
/**
 * A record with its four lists, every entry a text of its kind's form, and for every browser that was seen on both
 * its secret and its path: a door that is half known, or a browser seen on with nothing noted, is no whole record.
 */
const whole = record => record !== null && typeof record === "object" && Object.entries(FORMS).every(([kind, form]) => Array.isArray(record[kind]) && record[kind].every(entry => typeof entry === "string" && form.test(entry)))
  && Number.isInteger(record.seenOn) && record.doors.length === record.seenOn && record.paths.length === record.seenOn;

/**
 * What each phase of the app's test MUST have noted, written down once. Everything that does not fit its row exactly
 * is "not known": the rule does not ask what could be missing, it says what has to be there.
 *   codes, sessions: at least so many. doors: exactly none where the row says 0, otherwise at least so many (each
 *   with its path, which `whole` asks). `endedHard`: this phase is ended by the runner and writes no result; it must
 *   have left its marker that its browser was on. Every other phase must have ended by itself and counted.
 * The numbers: the first start signs the dashboard in with one code, which gives one session, and turns no browser
 * on. The phase that is ended hard turns one browser on; it does not wait for the dashboard, so it needs no session,
 * but its jar must have been asked. The reopened app has the session that was kept, needs no code, and turns one
 * browser on. Without the agents' browsers there is no phase that is ended hard, and no door anywhere.
 */
export const mustHaveNoted = agentBrowser => (agentBrowser
  ? { start: { codes: 1, sessions: 1, doors: 0 }, kill: { codes: 0, sessions: 0, doors: 1, endedHard: true }, reopen: { codes: 0, sessions: 1, doors: 1 } }
  : { start: { codes: 1, sessions: 1, doors: 0 }, reopen: { codes: 0, sessions: 1, doors: 0 } });

/** Why a phase's record does not fit its row, in fixed words, or "" when it fits. `said`: the phase's own result. `marker`: the ended phase said its browser was on. */
function misfit(record, phase, row, said, marker) {
  if (row === undefined) return "a phase the table does not know";
  if (!whole(record) || record.phase !== phase) return "no record that is whole and names this phase";
  if (record.jarAsked !== true) return "the dashboard's cookie jar could not be asked at the last look";
  if (record.missedWhileSignedIn !== false) return "a look into the cookie jar failed or gave no session while the dashboard was signed in";
  if (record.codes.length < row.codes) return "fewer sign-in codes than this phase must have";
  if (record.sessions.length < row.sessions) return "fewer sessions than this phase must have";
  if (row.doors === 0 ? record.doors.length !== 0 : record.doors.length < row.doors) return "not the doors this phase must have";
  if (row.endedHard === true) return marker ? "" : "the phase that is ended hard left no marker that its browser was on";
  // A second check, which decides nothing alone: the phase ended by itself, counted, and its counts are the record's.
  const counted = Number.isInteger(said?.codesIssued) && said.codesIssued === record.codes.length && said.doorsNoted === record.doors.length && said.pathsNoted === record.paths.length && said.sessionsNoted === record.sessions.length;
  return counted ? "" : "the phase did not end with counts that are the record's";
}

/**
 * The secrets of the phases that ran, and whether they are all known.
 * `ran`: the phases that were started. `read(phase)`: the text of that phase's record; it may throw. `resultOf(phase)`:
 * that phase's result. `marker`: the phase that is ended hard said that its browser was on. `must`: the table.
 * Returns `{ known, phases, secrets, sessions, codes }`. `phases` says for each "known" or why not. `secrets` (codes,
 * each also without its dash, doors and their paths) and `sessions`, by label, come from every whole record, whether
 * or not all are known: the result's text is searched for them in either case.
 */
export function secretsOfPhases(ran, read, resultOf, marker, must) {
  const secrets = {}, sessions = {}, phases = {};
  let codes = 0;
  for (const phase of ran) {
    let record = null;
    try { record = JSON.parse(read(phase)); } catch { /* not there, or not a record */ }
    phases[phase] = misfit(record, phase, must[phase], resultOf(phase), marker) || "known";
    if (!whole(record)) continue;
    record.codes.forEach((code, index) => { secrets[`sign-in code ${index + 1} of ${phase}`] = code; secrets[`sign-in code ${index + 1} of ${phase}, without its dash`] = code.replace("-", ""); });
    record.doors.forEach((secret, index) => { secrets[`the secret of agent browser ${index + 1}'s door in ${phase}`] = secret; });
    record.paths.forEach((path, index) => { secrets[`the path of agent browser ${index + 1}'s door in ${phase}`] = path; });
    record.sessions.forEach((value, index) => { sessions[`the dashboard's session ${index + 1} in ${phase}`] = value; });
    codes += record.codes.length;
  }
  return { known: ran.includes("start") && ran.every(phase => phases[phase] === "known"), phases, secrets, sessions, codes };
}

/**
 * Copies what was kept in `from` into the upload folder `to`: each file is read once, those bytes are searched for
 * `secrets` and for a sign-in address, and only clean bytes are written. A folder that cannot be listed, a file that
 * cannot be read or written, and a file with a hit are hits, and are not uploaded. Returns `{ hits, copied }`.
 */
export function publish(from, to, secrets) {
  const hits = [];
  let files, copied = 0;
  try { files = listed(from); } catch { return { hits: [{ file: "<kept>", labels: ["what was kept could not be listed, so nothing of it is uploaded"] }], copied }; }
  for (const file of files) {
    const name = file.slice(from.length + 1);
    try {
      const bytes = readFileSync(file), labels = [...secretsIn(bytes, secrets), ...(holdsSignInAddress(bytes) ? ["a sign-in address, or a value of one"] : [])];
      if (labels.length > 0) { hits.push({ file: name, labels }); continue; }
      mkdirSync(dirname(join(to, name)), { recursive: true });
      writeFileSync(join(to, name), bytes);
      copied += 1;
    } catch { hits.push({ file: name, labels: ["could not be read or copied, so it is not uploaded"] }); }
  }
  return { hits, copied };
}

/**
 * The run's result as text. When the secrets are not all known, no detail of any check can be shown to be clean, the
 * details that came from a phase's own result least of all: then it holds the checks' names and yes or no, and nothing else.
 */
export function resultTextOf(known, exit, checks, failed) {
  return known ? JSON.stringify({ ok: exit === 0, total: checks.length, failed, checks }, null, 2)
    : JSON.stringify({ ok: false, total: checks.length, note: "the secrets to look for were not all known, so nothing that was kept is uploaded and no details are given here", failed, checks: checks.map(entry => ({ name: entry.name, ok: entry.ok })) }, null, 2);
}
