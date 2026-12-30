/** M-5867: the recorder when things go wrong, what of the marked words gets anywhere, and switching it off in steps. Args: <repo> <out> <core>. */
import { chmodSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { open, type Hub } from "./hubs.mts";
import { batch, reached } from "./events.mts";
const [repo, out, core] = process.argv.slice(2) as [string, string, string], at = (p: string) => import(join(repo, p)), DAY = 86_400_000;
const { default: Database } = await import(join(repo, "node_modules/better-sqlite3/lib/index.js"));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms)); let bad = 0; const said: any[] = [];
const check = (name: string, ok: boolean, detail: unknown) => { if (!ok) bad++; said.push([name, ok, detail]); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(detail)}`); };
const MARK = { password: "SECRET-MARKER-password", login: "stranger-marker-login", text: "PRIVATE-MARKER-text", header: "PRIVATE-MARKER-header", path: "private-marker-path" };
const start = (mode: string, again: boolean) => open({ repo, out, core, name: "fail", mode, people: 200, rooms: 20, again });
let hub: Hub = await start("on", false), n = 0; const secrets = new Set<string>(), home = hub.info.home as string, auditDir = join(home, "hub/audit"), RECORD = join(auditDir, "record.sqlite");
const statuses: Record<string, number> = {};
async function busy(ms: number, perSecond = 12): Promise<void> {
  const end = performance.now() + ms, all: Promise<void>[] = [];
  while (performance.now() < end) { const k = n++ % 40, who = hub.users[k], h = hub, kind = n % 10;
    const go = kind === 0 ? h.call(null, "POST", "/hub/v1/session", { login: MARK.login, password: MARK.password }, { "User-Agent": MARK.header }) : kind === 1 ? h.call(h.admin, "PUT", "/hub/v1/admin/rooms/creators", { people: [], teams: [] }) : h.call(who, "POST", `/hub/v1/rooms/${h.rooms[k % 20]}/messages`, { text: `${MARK.text} ${n}`, mentions: [], idempotencyKey: randomUUID() }, { "User-Agent": MARK.header });
    all.push(go.then(r => { const key = `${kind === 0 ? "refused" : kind === 1 ? "admin" : "message"} ${r.status}`; statuses[key] = (statuses[key] ?? 0) + 1; }, () => { statuses.broken = (statuses.broken ?? 0) + 1; })); await sleep(1000 / perSecond); }
  await Promise.all(all); for (const u of [...hub.users, hub.admin]) secrets.add(String(u.cookie).split("=").slice(1).join("="));
}
/** Every row of the Hub's own chain is in the record once, or a gap says that it isn't. */
function compare() {
  const h = new Database(join(home, "hub/hub.sqlite"), { readonly: true }), r = new Database(RECORD, { readonly: true });
  try { const src = (r.prepare("SELECT id, sequence FROM audit_sources WHERE source='chain' ORDER BY id").all() as any[]), rows = h.prepare("SELECT count(*) FROM hub_audit").pluck().get() as number, last = h.prepare("SELECT max(sequence) FROM hub_audit").pluck().get(), pending = h.prepare("SELECT count(*) FROM hub_audit_pending").pluck().get();
    const events = r.prepare("SELECT count(*) FROM audit_events WHERE source_id IN (SELECT id FROM audit_sources WHERE source='chain')").pluck().get() as number, twice = r.prepare("SELECT count(*) FROM (SELECT 1 FROM audit_events GROUP BY source_id, sequence HAVING count(*)>1)").pluck().get(), gaps = r.prepare("SELECT reason, class, missing FROM audit_gaps").all();
    return { rows, events, twice, pending, generations: src.length, upTo: src.at(-1)?.sequence, last, gaps }; } finally { h.close(); r.close(); }
}
async function settled(ms = 60_000) { const t = performance.now(); let s: any; do { await sleep(200); s = await hub.ask("stats"); } while (performance.now() - t < ms && !(s.status?.running && Object.values(s.status.waiting).every((w: any) => !w.rows))); return { ms: Math.round(performance.now() - t), running: s.status?.running, problem: s.status?.problem, pid: s.recorderPid }; }
const whole = (c: ReturnType<typeof compare>) => c.rows === c.events && !c.twice && (c.pending as number) <= 1 /* the last delivered row stays on purpose */ && c.upTo === c.last;
const leftover = () => { const h = new Database(join(home, "hub/hub.sqlite"), { readonly: true }); try { return h.prepare("SELECT sequence, action, at - ? AS ahead FROM hub_audit_pending").all(Date.now()); } finally { h.close(); } };
const digest = () => { const r = new Database(RECORD, { readonly: true }); try { const h = createHash("sha256"); let rows = 0; for (const row of r.prepare("SELECT * FROM audit_events ORDER BY id").iterate()) { h.update(JSON.stringify(row)); rows++; } return { rows, sha: h.digest("hex").slice(0, 16) }; } finally { r.close(); } };
const prefix = (rows: number) => { const r = new Database(RECORD, { readonly: true }); try { const h = createHash("sha256"); for (const row of r.prepare("SELECT * FROM audit_events ORDER BY id LIMIT ?").iterate(rows)) h.update(JSON.stringify(row)); return h.digest("hex").slice(0, 16); } finally { r.close(); } };

await busy(8_000); let s = await settled(), c = compare(); check("quiet start: all recorded once", whole(c), { ...c, ...s });
// 1. The recorder is killed while events come in, three times.
for (let i = 0; i < 3; i++) { const { recorderPid } = await hub.ask("stats"); const load = busy(6_000); await sleep(1_500); process.kill(recorderPid, "SIGKILL"); await load; const after = await settled(); check(`recorder killed (${i + 1}): a new one, nothing missing`, after.pid !== recorderPid && whole(c = compare()), { ...after, rows: c.rows, events: c.events, twice: c.twice, gaps: c.gaps }); }
// 2. The Hub itself is killed, and starts again.
{ const rec = (await hub.ask("stats")).recorderPid, load = busy(5_000); await sleep(3_000); process.kill(hub.pid, "SIGKILL"); await hub.gone; await load; await sleep(1_500); check("Hub killed: its recorder ends by itself", !existsSync(`/proc/${rec}`), {}); const rooms = hub.rooms;
  hub = await start("on", true); hub.rooms = rooms; await busy(4_000); s = await settled(); c = compare(); check("Hub killed: nothing of the chain missing, the unknown minute is told", whole(c) && c.gaps.some((g: any) => g.reason === "restarted"), { ...c, ...s }); }
// 3. The recorder can't write: its folder is closed to it.
{ const pid = (await hub.ask("stats")).recorderPid; chmodSync(RECORD, 0o400); process.kill(pid, "SIGKILL"); const before = { ...statuses }; await busy(8_000); const during = await hub.ask("stats"); const news = Object.keys(statuses).filter(k => !(k in before));
  check("record can't be written: the Hub goes on, events wait", !news.length && Object.values(during.status.waiting).some((w: any) => w.rows > 0), { new: news, running: during.status.running, problem: during.status.problem, waiting: during.status.waiting });
  chmodSync(RECORD, 0o600); s = await settled(330_000); c = compare(); check("record can be written again: it catches up", whole(c), { ...s, rows: c.rows, events: c.events, gaps: c.gaps }); }
console.log(`statuses ${JSON.stringify(statuses)}`);
// 5. Search and export, then the search for what must not be there.
const day = () => ({ from: Date.now() - DAY, to: Date.now() }), post = (path: string, body: unknown) => hub.call(hub.admin, "POST", path, body);
const found = await post("/hub/v1/audit/record/search", day()), bads = [await post("/hub/v1/audit/record/search", { from: MARK.text, to: 1 }), await post("/hub/v1/audit/record/export", { from: 0, to: 1, [MARK.path]: MARK.text }), await hub.call(null, "POST", `/hub/v1/audit/record/search`, { x: MARK.text }), await hub.call(hub.admin, "GET", `/hub/v1/${MARK.path}`)];
let job = await post("/hub/v1/audit/record/export", day()); for (let i = 0; i < 100 && job.json?.state === "running"; i++) { await sleep(200); job = await hub.call(hub.admin, "GET", "/hub/v1/audit/record/export"); }
const file = await hub.call(hub.admin, "GET", `/hub/v1/audit/record/export/${job.json?.id}/file`), lines = file.text.trim().split("\n").length;
check("search and export work", found.status === 200 && found.json.rows.length > 0 && file.status === 200 && lines > 100, { search: found.status, rows: found.json?.rows?.length, export: job.json?.state, reason: job.json?.reason, lines, refused: bads.map(b => b.status) });
await sleep(11_000); const words = [...Object.values(MARK), ...secrets].filter(w => w.length > 8), places: Record<string, string[]> = {}; const look = (name: string, bytes: Buffer) => { for (const w of words) if (bytes.includes(w)) (places[name] ??= []).push(w in MARK || Object.values(MARK).includes(w) ? w : "a session cookie"); };
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []); (await import("node:fs")).writeFileSync(join(home, "scan-control"), `x${MARK.text}${[...secrets][0]}x`); const files = walk(home);
for (const f of files) look(f.slice(home.length + 1), readFileSync(f)); look("(logs)", Buffer.from(JSON.stringify((await hub.ask("logs")).logs))); look("(export)", Buffer.from(file.text)); look("(search)", Buffer.from(found.text)); bads.forEach((b, i) => look(`(error ${i})`, Buffer.from(b.text)));
// A file of our own with two of the words shows that the search finds them.
const told = JSON.stringify(places); if (places["(logs)"]) places["(logs)"] = places["(logs)"]!.filter(w => w !== MARK.path);   // the Hub's own log names the page asked for, recorder or not
if (!places["(logs)"]?.length) delete places["(logs)"];
const own = (name: string) => name === "scan-control", leaks = Object.entries(places).filter(([name]) => !own(name));
check("marked words are nowhere they shouldn't be", !leaks.length && (places["scan-control"]?.length ?? 0) >= 2, { words: words.length, files: files.length, places: told, leaks });
// 6. Switched off in steps: exports, then searches, then the recorder. The record stays.
const before = digest(); await hub.ask("refuse", ["audit.export"]);
const e1 = await post("/hub/v1/audit/record/export", day()), s1 = await post("/hub/v1/audit/record/search", day()), p1 = await hub.call(hub.admin, "GET", "/hub/v1/audit/record"); check("exports off: refused, searches go on", e1.status === 403 && s1.status === 200 && p1.json?.export === false, { export: e1.status, search: s1.status, offered: p1.json?.export });
await hub.ask("refuse", ["audit.export", "audit.view"]); const s2 = await post("/hub/v1/audit/record/search", day()), p2 = await hub.call(hub.admin, "GET", "/hub/v1/audit/record"); await busy(3_000); s = await settled(); check("searches off: refused, recording goes on", s2.status === 403 && p2.status === 403 && whole(c = compare()) && prefix(before.rows) === before.sha, { search: s2.status, page: p2.status, rows: c.rows, events: c.events });
const kept = digest(), rooms = hub.rooms; await hub.ask("end"); await hub.gone; let t = performance.now(); hub = await start("off", true); hub.rooms = rooms; const offStart = Math.round(performance.now() - t); await busy(8_000); const st = await hub.ask("stats"), s3 = await post("/hub/v1/audit/record/search", day()), e3 = await post("/hub/v1/audit/record/export", day()), old = await hub.call(hub.admin, "GET", "/hub/v1/audit"), now = digest();
check("recorder off: the Hub works, the record is untouched", st.recorderPid === null && now.sha === kept.sha && now.rows === kept.rows && s3.status !== 200 && e3.status !== 200 && old.status === 200, { startMs: offStart, before: kept, after: now, search: s3.status, export: e3.status, ownAudit: old.status, pending: st.pending, mode: (statSync(RECORD).mode & 0o777).toString(8) });
await hub.ask("end"); await hub.gone; hub = await start("on", true); hub.rooms = rooms; s = await settled(); c = compare(); const s4 = await post("/hub/v1/audit/record/search", day()); check("recorder on again: what came in between is there too", whole(c) && prefix(kept.rows) === kept.sha && s4.status === 200, { ...s, ...c, same: [prefix(kept.rows), kept.sha], search: s4.status }); // 7. The Hub's clock jumps. A Hub without the recorder goes through the same, to tell what is the recorder's doing.
{ hub.users = hub.users.slice(); const plain = await open({ repo, out, core, name: "plain", mode: "off", people: 200, rooms: 20 });
  const tries = async (h: Hub, login: string) => ({ signIn: (await h.call(null, "POST", "/hub/v1/session", { login, password: `test-${login}` })).status, message: (await h.call(h.users[1], "POST", `/hub/v1/rooms/${h.rooms[1]}/messages`, { text: "x", mentions: [], idempotencyKey: randomUUID() })).status });
  let k = 60; for (const [name, ms] of [["one hour ahead", 3_600_000], ["back again", 0], ["two hours behind", -7_200_000], ["right again", 0]] as const) {
    const before = digest(); for (const h of [hub, plain]) await h.ask("clock", ms); await sleep(500); const login = `user${k++}`, on = await tries(hub, login), off = await tries(plain, login); await busy(3_000); s = await settled(); c = compare();
    check(`clock ${name}: nothing missing, nothing deleted, answers as without the recorder`, whole(c) && prefix(before.rows) === before.sha && JSON.stringify(on) === JSON.stringify(off), { on, off, ...c, ...s, left: leftover(), same: [prefix(before.rows), before.sha, before.rows] }); }
  console.log(`plain logs ${JSON.stringify((await plain.ask("logs")).logs.filter((l: string) => !l.includes('"status":403')).slice(-8))}`); console.log(`logs ${JSON.stringify((await hub.ask("logs")).logs.filter((l: string) => !l.includes('"status":403')).slice(-20))}`); await plain.ask("end"); }
await hub.ask("end");
// 8. The recorder's own store with a clock and a disk that can be set: what can't be done to a real computer here.
{ const { HubAuditRecord, RECORDER_ROOM } = await at("src/hub/audit/recorder/store.ts"), path = join(out, "store.sqlite"), MIB = 2 ** 20; new Database(path).close(); chmodSync(path, 0o600); let clock = Date.UTC(2026, 0, 1), free = 100_000 * MIB, k = 0; const store = new HubAuditRecord(path, () => clock, { free: () => free }), count = () => { const d = new Database(path, { readonly: true }); try { return d.prepare("SELECT class, count(*) n FROM audit_events GROUP BY class").all() as any[]; } finally { d.close(); } }, total = () => count().reduce((x, r) => x + r.n, 0);
  const send = (m = batch(++k, clock)) => store.accept(m) as any, keep = () => { let a: any, steps = 0; do { a = store.keep(++k, 90); steps++; } while (a.more && steps < 10_000); return a; };
  for (let d = 0; d < 10; d++) { clock += DAY; for (let h = 0; h < 4; h++) { send(); keep(); clock += 1_000; } } const all = total(); clock += 200 * DAY; const jump = keep(); check("store: clock 200 days ahead deletes nothing at once", jump.held === true && total() === all, { held: jump.held, before: all, after: total() });
  clock -= 200 * DAY; const back = keep(); send(); check("store: clock back again deletes nothing, stores on", back.held === true && total() === all + 128, { held: back.held, after: total() });
  const f = RECORDER_ROOM.free, seen: any = {}; for (const [name, value] of [["below refused", f.refused - 1], ["below activity", f.activity - 1], ["below access", f.access - 1]] as const) { free = value; const was = count(), a = send(), is = count(); seen[name] = { answer: a.t, out: a.out, added: Object.fromEntries(is.map((r: any) => [r.class, r.n - (was.find((w: any) => w.class === r.class)?.n ?? 0)])) }; }
  check("store: low disk leaves out the lowest classes first, never admin", seen["below activity"].added.activity === 0 && seen["below activity"].added.admin > 0 && seen["below access"].added.access === 0 && seen["below access"].added.admin > 0, seen);
  free = RECORDER_ROOM.keepFree - 1; const m = batch(++k, clock), was = total(), full = send(m); free = 100_000 * MIB; const later = send(m), d = new Database(path, { readonly: true }), gaps = d.prepare("SELECT reason, class, missing FROM audit_gaps").all(); d.close(); check("store: nothing written on a full disk, the same batch goes in later", full.reason === "full" && later.t === "ack" && total() === was + 128, { full, later: later.t, gaps, reached: reached() }); store.close(); }
console.log(`RESULT ${JSON.stringify({ checks: said.length, bad, statuses })}`); process.exit(bad ? 1 : 0);
