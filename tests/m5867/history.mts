/** M-5867: 200,000 events of the last 20 hours in a Hub's record, before the Hub starts. Args: <repo> <home>. */
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { batch } from "./events.mts";
const [repo, home] = process.argv.slice(2) as [string, string], { default: Database } = await import(join(repo, "node_modules/better-sqlite3/lib/index.js")), { HubAuditRecord } = await import(join(repo, "src/hub/audit/recorder/store.ts"));
mkdirSync(join(home, "hub/audit"), { recursive: true, mode: 0o700 }); const path = join(home, "hub/audit/record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
let clock = 0; const record = new HubAuditRecord(path, () => clock), from = Date.now() - 20 * 3_600_000;
for (let i = 0; i < 1_560; i++) { clock = from + i * 45_000; const a = record.accept(batch(i + 1, clock)); if (a.t !== "ack") throw Error(JSON.stringify(a)); }
record.close();
