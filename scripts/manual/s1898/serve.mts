// S-1898 preview server: the real dashboard from this checkout on a loopback port, with about 100 made-up agents. Never merged.
//   REPO=<checkout> npx tsx scripts/manual/s1898/serve.mts [port]      then open http://127.0.0.1:<port>/try
// No Fleet is started: no CLI, no tmux, no chat connection, no real home folder. Every answer below is invented, and a message you
// send gets a sample reply. It reads and writes one scratch folder, removed when it stops.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = process.env.REPO; if (!REPO) throw new Error("set REPO=<checkout>");
const PORT = Number(process.argv[2] ?? 48998), HOURS = Number(process.env.HOURS ?? 12);
// An empty home first: nothing of a CLI that is signed in on this computer may be read.
const dir = mkdtempSync(join(realpathSync(tmpdir()), "s1898-")), home = join(dir, "home"); mkdirSync(home);
Object.assign(process.env, { HOME: home, AGEND_HOME: dir, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".data") });
const bye = (code = 0) => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } process.exit(code); };
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => bye());
setTimeout(() => { console.log("time is up"); bye(); }, HOURS * 3_600_000).unref();

const { fixtureInstances } = await import(REPO + "/scripts/manual/smoke-fixture/data.mts");
type Made = { name: string; backend: string; displayName?: string; team?: string; general?: boolean; status?: string };
// The first ones are the cases worth trying; the rest fills the list to a real Fleet's size.
const CASES: Made[] = [
  { name: "web-chat-dev", backend: "claude-code", displayName: "網頁聊天開發" },
  { name: "release-long-name", backend: "claude-code", displayName: "示範發佈與長名稱版面測試助理（主要）" },
  { name: "with-sub-topics", backend: "claude-code", displayName: "有子主題的 Agent" },
  { name: "always-busy", backend: "claude-code", displayName: "一直在工作的 Agent" },
  { name: "paused-one", backend: "codex", displayName: "已暫停的 Agent", status: "paused" },
  { name: "codex-two-accounts", backend: "codex", displayName: "Codex，兩個帳號" },
  { name: "kiro-two-accounts", backend: "kiro-cli", displayName: "Kiro，兩個帳號" },
  { name: "grok-one-account", backend: "grok", displayName: "Grok，一個帳號" },
];
const PARTS = [["資料", "報表", "測試", "部署", "翻譯", "美術", "活動", "客服"], ["整理", "檢查", "產生", "追蹤", "分流", "比對", "校對"], ["助理", "小幫手", "專員", "機器人"]];
const made: Made[] = [...CASES, ...fixtureInstances()];
for (let i = 0; made.length < 100; i++) made.push({ name: `sample-${String(i + 1).padStart(2, "0")}`, backend: ["claude-code", "codex", "kiro-cli", "antigravity"][i % 4], displayName: PARTS[0][i % 8] + PARTS[1][i % 7] + PARTS[2][i % 4] + (i % 5 === 0 ? "（第二組備援）" : "") });
const SUBS = [["重寫登入頁", "open"], ["查一個偶發的測試錯誤", "open"]] as const;

const q = (s: string) => JSON.stringify(s);
writeFileSync(join(dir, "fleet.yaml"), [`health_port: ${PORT}`, "instances:", ...made.flatMap(i => [`  ${q(i.name)}:`, `    working_directory: ${q(dir)}`, `    backend: ${i.backend}`,
  ...(i.general ? ["    general_topic: true"] : []), ...(i.displayName ? [`    display_name: ${q(i.displayName)}`] : [])]), "web:", `  preview_port: ${PORT + 1}`].join("\n") + "\n");

