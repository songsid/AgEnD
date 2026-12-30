/**
 * M-5867: what the audit recorder costs. Four Hubs take turns under the same requests: off, off again (how much this computer
 * itself varies), on, and on with an export. Args: <repo> <out> <events/s> <seconds a block> <rounds> <core for the Hubs> [seconds twice peak].
 * A request counts from when it was due, so that a Hub that stalls is seen in all requests that waited.
 */
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { open, personId, type Hub } from "./hubs.mts";
const [repo, out, perSecond, seconds, roundsText, core, soakText = "0"] = process.argv.slice(2) as string[], RATE = Number(perSecond), BLOCK = Number(seconds) * 1000, ROUNDS = Number(roundsText), SOAK = Number(soakText) * 1000;
const PEOPLE = 600, ROOMS = 20, { default: Database } = await import(join(repo!, "node_modules/better-sqlite3/lib/index.js"));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms)), load = () => Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]);
let seed = 5867; const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const NAMES = ["off", "off2", "on", "export"] as const; type Name = typeof NAMES[number];
type Kind = "message" | "signin" | "refused" | "admin" | "read";
/** Of what makes an event: 75 % messages, 10 % sign-ins, 10 % refused, 5 % settings. As many page reads on top. */
const pick = (): Kind => { const r = random() * 2; return r >= 1 ? "read" : r < 0.75 ? "message" : r < 0.85 ? "signin" : r < 0.95 ? "refused" : "admin"; };
const WANT: Record<Kind, number> = { message: 200, signin: 200, refused: 403, admin: 200, read: 200 };
function act(hub: Hub, kind: Kind, n: number) {
  const k = n % 40, user = hub.users[k], room = hub.rooms[k % ROOMS];
  switch (kind) {
    case "message": return hub.call(user, "POST", `/hub/v1/rooms/${room}/messages`, { text: `Message ${n} ${"x".repeat(80)}`, mentions: [], idempotencyKey: randomUUID() });
    case "signin": { const login = `user${40 + hub.turn++ % (PEOPLE - 40)}`; return hub.call(null, "POST", "/hub/v1/session", { login, password: `test-${login}` }); }
    case "refused": return hub.call(null, "POST", "/hub/v1/session", { login: `stranger${n}`, password: "SECRET-MARKER-password" });
    case "admin": return hub.call(hub.admin, "PUT", "/hub/v1/admin/rooms/creators", { people: [`corp/${personId(hub.code++ % 40)}`], teams: [] });
    case "read": return hub.call(user, "GET", `/hub/v1/rooms/${room}/messages`);
  }
}
interface Shot { kind: Kind; ms: number; status: number }
async function block(hub: Hub, plan: { due: number; kind: Kind; n: number }[]): Promise<Shot[]> {
  const start = performance.now() + 50, shots: Shot[] = [], open: Promise<void>[] = [];
  for (const p of plan) {
    const wait = start + p.due - performance.now(); if (wait > 0) await sleep(wait);
    open.push(act(hub, p.kind, p.n).then(r => { shots.push({ kind: p.kind, ms: performance.now() - start - p.due, status: r.status }); }, () => { shots.push({ kind: p.kind, ms: performance.now() - start - p.due, status: 0 }); }));
  }
  await Promise.all(open); return shots;
}
let n = 0;
const planOf = (rate: number, ms: number) => { const plan: { due: number; kind: Kind; n: number }[] = []; for (let t = 0; t < ms;) { t += -Math.log(1 - random()) * 1000 / (rate * 2); if (t < ms) plan.push({ due: t, kind: pick(), n: n++ }); } return plan; };
const q = (sorted: ArrayLike<number>, p: number): number => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : NaN;
const hubs = {} as Record<Name, Hub>; for (const name of NAMES) hubs[name] = await open({ repo: repo!, out: out!, core: core!, name, mode: name === "off2" ? "off" : name, people: PEOPLE, rooms: ROOMS });
console.log(`ready, load ${load()}`);
const rows: any[] = [], wrong: Record<string, number> = {};
async function run(hub: Hub, round: number, plan: ReturnType<typeof planOf>, keep: boolean) {
  let exported: any = null;
  if (hub.name === "export" && keep) { const now = Date.now(); exported = await hub.call(hub.admin, "POST", "/hub/v1/audit/record/export", { from: now - 86_400_000, to: now }); if (exported.status !== 200) wrong[`export start ${exported.status}`] = 1; }
  const before = await hub.ask("stats"), l = load(), shots = await block(hub, plan), after = await hub.ask("stats"), file = exported ? (await hub.call(hub.admin, "GET", "/hub/v1/audit/record/export")).json : null, stop = file?.state === "running" ? (await hub.call(hub.admin, "POST", `/hub/v1/audit/record/export/${file.id}/cancel`, {})).status : 200, s = (after.t - before.t) / 1000;
  if (stop !== 200) wrong[`export stop ${stop}`] = 1;   // or it would go on in the next Hub's turn
  for (const x of shots) if (x.status !== WANT[x.kind]) { const key = `${hub.name} ${x.kind} ${x.status}`; wrong[key] = (wrong[key] ?? 0) + 1; }
  const row = { round, name: hub.name, load: l, n: shots.length, hubCpu: (after.hub.cpuMs - before.hub.cpuMs) / s / 10, recorderCpu: after.recorder && before.recorder ? (after.recorder.cpuMs - before.recorder.cpuMs) / s / 10 : null,
    hubKBs: (after.hub.written - before.hub.written) / s / 1024, recorderKBs: after.recorder && before.recorder ? (after.recorder.written - before.recorder.written) / s / 1024 : null, rss: [after.hub.rssMb, after.recorder?.rssMb ?? null], loop: after.loop, hubWal: after.hubWal, recordWal: after.recordWal, record: after.record, waiting: after.status?.waiting ?? null, export: file ? `${file.state} ${file.reason ?? file.rows}` : null };
  if (keep) rows.push({ ...row, shots: shots.map(x => [x.kind, Math.round(x.ms * 100) / 100]) });
  return row;
}
for (const name of NAMES) await run(hubs[name], -1, planOf(RATE, Math.min(BLOCK, 10_000)), false);   // warm
// Each round another order, so that each Hub is as often first as last; within a round all get the same requests.
const ORDER = [[0, 1, 3, 2], [1, 2, 0, 3], [2, 3, 1, 0], [3, 0, 2, 1]];
for (let r = 0; r < ROUNDS; r++) { const plan = planOf(RATE, BLOCK); for (const i of ORDER[r % 4]!) { const row = await run(hubs[NAMES[i]!], r, plan, true); console.log(`round ${r} ${row.name} load ${row.load} hub ${row.hubCpu.toFixed(1)}% recorder ${row.recorderCpu?.toFixed(1) ?? "-"}% loop p99 ${row.loop.p99.toFixed(1)} ms`); } }
const soak: any[] = [];
if (SOAK) { const hub = hubs.on, end = performance.now() + SOAK; while (performance.now() < end) { const row = await run(hub, -2, planOf(RATE * 2, 30_000), false); soak.push(row); console.log(`twice: load ${row.load} hub ${row.hubCpu.toFixed(1)}% recorder ${row.recorderCpu?.toFixed(1)}% waiting ${JSON.stringify(row.waiting)} wal ${row.recordWal}`); } }
const drained: Record<string, number | null> = {}; for (const name of ["on", "export"] as const) { const t = performance.now(); let empty = false; while (!empty && performance.now() - t < 60_000) { const w = (await hubs[name].ask("stats")).status?.waiting ?? {}; empty = Object.values(w).every((x: any) => !x?.rows); if (!empty) await sleep(250); } drained[name] = empty ? performance.now() - t : null; }
await sleep(12_000);   // the last ten seconds of refused attempts
const logs: Record<string, string[]> = {}, last: Record<string, any> = {}; for (const name of NAMES) { logs[name] = (await hubs[name].ask("logs")).logs; last[name] = await hubs[name].ask("end"); }
// ── What came out ──
const ofKind = (name: Name, kind: Kind | "all") => rows.filter(r => r.name === name).map(r => r.shots.filter((s: any) => kind === "all" || s[0] === kind).map((s: any) => s[1] as number));
const at = (blocks: number[][], p: number) => q(Float64Array.from(blocks.flat()).sort(), p);
/** Whole rounds are drawn again and again: how far the difference could be by chance. */
const spread = (a: number[][], b: number[][], p: number, f: (x: number, y: number) => number) => { const d: number[] = []; for (let i = 0; i < 1000; i++) { const w = a.map(() => Math.floor(random() * a.length)); d.push(f(at(w.map(k => a[k]!), p), at(w.map(k => b[k]!), p))); } d.sort((x, y) => x - y); return [q(d, 0.025), q(d, 0.975)]; };
const LIMITS = [[0.95, "p95", (x: number, y: number) => (y / x - 1) * 100, 5, "%"], [0.99, "p99", (x: number, y: number) => y - x, 10, "ms"]] as const, answers: any[] = [];
for (const kind of ["all", "message", "signin", "admin", "refused", "read"] as const) for (const [p, label, f, limit, unit] of LIMITS) for (const other of ["off2", "on", "export"] as const) {
  const a = ofKind("off", kind), b = ofKind(other, kind), value = f(at(a, p), at(b, p)), [low, high] = spread(a, b, p, f) as [number, number];
  answers.push({ kind, label, against: other, off: at(a, p), other: at(b, p), value, low, high, unit, limit, verdict: high <= limit ? "within" : low > limit ? "OVER" : "not decided" }); }
