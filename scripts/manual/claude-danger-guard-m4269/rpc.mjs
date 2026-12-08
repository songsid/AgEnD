import { spawn } from "node:child_process";
// Minimal offline JSON-RPC client for `codex app-server` (initialize, then the calls given as JSON).
const p = spawn(process.argv[2], ["app-server"], { env: { ...process.env }, stdio: ["pipe", "pipe", "inherit"] });
let buf = ""; const wait = new Map();
p.stdout.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } } catch {} } });
let id = 0; const call = (method, params) => new Promise(r => { const n = ++id; wait.set(n, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
const out = await call("initialize", { clientInfo: { name: "rig", version: "0" } });
console.log("init", JSON.stringify(out).slice(0, 200));
p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }) + "\n");
for (const [m, params] of JSON.parse(process.argv[3])) console.log(m, JSON.stringify(await call(m, params), null, 1).slice(0, 3000));
p.kill();
