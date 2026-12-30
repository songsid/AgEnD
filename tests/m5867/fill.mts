/** M-5867: 90 days of the audit record through the recorder's own code, with a clock that runs ahead. Args: <repo> <out> <events a day> <days> [big].
 *  "big": the proposed room, and no waiting for the disk until four days before the end; what is measured as "last" waits as always. */
import { chmodSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { batch, reached, hex, people, fleets } from "./events.mts";
const [repo, out, dayText, daysText, big] = process.argv.slice(2) as string[], PER_DAY = Number(dayText), DAYS = Number(daysText), DAY = 86_400_000, at = (p: string) => import(join(repo!, p));
const { HubAuditRecord, RECORDER_ROOM } = await at("src/hub/audit/recorder/store.ts"), options = big === "big" ? { room: { ...RECORDER_ROOM, rows: { ...RECORDER_ROOM.rows, activity: 16_000_000, access: 4_000_000 } } } : {}, { default: Database } = await import(join(repo!, "node_modules/better-sqlite3/lib/index.js"));
const path = join(out!, "record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
const q = (list: number[], p: number) => { const s = [...list].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 100) / 100 : null; };
const took = (ms: number[]) => ({ n: ms.length, p50: q(ms, 0.5), p95: q(ms, 0.95), p99: q(ms, 0.99), max: q(ms, 1) });
const START = Date.UTC(2026, 0, 1); let clock = START, n = 0;
let record = new HubAuditRecord(path, () => clock, options); const commit: Record<string, number[]> = {}, sizes: any[] = [], cpu = process.cpuUsage(), t0 = performance.now();
const kept = { steps: [] as number[], wal: 0 }; const wal = () => existsSync(`${path}-wal`) ? statSync(`${path}-wal`).size : 0;
function clean() { for (;;) { const t = performance.now(), a = record.keep(++n, 90); kept.steps.push(performance.now() - t); kept.wal = Math.max(kept.wal, wal()); if (a.t !== "kept") throw Error(JSON.stringify(a)); if (!a.more) return a; } }
let last: any; const BATCH = 128, between = DAY / (PER_DAY / BATCH);
const synced = (record as any).db.pragma("synchronous", { simple: true }); if (big === "big") (record as any).db.pragma("synchronous = OFF");
for (let day = 0; day < DAYS; day++) {
  if (big === "big" && day === DAYS - 4) { (record as any).db.pragma("wal_checkpoint(TRUNCATE)"); (record as any).db.pragma(`synchronous = ${synced}`); console.log(`day ${day}: synchronous ${(record as any).db.pragma("synchronous", { simple: true })} again after ${Math.round((performance.now() - t0) / 1000)} s`); }
  const list = commit[day < 3 ? "first" : day >= DAYS - 3 ? "last" : "between"] ??= []; let hour = 0;
  for (let k = 0; k * BATCH < PER_DAY; k++) {
    if (k % 20 === 0) await new Promise(setImmediate); // the native side frees statements between turns, as in the recorder, which has one for each batch
    clock = START + day * DAY + Math.floor(k * between) + 1_000; const message = batch(++n, clock);
    const t = performance.now(), a = record.accept(message); list.push(performance.now() - t); if (a.t !== "ack" || a.out.length) throw Error(`day ${day}: ${JSON.stringify(a)}`);
    if (Math.floor((clock - START) / 3_600_000) !== hour) { hour = Math.floor((clock - START) / 3_600_000); last = clean(); }
  }
  if (day % 2 === 1 || day === DAYS - 1) { const m = process.memoryUsage(); if (m.rss > 2 ** 31) throw Error(`day ${day + 1}: this process has ${Math.round(m.rss / 2 ** 20)} MB; the PC is shared`); sizes.push({ day: day + 1, rss: Math.round(m.rss / 2 ** 20), heap: Math.round(m.heapUsed / 2 ** 20), shared: Number((/RssFile:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8")) ?? [0, 0])[1]) >> 10, file: statSync(path).size, wal: wal() }); console.log(`day ${day + 1} ${(statSync(path).size / 2 ** 30).toFixed(2)} GiB, memory ${JSON.stringify(sizes.at(-1))}, ${Math.round((performance.now() - t0) / 1000)} s`); }
}
const fillCpu = process.cpuUsage(cpu), result: any = { PER_DAY, DAYS, events: reached(), fillSeconds: (performance.now() - t0) / 1000, cpuMicrosPerEvent: (fillCpu.user + fillCpu.system) / reached(), commit: Object.fromEntries(Object.entries(commit).map(([k, v]) => [k, took(v)])), sizes, clean: { ...took(kept.steps), wal: kept.wal, last } };
record.close(); const starts: number[] = []; for (let i = 0; i < 5; i++) { const t = performance.now(); record = new HubAuditRecord(path, () => clock, options); record.ready(); starts.push(performance.now() - t); if (i < 4) record.close(); } result.start = took(starts);
const none = { class: null, action: null, result: null, person: null, target: null, fleet: null, operation: null }, whole = { ...none, from: clock - 31 * DAY, to: clock };
const ask = (filter: any, pages: number) => { const ms: number[] = []; let after: any = null, high: number | null = null, rows = 0, more = true; for (let i = 0; i < pages && more; i++) { const t = performance.now(), a: any = record.find({ t: "find", n: ++n, filter, high, after, addresses: false }); ms.push(performance.now() - t); if (a.t !== "found") throw Error(JSON.stringify(a)); high = a.high; after = a.after; rows += a.rows.length; more = !!after; } return { ...took(ms), rows, ended: !more }; };
result.find = { newest: ask(whole, 200), action: ask({ ...whole, action: "grant.created" }, 200), rarePerson: ask({ ...whole, person: people.at(-1) }, 200), busyPerson: ask({ ...whole, person: people[0] }, 200), operation: ask({ ...whole, operation: hex(`op ${reached() - 500_000}`) }, 5),
  "nothing there": ask({ ...whole, action: "team.deleted" }, 400), fleet: ask({ ...whole, fleet: fleets[0] }, 200) };
record.close();
result.rssAfterFinds = Math.round(process.memoryUsage.rss() / 2 ** 20);
const db = new Database(path, { readonly: true }); result.events = db.prepare("SELECT count(*) n, min(id) first, max(id) last FROM audit_events").get(); result.page = db.pragma("page_size", { simple: true }); result.free = db.pragma("freelist_count", { simple: true });
try { result.parts = db.prepare("SELECT name, sum(pgsize) bytes FROM dbstat GROUP BY name ORDER BY bytes DESC").all(); } catch (error) { result.parts = String(error); } db.close();
result.bytesPerEvent = statSync(path).size / result.events.n; result.rssMb = Math.round(process.memoryUsage.rss() / 2 ** 20);
writeFileSync(join(out!, "fill.json"), JSON.stringify(result, null, 1)); console.log(`RESULT ${JSON.stringify(result)}`);