// Both Hubs without the recorder together are the steadier comparison: twice the requests, from the same rounds.
for (const kind of ["all", "message", "signin", "admin", "refused", "read"] as const) for (const [p, label, f, limit, unit] of LIMITS) for (const other of ["on", "export"] as const) {
  const one = ofKind("off", kind), two = ofKind("off2", kind), a = one.map((x, i) => [...x, ...two[i]!]), b = ofKind(other, kind), value = f(at(a, p), at(b, p)), [low, high] = spread(a, b, p, f) as [number, number];
  answers.push({ kind, label: `${label} both`, against: other, off: at(a, p), other: at(b, p), value, low, high, unit, limit, verdict: high <= limit ? "within" : low > limit ? "OVER" : "not decided" }); }
const recorded: Record<string, any> = {};
for (const name of ["on", "export"] as const) { const home = hubs[name].info.home, hub = new Database(join(home, "hub/hub.sqlite"), { readonly: true }), rec = new Database(join(home, "hub/audit/record.sqlite"), { readonly: true });
  const chain = hub.prepare("SELECT count(*) n, max(sequence) last FROM hub_audit").get() as any, sources = rec.prepare("SELECT id, source, sequence FROM audit_sources").all() as any[], src = sources.filter(s => s.source === "chain").at(-1);
  const late = (rec.prepare("SELECT recorded_at - at d FROM audit_events WHERE source_id=? ORDER BY d").pluck().all(src?.id ?? 0) as number[]), gaps = rec.prepare("SELECT reason, class, missing FROM audit_gaps").all(), events = rec.prepare("SELECT count(*) FROM audit_events").pluck().get() as number;
  recorded[name] = { chain, sources, chainEvents: late.length, late: { p50: q(late, 0.5), p99: q(late, 0.99), max: late.at(-1) }, within5s: late.filter(d => d <= 5000).length / late.length, gaps, events, classes: rec.prepare("SELECT class, count(*) n FROM audit_events GROUP BY class").all(), bytesPerEvent: last[name].last.record / events };
  hub.close(); rec.close(); }
