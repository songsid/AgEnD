// M-4240 S2 offline rig: does a RUNNING Codex pick up a login another process refreshed on disk, or does it spend its own
// (by then used) single-use refresh token? Fake tokens only, scratch homes only, no account.
//
// Run inside a network namespace with only loopback (nothing can reach a vendor):
//   unshare -rn sh -c 'ip link set lo up; node scripts/manual/signin-keepalive/codex-reload.mjs'
//
// Layout (as the fleet has it): one sign-in file  <root>/profile/auth.json, and two CODEX_HOMEs whose auth.json is a link to it:
//  - agent/   the "agent": one long-lived `codex app-server`, a thread, turns against a mock Responses API;
//  - ka/      keep-alive: SignInKeepAlive's own way — `codex app-server` → initialize → account/read {refreshToken:true}.
// The mock token endpoint (CODEX_REFRESH_TOKEN_URL_OVERRIDE) rotates: each refresh token is good ONCE (a reuse is
// invalid_grant, as a vendor's rotation does). The mock model API accepts only the newest access token.
// Each case prints what the agent sent: which access token on each model request, which refresh token on each refresh.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = claims => `${b64({ alg: "none", typ: "JWT" })}.${b64(claims)}.${"s".repeat(16)}`;
const label = token => { try { return JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString()).rig ?? "?"; } catch { return "?"; } };
const nowS = () => Math.floor(Date.now() / 1000);
const idToken = () => jwt({ email: "rig@example.invalid", exp: nowS() + 3600, iat: nowS(), "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "acc-rig", chatgpt_user_id: "user-rig" } });
const access = (name, expS) => jwt({ rig: name, exp: expS, "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "acc-rig" } });

const root = mkdtempSync(join(process.env.RIG_TMP ?? tmpdir(), "codex-reload-"));
const log = join(root, "mock.log");
const events = [];
const note = e => { events.push(e); appendFileSync(log, JSON.stringify(e) + "\n"); };

// ── the mock: token endpoint + Responses API ─────────────────────────────────────────────────────────────────
const state = { gen: 0, current: "A", liveRt: "rt-A", used: new Set(), acceptAccess: new Set(["A"]) };
const sse = (res, events) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`); res.end(); };
const server = createServer((req, res) => {
  let body = ""; req.on("data", c => { body += c; }); req.on("end", () => {
    const send = (s, o) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (/\/oauth\/token$/.test(req.url)) {
      let rt = null; try { rt = JSON.parse(body).refresh_token; } catch { try { rt = new URLSearchParams(body).get("refresh_token"); } catch { /* none */ } }
      const ok = rt === state.liveRt && !state.used.has(rt);
      note({ kind: "refresh", rt, ok });
      if (!ok) return send(400, { error: "invalid_grant", error_description: "Refresh token has already been used" });
      state.used.add(rt);
      const next = String.fromCharCode(state.current.charCodeAt(0) + 1);
      state.current = next; state.liveRt = `rt-${next}`; state.acceptAccess = new Set([next]);
      return send(200, { id_token: idToken(), access_token: access(next, nowS() + 10 * 86400), refresh_token: state.liveRt });
    }
    if (req.url.startsWith("/v1/responses")) {
      const tok = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      const l = label(tok), ok = state.acceptAccess.has(l);
      note({ kind: "model", access: l, ok });
      if (!ok) return send(401, { error: { message: "token revoked", type: "invalid_request_error", code: "token_revoked" } });
      const id = `resp_${events.length}`;
      return sse(res, [
        ["response.created", { response: { id } }],
        ["response.output_item.done", { item: { type: "message", role: "assistant", id: `msg_${id}`, content: [{ type: "output_text", text: "OK" }] } }],
        ["response.completed", { response: { id, usage: { input_tokens: 5, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 6 } } }],
      ]);
    }
    note({ kind: "other", method: req.method, path: req.url });
    send(404, { error: "not_found" });
  });
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// ── homes ────────────────────────────────────────────────────────────────────────────────────────────────────
const profile = join(root, "profile"); mkdirSync(profile, { mode: 0o700 });
const writeLogin = (name, lastRefreshAgoMs = 0) => {
  const tmp = join(profile, ".auth.json.tmp");
  writeFileSync(tmp, JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null,
    tokens: { id_token: idToken(), access_token: access(name, nowS() + 10 * 86400), refresh_token: `rt-${name}`, account_id: "acc-rig" },
    last_refresh: new Date(Date.now() - lastRefreshAgoMs).toISOString() }, null, 2), { mode: 0o600 });
  renameSync(tmp, join(profile, "auth.json"));
};
const config = [
  'cli_auth_credentials_store = "file"', 'model = "rig-model"', 'model_provider = "rig"', `chatgpt_base_url = "http://127.0.0.1:${port}/backend-api/"`,
  "[model_providers.rig]", 'name = "rig"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', "requires_openai_auth = true",
  "request_max_retries = 0", "stream_max_retries = 0", "",
].join("\n");
const home = name => {
  const h = join(root, name); mkdirSync(h, { mode: 0o700 });
  writeFileSync(join(h, "config.toml"), config, { mode: 0o600 });
  symlinkSync(join(profile, "auth.json"), join(h, "auth.json"));
  return h;
};
const env = h => ({ ...process.env, CODEX_HOME: h, CODEX_REFRESH_TOKEN_URL_OVERRIDE: `http://127.0.0.1:${port}/oauth/token`, RUST_LOG: "warn" });

// ── a JSON-RPC client over one app-server ────────────────────────────────────────────────────────────────────
function appServer(h) {
  const child = spawn("codex", ["app-server"], { env: env(h), cwd: h, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", id = 0; const waiting = new Map(), listeners = [];
  child.stdout.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id !== undefined && waiting.has(m.id) && (m.result !== undefined || m.error !== undefined)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    else if (m.method && m.id !== undefined) child.stdin.write(JSON.stringify({ id: m.id, result: { decision: "decline" } }) + "\n");   // approvals: none expected
    else for (const l of listeners) l(m);
  } });
  let stderr = ""; child.stderr.on("data", d => { stderr += d; });
  const call = (method, params, ms = 30_000) => new Promise((resolve, reject) => {
    const my = ++id; waiting.set(my, resolve); child.stdin.write(JSON.stringify({ id: my, method, params }) + "\n");
    setTimeout(() => { if (waiting.delete(my)) reject(new Error(`${method}: no answer in ${ms} ms`)); }, ms);
  });
  const notify = (method, params) => child.stdin.write(JSON.stringify({ method, params }) + "\n");
  const until = (pred, ms = 60_000) => new Promise((resolve, reject) => { const l = m => { if (pred(m)) { listeners.splice(listeners.indexOf(l), 1); resolve(m); } }; listeners.push(l); setTimeout(() => reject(new Error("timeout waiting for a notification")), ms); });
  return { child, call, notify, until, stderr: () => stderr, close: () => child.kill("SIGTERM") };
}
async function init(s) { await s.call("initialize", { clientInfo: { name: "rig", title: null, version: "0" }, capabilities: null }); s.notify("initialized", {}); }
async function turn(s, threadId, text) {
  const errors = []; const seen = m => { if (m.method === "error") errors.push(m.params?.error?.message ?? JSON.stringify(m.params)); return m.method === "turn/completed"; };
  const done = s.until(seen, 90_000);
  const r = await s.call("turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }] });
  if (r.error) return { error: r.error.message };
  const m = await done;
  return { status: m.params?.turn?.status, error: m.params?.turn?.error?.message, notified: errors };
}
const since = n => events.slice(n).map(e => e.kind === "model" ? `model(${e.access})${e.ok ? "" : "→401"}` : e.kind === "refresh" ? `refresh(${e.rt})${e.ok ? "" : "→invalid_grant"}` : `${e.method} ${e.path}`);
async function keepAliveRefresh() {
  const ka = appServer(home(`ka-${events.length}`));
  try { await init(ka); const r = await ka.call("account/read", { refreshToken: true }); return r.error ? `error: ${r.error.message}` : "answered"; }
  finally { ka.close(); }
}
const onDisk = () => label(JSON.parse(readFileSync(join(profile, "auth.json"), "utf8")).tokens.access_token);

// ── cases ────────────────────────────────────────────────────────────────────────────────────────────────────
const results = [];
async function scenario(name, run) {
  try { const got = await run(); results.push({ name, ...got }); console.log(`${name}: ${JSON.stringify(got)}`); }
  catch (e) { results.push({ name, error: String(e) }); console.log(`${name}: ERROR ${e}`); }
}

writeLogin("A");
const agentHome = home("agent");
const agent = appServer(agentHome);
await init(agent);
const t = await agent.call("thread/start", { cwd: agentHome, approvalPolicy: "never", sandbox: "read-only", ephemeral: true });
if (t.error) { console.log("thread/start failed", t.error, agent.stderr().slice(-2000)); process.exit(2); }
const threadId = t.result.thread.id;

await scenario("1-baseline: the agent's turn with the login it loaded", async () => {
  const n = events.length; const r = await turn(agent, threadId, "hi"); return { turn: r, wire: since(n), onDisk: onDisk() };
});
await scenario("2-keep-alive refreshes the shared login while the agent is idle", async () => {
  const n = events.length; const r = await keepAliveRefresh(); return { keepAlive: r, wire: since(n), onDisk: onDisk(), linkIntact: lstatSync(join(agentHome, "auth.json")).isSymbolicLink() && readlinkSync(join(agentHome, "auth.json")) };
});
await scenario("3-the agent's next turn (its loaded access token is now revoked; its refresh token was used)", async () => {
  const n = events.length; const r = await turn(agent, threadId, "again"); return { turn: r, wire: since(n), onDisk: onDisk() };
});
await scenario("4-one more turn (settled?)", async () => {
  const n = events.length; const r = await turn(agent, threadId, "third"); return { turn: r, wire: since(n), onDisk: onDisk() };
});
agent.close();

// The reverse order: the agent refreshes first (its access token revoked server-side, as on 12-08), keep-alive after.
await scenario("5-a fresh agent whose access token the server revoked (no refresh elsewhere)", async () => {
  writeLogin("E"); state.current = "E"; state.liveRt = "rt-E"; state.acceptAccess = new Set(["X"]);   // E's access refused, rt-E still good
  const h = home("agent2"), a = appServer(h); await init(a);
  const t2 = await a.call("thread/start", { cwd: h, approvalPolicy: "never", sandbox: "read-only", ephemeral: true });
  const n = events.length; const r = await turn(a, t2.result.thread.id, "hi");
  a.close(); return { turn: r, wire: since(n), onDisk: onDisk() };
});

// The proactive path: the agent decides to refresh BEFORE a request (its login looks due), after keep-alive already spent
// the refresh token it holds. Does it reload from disk, or fail with invalid_grant?
for (const [tag, due] of [["6a-access token about to expire", { expS: () => nowS() + 120, agoMs: 0 }], ["6b-last refresh 9 days ago", { expS: () => nowS() + 10 * 86400, agoMs: 9 * 86400_000 }]]) {
  await scenario(`${tag}: keep-alive refreshes first, then the agent's turn`, async () => {
    const name = tag.startsWith("6a") ? "G" : "K";
    const tmp = join(profile, ".auth.json.tmp");
    writeFileSync(tmp, JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null,
      tokens: { id_token: idToken(), access_token: access(name, due.expS()), refresh_token: `rt-${name}`, account_id: "acc-rig" },
      last_refresh: new Date(Date.now() - due.agoMs).toISOString() }, null, 2), { mode: 0o600 });
    renameSync(tmp, join(profile, "auth.json"));
    state.current = name; state.liveRt = `rt-${name}`; state.acceptAccess = new Set([name]);
    const h = home(`agent-${name}`), a = appServer(h); await init(a);
    const t3 = await a.call("thread/start", { cwd: h, approvalPolicy: "never", sandbox: "read-only", ephemeral: true });
    const n0 = events.length;
    const ka = await keepAliveRefresh();
    const kaWire = since(n0), n = events.length;
    const r = await turn(a, t3.result.thread.id, "hi");
    const r2 = await turn(a, t3.result.thread.id, "again");
    a.close(); return { keepAlive: ka, kaWire: kaWire.filter(w => w.startsWith("refresh") || w.startsWith("model")), turn: r, wire: since(n).filter(w => w.startsWith("refresh") || w.startsWith("model")), turn2: r2, onDisk: onDisk() };
  });
}

server.close();
let version = ""; try { version = (await new Promise(r => { const c = spawn("codex", ["--version"]); let o = ""; c.stdout.on("data", d => { o += d; }); c.on("close", () => r(o.trim())); })); } catch { /* none */ }
console.log(JSON.stringify({ version, root, results }, null, 1));
process.exit(0);
