import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The Windows run's own rule (a plain .mjs beside the run), loaded from where it is kept.
const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "e2e", "outside-names.mjs");
interface Rule { madeByTheMachine(entry: { where: string; name: string; created: string }, taskLines: string[]): string | null }
const load = async (): Promise<Rule> => await import(pathToFileURL(file).href) as Rule;

/** One line of the scheduled tasks' list, as GitHub's Windows machine printed it in the run that showed the cause. */
const task = (name: string, lastRun: string, runs: string): string =>
  `"runnervm","${name}","12/24/2026 12:09:45 AM","Ready","Interactive only","${lastRun}","0","Mozilla","${runs}","N/A","The Default Browser Agent task checks when the default changes","Enabled"`;
const FIREFOX = task("\\Mozilla\\Firefox Default Browser Agent 308046B0AF4A39CB", "12/23/2026 5:43:32 AM", "C:\\Program Files\\Mozilla Firefox\\default-browser-agent.exe do-task");
/** The same moment as the run recorded a folder's creation: a time with its zone, whatever zone this test runs in. */
const at = (lastRun: string, seconds: number): string => new Date(Date.parse(lastRun) + seconds * 1000).toISOString();

test("a Mozilla folder in an application-data folder is the machine's own only when a Firefox task of the same run ran as it was made", async () => {
  const { madeByTheMachine } = await load();
  const made = at("12/23/2026 5:43:32 AM", 2.98);        // as in the run: the task at :32, the folders at :34.98
  for (const where of ["appData", "localAppData"]) assert.match(String(madeByTheMachine({ where, name: "Mozilla", created: made }, ["", FIREFOX])), /Firefox Default Browser Agent.*last run 12\/23\/2026 5:43:32 AM/, where);

  // Without that showing it is not known, and the run fails as before.
  assert.equal(madeByTheMachine({ where: "appData", name: "Mozilla", created: made }, []), null, "no task listed");
  assert.equal(madeByTheMachine({ where: "appData", name: "Mozilla", created: made }, [task("\\Microsoft\\Windows\\Defrag\\ScheduledDefrag", "12/23/2026 5:43:32 AM", "defrag.exe")]), null, "a task that is not Firefox's");
  assert.equal(madeByTheMachine({ where: "appData", name: "Mozilla", created: made }, [task("\\Mozilla\\Firefox Default Browser Agent", "N/A", "default-browser-agent.exe")]), null, "a task that never ran");
  assert.equal(madeByTheMachine({ where: "appData", name: "Mozilla", created: "" }, [FIREFOX]), null, "a folder whose creation time could not be read");
  // The window: at most a minute before the task's recorded run, at most five minutes after it.
  assert.ok(madeByTheMachine({ where: "appData", name: "Mozilla", created: at("12/23/2026 5:43:32 AM", -60) }, [FIREFOX]) !== null);
  assert.ok(madeByTheMachine({ where: "appData", name: "Mozilla", created: at("12/23/2026 5:43:32 AM", 300) }, [FIREFOX]) !== null);
  assert.equal(madeByTheMachine({ where: "appData", name: "Mozilla", created: at("12/23/2026 5:43:32 AM", -61) }, [FIREFOX]), null, "made before the task ran");
  assert.equal(madeByTheMachine({ where: "appData", name: "Mozilla", created: at("12/23/2026 5:43:32 AM", 301) }, [FIREFOX]), null, "made long after it");
  // Only that name, and only in those two places.
  assert.equal(madeByTheMachine({ where: "profile", name: "Mozilla", created: made }, [FIREFOX]), null, "in the profile folder");
  assert.equal(madeByTheMachine({ where: "temp", name: "Mozilla", created: made }, [FIREFOX]), null, "in the temp folder");
  for (const name of ["mozilla", "Mozilla Firefox", "Firefox", "AgEnD", ".claude"]) assert.equal(madeByTheMachine({ where: "appData", name, created: made }, [FIREFOX]), null, name);
});