writeFileSync(join(out!, "result.json"), JSON.stringify({ RATE, BLOCK, ROUNDS, SOAK, wrong, answers, rows: rows.map(({ shots, ...r }) => ({ ...r, shots: undefined })), soak, drained, recorded, last, logs }, null, 1)); writeFileSync(join(out!, "shots.json"), JSON.stringify(rows));
for (const a of answers) console.log(`${a.kind.padEnd(8)} ${a.label} off ${a.off.toFixed(1)} ms, ${a.against.padEnd(6)} ${a.other.toFixed(1)} ms: ${a.value.toFixed(1)} ${a.unit} [${a.low.toFixed(1)}, ${a.high.toFixed(1)}] limit ${a.limit} ${a.verdict}`);
const mean = (v: number[]) => v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length * 100) / 100 : null;
const cost = Object.fromEntries(NAMES.map(name => { const r = rows.filter(x => x.name === name); return [name, { hubCpu: mean(r.map(x => x.hubCpu)), recorderCpu: mean(r.map(x => x.recorderCpu ?? 0)), hubKBs: mean(r.map(x => x.hubKBs)), recorderKBs: mean(r.map(x => x.recorderKBs ?? 0)), firstRss: r[0]?.rss[0] ?? null, hubRss: Math.max(...r.map(x => x.rss[0])), recorderRss: Math.max(...r.map(x => x.rss[1] ?? 0)), hubWal: Math.max(...r.map(x => x.hubWal)), recordWal: Math.max(...r.map(x => x.recordWal)), loopP99: mean(r.map(x => x.loop.p99)), load: [Math.min(...r.map(x => x.load)), Math.max(...r.map(x => x.load))], exports: r.map(x => x.export).filter(x => x !== null).join(",") }]; }));
const twice = soak.length ? { blocks: soak.length, hubCpu: mean(soak.map(x => x.hubCpu)), hubCpuMax: Math.max(...soak.map(x => x.hubCpu)), recorderCpu: mean(soak.map(x => x.recorderCpu ?? 0)), waiting: soak.map(x => x.waiting), recordWal: Math.max(...soak.map(x => x.recordWal)), hubWal: Math.max(...soak.map(x => x.hubWal)), loopP99: Math.max(...soak.map(x => x.loop.p99)), rss: soak.at(-1).rss } : null;
console.log(`RESULT ${JSON.stringify({ RATE, BLOCK, ROUNDS, SOAK, wrong, drained, cost, twice, recorded, records: Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v.last])), logs: Object.fromEntries(Object.entries(logs).map(([k, v]) => [k, [v.length, v.slice(0, 5)]])) })}`); process.exit(Object.keys(wrong).length ? 1 : 0);
