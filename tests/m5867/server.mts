/** M-5867: one real Hub over HTTPS on a scratch home, with an invented directory. Args: <repo> <dir> <off|on|export> <people>. Speaks JSON over IPC. */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
// The clock of the Hub alone can be moved; the recorder is a process of its own and keeps the real one.
const realNow = Date.now; let ahead = 0; Date.now = () => realNow() + ahead;
const [repo, dir, mode, many, life = "new"] = process.argv.slice(2) as [string, string, "off" | "on" | "export", string, string?], again = life === "again", at = (p: string) => import(join(repo, p));
const { default: Database } = await import(join(repo, "node_modules/better-sqlite3/lib/index.js")), { default: yaml } = await import(join(repo, "node_modules/js-yaml/index.js"));
const { createHubInitializer } = await at("src/hub/init/initializer.ts"), { hubIdentityProvider } = await at("src/hub/init/identity.ts"), { createHubServerFactory } = await at("src/hub/compose/server.ts");
const { HubProtocolError } = await at("src/hub/validation.ts"), { hubTxDatabase } = await at("src/hub/db.ts"), entry = await at("src/hub/http/compose.ts"), { ADMIN, makeTestCerts } = await at("tests/support/hub-init-fixtures.ts");
const freePort = (): Promise<number> => new Promise(done => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
const home = join(dir, "home"); mkdirSync(home, { recursive: true, mode: 0o700 }); chmodSync(home, 0o700);
const kept = join(dir, "kept.json"), { certs, memberPort, webPort } = again ? JSON.parse(readFileSync(kept, "utf8")) : { certs: makeTestCerts(), memberPort: await freePort(), webPort: await freePort() }; if (!again) writeFileSync(kept, JSON.stringify({ certs, memberPort, webPort }));
const origin = `https://hub.example.test:${webPort}`;
const id = (n: number) => { const h = createHash("sha256").update(`person ${n}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const people = new Map<string, any>([[ADMIN.login, ADMIN]]);
for (let n = 0; n < Number(many); n++) people.set(`user${n}`, { key: { realm: "corp", objectId: id(n) }, login: `user${n}`, displayName: `Example Person ${n}`, dn: `CN=Example ${n},DC=example,DC=test`, groups: [] });
const byId = new Map([...people.values()].map(p => [p.key.objectId, p]));
const directory = { realm: "corp", signIn: async (login: string, password: string) => { const person = people.get(login); return person && password === `test-${login}` ? { ok: true, person } : { ok: false, reason: "invalid-credentials" }; },
  checkEligibility: async (key: any) => { const person = byId.get(key.objectId); return person ? { eligible: true, person } : { eligible: false, reason: "disabled" }; }, close: async () => {} };
const plan = { name: "Measuring Hub", webOrigin: origin, memberOrigin: `https://hub.example.test:${memberPort}`, webListen: { host: "127.0.0.1", port: webPort }, memberListen: { host: "127.0.0.1", port: memberPort },
  webTls: { certFile: certs.cert, keyFile: certs.key }, directory: { realm: "corp", url: "ldaps://directory.example.test:636", profile: "openldap" as const, baseDn: "DC=example,DC=test", bindDn: "CN=Reader,DC=example,DC=test" },
  bindPasswordRef: "file:hub/secrets/directory-bind", administrator: ADMIN.key, retention: { contentDays: 30, eventDays: 90 }, coexistence: "dedicated" as const };
const init = createHubInitializer({ home, identity: hubIdentityProvider(), probe: { pidAlive: () => false } });
if (!again) { const c = await init.prepareConfirmation(plan, { bindPassword: "test-bind-not-an-account" }); await init.commit(plan, c.reference); }
// The record starts with a history, as after some weeks: an export has something to do then.
if (!again && mode !== "off" && !dir.endsWith("fail")) { const { HubAuditRecord } = await at("src/hub/audit/recorder/store.ts"), { batch } = await import("./events.mts"); mkdirSync(join(home, "hub/audit"), { recursive: true, mode: 0o700 });
  const path = join(home, "hub/audit/record.sqlite"); new Database(path).close(); chmodSync(path, 0o600); let clock = 0; const record = new HubAuditRecord(path, () => clock), from = realNow() - 20 * 3_600_000; for (let i = 0; i < 1_560; i++) { clock = from + i * 45_000; const a = record.accept(batch(i + 1, clock)); if (a.t !== "ack") throw Error(JSON.stringify(a)); } record.close(); }
const cfg = (yaml.load(readFileSync(join(home, "fleet.yaml"), "utf8")) as any).hub, logs: string[] = [];
let deps: any; const refused = new Set<string>();
const create = createHubServerFactory({ home, createDirectory: () => directory, report: (code: string, detail: string) => logs.push(`report ${code} ${detail}`), log: (level: string, message: string, meta?: unknown) => { if (logs.length < 2_000) logs.push(`${level} ${message} ${JSON.stringify(meta ?? null)}`); },
  auditRecorder: mode !== "off", components: { http: async () => ({ roleSettingsV1: true, migrations: entry.migrations, createHubHttp(value: any) {
    // The export's own permission needs a role of its own; here whoever administers the Hub has it, and only that is changed.
    const m = value.management; deps = m ? { ...value, management: Object.assign(Object.create(m), { require: (ctx: any, right: string) => refused.has(right) ? Promise.reject(new HubProtocolError("denied")) : m.require(ctx, right.startsWith("audit.") ? "hub.admin" : right) }) } : value;
    return entry.createHubHttp(deps, hubTxDatabase); } }) } } as any);
const service = await create(cfg, () => true); await service.start();
const db = new Database(join(home, "hub/hub.sqlite"), { readonly: true }), loop = monitorEventLoopDelay({ resolution: 5 }); loop.enable();
/** Only the recorder: the loader has a helper process of its own. */
const isRecorder = (pid: number) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("audit/recorder/main"); } catch { return false; } };
const children = (): number[] => readdirSync("/proc/self/task").flatMap(t => { try { return readFileSync(`/proc/self/task/${t}/children`, "utf8").trim().split(" ").filter(Boolean).map(Number); } catch { return []; } });
const of = (pid: number | "self") => { try { const f = readFileSync(`/proc/${pid}/stat`, "utf8"), v = f.slice(f.lastIndexOf(")") + 2).split(" "), io = Object.fromEntries(readFileSync(`/proc/${pid}/io`, "utf8").trim().split("\n").map(l => l.split(": ")));
  return { cpuMs: (Number(v[11]) + Number(v[12])) * 10, rssMb: Math.round(Number(v[21]) * 4 / 1024), written: Number(io.write_bytes) }; } catch { return null; } };
