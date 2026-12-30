/** M-5867: 90 days of the audit record through the recorder's own code, with a clock that runs ahead. Args: <repo> <out> <events a day> <days>. */
import { chmodSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
const [repo, out, dayText, daysText] = process.argv.slice(2) as string[], PER_DAY = Number(dayText), DAYS = Number(daysText), DAY = 86_400_000, at = (p: string) => import(join(repo!, p));
const { HubAuditRecord } = await at("src/hub/audit/recorder/store.ts"), { default: Database } = await import(join(repo!, "node_modules/better-sqlite3/lib/index.js"));
const path = join(out!, "record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
let seed = 5867; const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const hex = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32), uuid = (text: string) => { const h = hex(text); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`; };
const people = Array.from({ length: 1_000 }, (_, i) => hex(`person ${i}`)), rooms = Array.from({ length: 200 }, (_, i) => uuid(`room ${i}`)), fleets = Array.from({ length: 50 }, (_, i) => uuid(`fleet ${i}`)), generation = uuid("generation");
const q = (list: number[], p: number) => { const s = [...list].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 100) / 100 : null; };
const took = (ms: number[]) => ({ n: ms.length, p50: q(ms, 0.5), p95: q(ms, 0.95), p99: q(ms, 0.99), max: q(ms, 1) });
const START = Date.UTC(2026, 0, 1); let clock = START, sequence = 0, n = 0;
const event = () => { const r = random(), who = people[Math.floor(random() ** 2 * people.length)]!, base = { sequence: ++sequence, at: clock - Math.floor(random() * 900), result: "completed", reason: null, actorKind: "person", actor: who, targetKind: null, target: null, room: null, fleet: null, operation: hex(`op ${sequence}`), flow: null, affected: 1, last: null, network: null };
  return r < 0.75 ? { ...base, class: "activity", action: "room.message", room: rooms[Math.floor(random() * rooms.length)], flow: hex(`flow ${sequence}`) } : r < 0.85 ? { ...base, class: "access", action: "session.signed-in" }
    : r < 0.95 ? { ...base, class: "admin", action: "grant.created", targetKind: "person", target: people[Math.floor(random() * people.length)], fleet: fleets[Math.floor(random() * fleets.length)] } : { ...base, class: "admin", action: "room.creators" }; };
let record = new HubAuditRecord(path, () => clock); const commit: Record<string, number[]> = {}, sizes: any[] = [], cpu = process.cpuUsage(), t0 = performance.now();
const kept = { steps: [] as number[], wal: 0 }; const wal = () => existsSync(`${path}-wal`) ? statSync(`${path}-wal`).size : 0;
function clean() { for (;;) { const t = performance.now(), a = record.keep(++n, 90); kept.steps.push(performance.now() - t); kept.wal = Math.max(kept.wal, wal()); if (a.t !== "kept") throw Error(JSON.stringify(a)); if (!a.more) return a; } }
let last: any; const BATCH = 128, between = DAY / (PER_DAY / BATCH);
for (let day = 0; day < DAYS; day++) {
  const list = commit[day < 3 ? "first" : day >= DAYS - 3 ? "last" : "between"] ??= []; let hour = 0;
  for (let k = 0; k * BATCH < PER_DAY; k++) {
    clock = START + day * DAY + Math.floor(k * between) + 1_000; const events = Array.from({ length: BATCH }, event), from = events[0]!.sequence - 1, message = { t: "batch", n: ++n, source: "chain", whole: null, generation, fresh: from === 0, from, to: sequence, mark: null, events, addresses: [], gaps: [] };
    const t = performance.now(), a = record.accept(message); list.push(performance.now() - t); if (a.t !== "ack" || a.out.length) throw Error(`day ${day}: ${JSON.stringify(a)}`);
    if (Math.floor((clock - START) / 3_600_000) !== hour) { hour = Math.floor((clock - START) / 3_600_000); last = clean(); }
  }
  if (day % 10 === 9 || day === DAYS - 1) { sizes.push({ day: day + 1, file: statSync(path).size, wal: wal() }); console.log(`day ${day + 1} ${(statSync(path).size / 2 ** 30).toFixed(2)} GiB, ${Math.round((performance.now() - t0) / 1000)} s`); }
}
const fillCpu = process.cpuUsage(cpu), result: any = { PER_DAY, DAYS, events: sequence, fillSeconds: (performance.now() - t0) / 1000, cpuMicrosPerEvent: (fillCpu.user + fillCpu.system) / sequence, commit: Object.fromEntries(Object.entries(commit).map(([k, v]) => [k, took(v)])), sizes, clean: { ...took(kept.steps), wal: kept.wal, last } };
record.close(); const starts: number[] = []; for (let i = 0; i < 5; i++) { const t = performance.now(); record = new HubAuditRecord(path, () => clock); record.ready(); starts.push(performance.now() - t); if (i < 4) record.close(); } result.start = took(starts);
const none = { class: null, action: null, result: null, person: null, target: null, fleet: null, operation: null }, whole = { ...none, from: clock - 31 * DAY, to: clock };
const ask = (filter: any, pages: number) => { const ms: number[] = []; let after: any = null, high: number | null = null, rows = 0, more = true; for (let i = 0; i < pages && more; i++) { const t = performance.now(), a: any = record.find({ t: "find", n: ++n, filter, high, after, addresses: false }); ms.push(performance.now() - t); if (a.t !== "found") throw Error(JSON.stringify(a)); high = a.high; after = a.after; rows += a.rows.length; more = !!after; } return { ...took(ms), rows, ended: !more }; };
result.find = { newest: ask(whole, 200), action: ask({ ...whole, action: "grant.created" }, 200), rarePerson: ask({ ...whole, person: people.at(-1) }, 200), busyPerson: ask({ ...whole, person: people[0] }, 200), operation: ask({ ...whole, operation: hex(`op ${sequence - 500_000}`) }, 5),
  "nothing there": ask({ ...whole, action: "team.deleted" }, 400), fleet: ask({ ...whole, fleet: fleets[0] }, 200) };
record.close();
const db = new Database(path, { readonly: true }); result.events = db.prepare("SELECT count(*) n, min(id) first, max(id) last FROM audit_events").get(); result.page = db.pragma("page_size", { simple: true }); result.free = db.pragma("freelist_count", { simple: true });
try { result.parts = db.prepare("SELECT name, sum(pgsize) bytes FROM dbstat GROUP BY name ORDER BY bytes DESC").all(); } catch (error) { result.parts = String(error); } db.close();
result.bytesPerEvent = statSync(path).size / result.events.n; result.rssMb = Math.round(process.memoryUsage.rss() / 2 ** 20);
writeFileSync(join(out!, "fill.json"), JSON.stringify(result, null, 1)); console.log(`RESULT ${JSON.stringify(result)}`);
