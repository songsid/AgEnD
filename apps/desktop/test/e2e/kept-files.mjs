// What the Windows run keeps, and what of it may be uploaded (S-481, windows-run.mjs), as functions of their own, so
// that they can be tried on made-up secrets and files (test/unit/kept-files.test.ts).
//
// The rule: a kept file is uploaded only when it was read, and those bytes hold none of the secrets and no sign-in
// address. That says something only when every secret is known. So each phase of the app's test keeps its own record
// of the codes, door secrets, door paths and session values it made or saw (win-harness.ts), and before anything is uploaded
// every phase that ran must have a record that is whole and fits what the phase says it issued.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { holdsSignInAddress } from "./sign-in-run-checks.mjs";

/** Every file under a folder. It throws when a folder cannot be listed: "could not look" is not "nothing there". */
export const listed = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? listed(join(dir, entry.name)) : [join(dir, entry.name)]));

/** The labels of the secrets in `among` that `bytes` hold, as UTF-8 or as UTF-16. */
export const secretsIn = (bytes, among) => Object.entries(among).filter(([, secret]) => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le"))).map(([label]) => label);

const FORMS = { codes: /^.{8,}$/, doors: /^[A-Za-z0-9_-]{43}$/, paths: /^[0-9a-f]{32}$/, sessions: /^[0-9a-f]{64}$/ };
/** A record with its four lists, every entry a text of its kind's form, and a path for every door: a door without its path is half known. */
const whole = record => record !== null && typeof record === "object" && Object.entries(FORMS).every(([kind, form]) => Array.isArray(record[kind]) && record[kind].every(entry => typeof entry === "string" && form.test(entry)))
  && record.paths.length === record.doors.length;

/**
 * The secrets of the phases that ran, and whether they are all known.
 * `ran`: the phases that were started. `read(phase)`: the text of that phase's record; it may throw. `resultOf(phase)`:
 * that phase's result. `killNoted`: the phase that is ended hard said that its browser was on.
 * A phase is known when its record is there, is whole, names that phase, and holds as many codes, doors, paths and
 * sessions as the phase's result says it issued. The phase that is ended hard writes no result; its record must hold a door
 * when it said its browser was on. Returns `{ known, phases, secrets, sessions, codes }`: `secrets` (codes, each also
 * without its dash, doors and their paths) and `sessions` by label, from every whole record, whether or not all are known.
 */
export function secretsOfPhases(ran, read, resultOf, killNoted) {
  const secrets = {}, sessions = {}, phases = {};
  let codes = 0;
  for (const phase of ran) {
    let record = null;
    try { record = JSON.parse(read(phase)); } catch { /* not there, or not a record: not known */ }
    if (!whole(record) || record.phase !== phase) { phases[phase] = false; continue; }
    record.codes.forEach((code, index) => { secrets[`sign-in code ${index + 1} of ${phase}`] = code; secrets[`sign-in code ${index + 1} of ${phase}, without its dash`] = code.replace("-", ""); });
    record.doors.forEach((secret, index) => { secrets[`the secret of agent browser ${index + 1}'s door in ${phase}`] = secret; });
    record.paths.forEach((path, index) => { secrets[`the path of agent browser ${index + 1}'s door in ${phase}`] = path; });
    record.sessions.forEach((value, index) => { sessions[`the dashboard's session ${index + 1} in ${phase}`] = value; });
    codes += record.codes.length;
    const said = resultOf(phase);
    phases[phase] = Number.isInteger(said?.codesIssued)
      ? said.codesIssued === record.codes.length && said.doorsNoted === record.doors.length && said.pathsNoted === record.paths.length && said.sessionsNoted === record.sessions.length
      : phase !== "kill" || !killNoted || record.doors.length >= 1;
  }
  return { known: ran.length > 0 && ran.every(phase => phases[phase] === true), phases, secrets, sessions, codes };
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
