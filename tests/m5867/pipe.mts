/** M-5867: the recorder's real process on its own: how fast it takes batches, and what memory it holds after many of them. Args: <repo> <out> <core>. */
import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { batch } from "./events.mts";
const [repo, out, core] = process.argv.slice(2) as [string, string, string], at = (p: string) => import(join(repo, p));
const { default: Database } = await import(join(repo, "node_modules/better-sqlite3/lib/index.js"));
const { spawnRecorder } = await at("src/hub/audit/recorder/supervisor.ts"), { encodeFrame, FrameReader, RECORDER_PROTOCOL } = await at("src/hub/audit/recorder/protocol.ts"), { execFileSync } = await import("node:child_process");
const q = (l: number[], p: number) => { const s = [...l].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 100) / 100; };
mkdirSync(join(out, "hub/audit"), { recursive: true, mode: 0o700 }); const path = join(out, "hub/audit/record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
let over = false, child: any, reader: any, answer: (m: any) => void = () => {}, n = 0;
const ask = (m: unknown) => new Promise<any>(done => { answer = done; child.stdin.write(encodeFrame(m)); });
const launch = async () => { child = spawnRecorder(); execFileSync("/usr/bin/taskset", ["-pc", core, String(child.pid)], { stdio: "ignore" }); reader = new FrameReader(); child.on("exit", (code: number) => { if (!over) { console.log(`the recorder ended ${code}`); process.exit(2); } }); child.stdout.on("data", (d: Buffer) => { for (const m of reader.push(d)) answer(m); }); return ask({ t: "open", v: RECORDER_PROTOCOL, home: out, file: "hub/audit/record.sqlite", addresses: null }); };
const memory = () => { const s = readFileSync(`/proc/${child.pid}/status`, "utf8"), kb = (k: string) => Math.round(Number(new RegExp(`${k}:\\s+(\\d+)`).exec(s)?.[1] ?? 0) / 1024), v = readFileSync(`/proc/${child.pid}/stat`, "utf8").split(") ")[1]!.split(" "); return { rss: kb("VmRSS"), own: kb("RssAnon"), mapped: kb("RssFile"), cpuS: (Number(v[11]) + Number(v[12])) / 100 }; };
const opened = await launch(); if (opened.t !== "ready") throw Error(JSON.stringify(opened)); console.log(`start ${JSON.stringify(memory())}`); const rows: any[] = [];
async function many(name: string, count: number, size: number, extra = false) { const ms: number[] = [], c0 = memory().cpuS, t0 = performance.now();
  for (let i = 1; i <= count; i++) { const m = batch(++n, Date.now(), null, size), t = performance.now(), a = await ask(m); ms.push(performance.now() - t); if (a.t !== "ack") throw Error(JSON.stringify(a)); if (extra) { const now = Date.now(), f = await ask({ t: "find", n: ++n, filter: { from: now - 86_400_000, to: now, class: null, action: null, result: null, person: null, target: null, fleet: null, operation: null }, high: null, after: null, addresses: false }); if (f.t !== "found") throw Error(JSON.stringify(f)); }
    if (i % (count / 6) === 0) { const row = { name, batches: i, ...memory(), fileMb: Math.round(statSync(path).size / 2 ** 20) }; rows.push(row); console.log(JSON.stringify(row)); } }
  const s = (performance.now() - t0) / 1000; console.log(`RESULT ${JSON.stringify({ name, batches: count, size, seconds: Math.round(s), eventsPerSecond: Math.round(count * size / s), p50: q(ms, 0.5), p95: q(ms, 0.95), p99: q(ms, 0.99), max: q(ms, 1), cpuPercent: Math.round((memory().cpuS - c0) / s * 1000) / 10 })}`); }
await many("full batches", 6_000, 128); await many("five events a batch", 9_000, 5); await many("five events and a search", 3_000, 5, true);
over = true; child.stdin.end(); process.exit(0);