const size = (p: string) => existsSync(join(home, p)) ? statSync(join(home, p)).size : 0;
const stats = () => { const recorder = children().find(isRecorder); const s = { t: performance.now(), hub: of("self"), recorder: recorder ? of(recorder) : null, recorderPid: recorder ?? null, chain: db.prepare("SELECT count(*) n FROM hub_audit").pluck().get(),
  pending: db.prepare("SELECT count(*) n FROM hub_audit_pending").pluck().get(), hubWal: size("hub/hub.sqlite-wal"), record: size("hub/audit/record.sqlite"), recordWal: size("hub/audit/record.sqlite-wal"), status: deps?.auditRecord?.recorder?.status?.() ?? null,
  loop: { p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 } }; loop.reset(); return s; };
process.on("message", async (m: any) => {
  try {
    if (m.ask === "stats") process.send!({ id: m.id, ...stats() });
    else if (m.ask === "clock") { ahead = m.value; process.send!({ id: m.id }); }
    else if (m.ask === "refuse") { refused.clear(); for (const right of m.value) refused.add(right); process.send!({ id: m.id }); }
    else if (m.ask === "logs") process.send!({ id: m.id, logs });
    else if (m.ask === "end") { const last = stats(); db.close(); await service.close(); process.send!({ id: m.id, last }, () => process.exit(0)); }
  } catch (error) { process.send!({ id: m.id, failed: String(error).slice(0, 300) }); }
});
process.on("disconnect", () => process.exit(1));
process.send!({ ready: true, webPort, origin, home, ca: readFileSync(certs.caCert, "utf8"), admin: ADMIN.login });
