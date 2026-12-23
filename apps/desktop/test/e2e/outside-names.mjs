// A name that appeared outside the test folder during the Windows run: is it known to be the machine's own doing?
//
// One case only, and only when the same run shows it. GitHub's Windows machine has Firefox installed, and Firefox keeps
// a scheduled task of its own ("Firefox Default Browser Agent"). When that task runs, a folder "Mozilla" with "Firefox"
// in it appears in both application-data folders. The fifth run of the app's Windows check showed the two together:
// the task's last run at 05:43:32, both folders created at 05:43:34. Nothing of ours starts Firefox.
//
// So: a folder "Mozilla" in one of the two application-data folders is the machine's own if, among the scheduled tasks
// listed in this run, one that names Mozilla or Firefox last ran at most five minutes before the folder was created
// and at most one minute after it. Every other name, the same name in another place, a folder with no creation time,
// and a "Mozilla" with no such task near it are not known, and fail the run as before.

/** The fields of one line of `schtasks /query /v /fo csv`. */
const fieldsOf = line => [...String(line).matchAll(/"((?:[^"]|"")*)"/g)].map(found => found[1]);

/**
 * `entry`: `{ where, name, created }` as the run records it (`where` is "profile", "appData", "localAppData" or "temp";
 * `created` an ISO time, or "" when it could not be read). `taskLines`: the lines of the scheduled tasks' list.
 * Returns the task and its last run, as the reason, or null.
 */
export function madeByTheMachine(entry, taskLines) {
  if (entry.name !== "Mozilla" || (entry.where !== "appData" && entry.where !== "localAppData") || !entry.created) return null;
  const created = Date.parse(entry.created);
  if (Number.isNaN(created)) return null;
  for (const line of taskLines) {
    // Field 1 is the task's name, 5 its last run, 8 what it runs.
    const fields = fieldsOf(line), lastRun = Date.parse(fields[5] ?? "");
    if (!/mozilla|firefox/i.test(`${fields[1] ?? ""} ${fields[8] ?? ""}`) || Number.isNaN(lastRun)) continue;
    if (created >= lastRun - 60_000 && created <= lastRun + 300_000) return `${fields[1]}, last run ${fields[5]}`;
  }
  return null;
}