const { FleetManager } = await import(REPO + "/src/fleet-manager.ts");
const { tokenEpoch } = await import(REPO + "/src/web-session.ts"), { buildSessionCookie } = await import(REPO + "/src/web-auth.ts");
const fm: any = new FleetManager(dir), quiet = () => {};
fm.healthPortRetried = true; fm.logger = { info: quiet, warn: quiet, error: (...a: unknown[]) => console.error("error", ...a.map(x => (x as Error)?.message ?? JSON.stringify(x)).slice(0, 2)), debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
fm.notifyFleetError = () => true; fm.loadConfig(join(dir, "fleet.yaml"));
fm.lifecycle = { isPaused: () => false, hasWorkLease: () => false, wakeInFlight: () => false, daemons: new Map() };
const status = new Map(made.map(i => [i.name, i.status ?? "running"]));
fm.getInstanceStatus = (n: string) => status.get(n) ?? "running";

// ── What each agent runs on ──
const LEVELS = ["low", "medium", "high", "xhigh", "max"];
const MODELS: Record<string, Array<[id: string, label: string, note: string, levels: string[] | null]>> = {
  "claude-code": [["claude-opus-5-6", "Opus 5.6", "最強，適合複雜、長時間的工作", LEVELS], ["claude-sonnet-5-6", "Sonnet 5.6", "速度與品質兼顧，適合日常工作", LEVELS], ["claude-haiku-5-5", "Haiku 5.5", "最快，適合簡單、大量的工作", null], ["claude-fable-5-2", "Fable 5.2", "範例：選這個會失敗", LEVELS]],
  codex: [["gpt-5.8-codex", "GPT-5.8 Codex", "最強", ["low", "medium", "high", "xhigh"]], ["gpt-5.8-mini", "GPT-5.8 mini", "較快", ["low", "medium", "high"]]],
  "kiro-cli": [["auto", "Auto", "由 Kiro 決定", null], ["claude-sonnet-5-6", "Sonnet 5.6", "日常工作", ["low", "medium", "high"]]],
  antigravity: [["gemini-3.5-pro", "Gemini 3.5 Pro", "最強", null], ["gemini-3.5-flash", "Gemini 3.5 Flash", "較快", null]],
  grok: [["grok-5", "Grok 5", "最強", null]], opencode: [["big-pickle", "Big Pickle", "", null]], muse: [["muse-spark-1.3", "Muse Spark 1.3", "", null]],
};
const ACCOUNTS: Record<string, Array<[profile: string | null, week: number]>> = { "claude-code": [[null, 82], ["work-team", 57], ["avery", 12]], codex: [[null, 9], ["lab", 46]], "kiro-cli": [[null, 31], ["lab", 4]] };
type State = { backend: string; model: string; effort: string | null; account: string | null; ctx: number; busy: number };
const state = new Map<string, State>(made.map((i, n) => { const [id, , , levels] = MODELS[i.backend][0]; return [i.name, { backend: i.backend, model: id, effort: levels ? "high" : null, account: ACCOUNTS[i.backend]?.[n % 2]?.[0] ?? null, ctx: (n * 17) % 90, busy: 0 }]; }));
state.get("always-busy")!.busy = Infinity; state.get("with-sub-topics")!.effort = null;   // one that nobody set: 「High（預設）」
const modelOf = (s: State) => MODELS[s.backend].find(m => m[0] === s.model) ?? MODELS[s.backend][0];
const real = fm.getUiStatus.bind(fm);
fm.getUiStatus = () => {
  const frame = real() as { instances: any[] };
  for (const i of frame.instances) {
    const s = state.get(i.name) ?? state.get(i.parent); if (!s) continue;
    const m = modelOf(s), working = s.busy > Date.now() && i.status === "running" && !i.parent;
    Object.assign(i, { backend: s.backend, model: `${m[1]} (${m[0]})`, model_source: "live", effort: m[3] ? s.effort : null, effort_source: m[3] ? (s.effort ? "instance" : "unset") : null, effort_supported: !!m[3], effort_observed: m[3] && !s.effort ? "high" : null, account: s.account, context_pct: s.ctx,
      state: working ? "working" : "idle", execution_state: working ? "working" : "idle" });
  }
  return frame;
};
fm.getInstanceExecutionState = (n: string) => ((state.get(n)?.busy ?? 0) > Date.now() ? "working" : "idle");
const changed = () => { fm.statusShared = null; fm.markStatusDirty(); };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const ok = (body: unknown) => ({ status: 200, body });
const models = (backend: string, current: string | null, effort: string | null, prefix = "") => ({ current: current && prefix + current, options: MODELS[backend].map(([id, label, note, levels]) => ({ id: prefix + id, label: note ? `${label} — ${note}` : label, ...(levels ? { effort: { levels, current: levels.includes(effort ?? "") ? effort : "high" } } : {}) })) });
const TOKEN = "a".repeat(32);
fm.webCommand = async ({ instance, command, args, confirm }: { instance: string; command: string; args?: string; confirm?: string }) => {
  const s = state.get(instance); if (!s) return { status: 404, body: { error: "這是範例 Agent，沒有這個指令。" } };
  const a = (args ?? "").trim().split(/\s+/).filter(Boolean);
  if (command === "model") {
    if (!a.length) return ok({ choices: models(s.backend, s.model, s.effort) });
    await wait(700);
    if (a[0] === "claude-fable-5-2") return ok({ error: "這個帳號現在不能用 Fable 5.2（範例錯誤）。" });
    s.model = a[0]; changed(); return ok({ text: `✅ ${instance} 已切換到 ${modelOf(s)[1]}。` });
  }
  if (command === "effort") {
    const levels = modelOf(s)[3]; if (!levels) return ok({ error: "這個模型沒有推理強度可選。" });
    if (!a.length) return ok({ choices: { current: s.effort, options: levels.map(id => ({ id, label: id })) } });
    await wait(500); s.effort = a[0]; changed(); return ok({ text: `✅ ${instance} 的推理強度已設為 ${a[0]}。` });
  }
  if (command === "backend") {
    if (a[0] === "@account") { await wait(1200); s.account = a[1] === "default" ? null : a[1]; changed(); return ok({ text: "ok" }); }
    if (!a.length) return ok({ choices: { step: "backend", current: s.backend, options: ["claude-code", "codex", "kiro-cli", "antigravity", "grok"].map(id => ({ id, label: id })) } });
    if (!MODELS[a[0]]) return ok({ error: "沒有安裝這個 CLI。" });
    if (a.length === 1) return ok({ choices: { step: "model", ...models(a[0], null, null, `${a[0]} `) } });
    const levels = MODELS[a[0]].find(m => m[0] === a[1])?.[3];
    if (a.length === 2 && levels) return ok({ choices: { step: "effort", current: null, options: levels.map(l => ({ id: `${a[0]} ${a[1]} ${l}`, label: l })) } });
    if (confirm !== TOKEN && !(args ?? "").endsWith(" @yes")) return ok({ confirm: { token: TOKEN, message: `要把 ${instance} 從 ${s.backend} 切換到 ${a[0]} 嗎？\n⚠️ ${instance} 會重新啟動。\n⚠️ 對話不會跨後端延續：${instance} 會開一個全新的工作階段。` } });
    await wait(1500); Object.assign(s, { backend: a[0], model: a[1], effort: levels ? a[2] ?? "high" : null, account: null, ctx: 2 }); changed();
    return ok({ text: `✅ ${instance} 現在使用 ${a[0]}（模型：${a[1]}）。已用全新的工作階段重新啟動。` });
  }
  if (command === "ctx") return ok({ text: `上下文已使用 ${s.ctx}%（範例）` });
  if (command === "compact") { s.ctx = 8; changed(); return ok({ text: "已送出 /compact（範例）", sent: true }); }
  if (command === "clear") { s.ctx = 0; changed(); return ok({ text: "已清空對話（範例）", sent: true }); }
  return ok({ text: `/${command}：這是預覽，沒有真的執行。` });
};
fm.accountsView = async () => ({ clis: Object.entries(ACCOUNTS).map(([backend, rows]) => ({ backend, profiles: true, fleetDefault: null, rows: rows.map(([profile, week]) => ({ scope: { kind: "host" }, profile, state: "signed_in", week, agents: [], rooms: [] })) })) });
fm.deliverHumanToInstance = async (name: string) => {
  const s = state.get(name); if (!s) return true;
  if (s.busy !== Infinity) s.busy = Date.now() + 5000; changed();
  setTimeout(() => { if (s.busy !== Infinity) s.busy = 0; fm.emitSseEvent("message", { instance: name, sender: name, role: "agent", text: "這是預覽頁的範例回覆。你可以在我回覆的時候試著換模型、推理強度、帳號或 CLI。", ts: new Date().toISOString() }); changed(); }, 5000);
  return true;
};

// ── Two open sub-topics, and something to read ──
SUBS.forEach(([title, st], k) => { fm.fleetConfig.instances[`with-sub-topics-sub${k + 1}`] = { working_directory: dir, backend: "claude-code", parent: "with-sub-topics", display_name: title, sub_topic: { title, state: st, folder: "shared", started_by: "person", started_at: new Date(Date.now() - 3_600_000 * (k + 1)).toISOString() } }; });
const TALK: Array<["user" | "agent", string]> = [["user", "昨天的測試結果怎麼樣？"], ["agent", "全部通過，共 1,284 個。最慢的一組是瀏覽器測試，花了 6 分 12 秒。\n\n- 登入流程：42 個\n- 聊天畫面：318 個\n- 設定頁：205 個"], ["user", "登入頁的重寫可以開始了嗎？"], ["agent", "可以。我建議分成兩步：\n\n1. 先換版面，流程不動。\n2. 再把錯誤訊息改成白話。\n\n第一步大約會動到 6 個檔案。"], ["user", "好，先做第一步。"], ["agent", "已經開始。做完會把前後的畫面貼上來給你看。"]];
for (const i of made) TALK.forEach(([role, text], n) => fm.emitSseEvent("message", { instance: i.name, sender: role === "user" ? "Alex 林" : i.name, role, text, ts: new Date(Date.now() - (TALK.length - n) * 240_000 - state.get(i.name)!.ctx * 60_000).toISOString() }));

// ── Serve: /try signs this browser in to the sample Fleet and opens the first case ──
fm.initializeWebAuthTokens(); fm.startHealthServer(PORT); fm.initializeWebSessions();
for (let n = 0; n < 100 && !fm.healthServerListening; n++) await wait(100);
const server = fm.healthServer, at = server?.address?.();
if (!at || at.address !== "127.0.0.1" || at.port !== PORT) { console.error(`port ${PORT} could not be used`); bye(1); }
fm.webPrefs.write("operator", new Map<string, unknown>([["lang", process.env.PREVIEW_LANG ?? "zh-TW"]]));
// The Usage panel's numbers, invented too: the real reader would look for CLIs on this computer.
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString(), CLI_NAME: Record<string, string> = { "claude-code": "Claude", codex: "Codex", "kiro-cli": "Kiro" };
const usage = () => ({ fetchedAt: new Date().toISOString(), providers: Object.entries(ACCOUNTS).flatMap(([backend, rows]) => rows.map(([profile, week]) => ({ id: profile ? `${CLI_NAME[backend].toLowerCase()}:${profile}` : CLI_NAME[backend].toLowerCase(), name: `${CLI_NAME[backend]} (${profile ?? "default"})`,
  ...(profile ? { profile } : { defaultLogin: true }), backend, status: "ok", plan: null, metrics: [{ label: "Session", type: "percent", used: Math.round(week / 3), resetsAt: inHours(3) }, { label: "Weekly", type: "percent", used: week, resetsAt: inHours(60) }] }))) });
const listeners = server.listeners("request") as Array<(req: any, res: any) => void>; server.removeAllListeners("request");
server.on("request", (req: any, res: any) => {
  if (req.method === "GET" && req.url.split("?")[0] === "/try") {
    const { sessionId, record } = fm.webSessions.create({ tier: "admin", surface: "local", label: "Preview", tokenEpoch: tokenEpoch(fm.webToken), host: true });
    // A page that moves on by itself, not a redirect: the session cookie is SameSite=Strict, so a link clicked in a chat app would arrive without it.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": buildSessionCookie(sessionId, false, (record.absoluteExpiry - record.created) / 1000, fm.webToken), "cache-control": "no-store" });
    res.end('<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/ui/chat/web-chat-dev"><title>Preview</title>'); return;
  }
  if (req.method === "GET" && req.url.split("?")[0] === "/api/ai-usage") { res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(usage())); return; }
  for (const fn of listeners) fn.call(server, req, res);
});
console.log(`PREVIEW READY http://127.0.0.1:${PORT}/try  agents ${made.length}  folder ${dir}  ends in ${HOURS} h`);
