// ui-gate: {"name": "Core pages: overflow, contrast, tap size, focus (M-5696)", "hp": 19771}
// The page gate (smoke-fixture/page-gate.mts: what it checks, its list of known gaps, GATE, PAGES and ALLOW_UPDATE) on the
// ten Core pages (design report, gap 8): sign-in, a chat, Needs you, notices, search, an agent's details, its log, its
// terminal view, a Windows agent and the setup wizard's first step. Known gaps: ui-gate-core-allowlist.json.
//
// A real Chrome on the shared fixture (the product's own web server from an in-process FleetManager, a scratch home,
// loopback only; no fleet start). Content: the fixture's people, agents and chat; Needs you from a real task board; notices
// and search from the product's own stores. Four answers are fixed instead, because the fixture runs no CLI: the terminal's
// text, the log's steps, a Windows agent with two turns, and what the setup wizard found on the computer.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [GATE=ci|full] [PAGES=chat,view] [CHROME=<chrome binary>] \
//   FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/smoke/smoke-core-ui-gate-m5696.mts
import { join } from "node:path";
import { bootFixture, seedChat, seedIdentityColors, seedWidgets, type MatrixCase } from "../smoke-fixture/index.mts";
import type { CorePage } from "../smoke-fixture/gate-pages.mts";
import { fixAnswers, press, runPageGate, type GatePage } from "../smoke-fixture/page-gate.mts";

const REPO = process.env.REPO!;
process.env.AGEND_REMOTE_RUNTIME = "1";   // the Windows agent's page exists only with it
const fx = await bootFixture({ port: Number(process.env.HP ?? 19771), instances: 8, classic: false });
const fm = fx.fm;
const agents = fx.instances.filter((i) => !i.general).map((i) => i.name);
const A = agents[0]!, B = agents[1]!;
const WIN_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";

// ── Content ──────────────────────────────────────────────────────────────────
await seedChat(fx, [A], 24);
seedIdentityColors(fx, [A, B]);
await seedWidgets(fx, A);
// Needs you: one card waiting for the person's confirmation and one blocked on a question (as smoke-2246-needs).
const { Scheduler, DEFAULT_SCHEDULER_CONFIG } = await import(REPO + "/src/scheduler/index.ts");
const { deriveNeedsYou } = await import(REPO + "/src/needs-you.ts");
fm.scheduler?.db.close();
fm.scheduler = new Scheduler(join(fm.dataDir, "scheduler-core-gate.db"), () => {}, DEFAULT_SCHEDULER_CONFIG, (n: string) => !!fm.fleetConfig.instances[n]);
fm.attachTaskBoard(fm.scheduler.db);
fm.needsYouItems = () => deriveNeedsYou({ prompts: [], instances: [], deliveries: [], tasks: fm.needsYouTasks(), ownerOf: () => undefined });
{
  const person = { kind: "person", name: "Demo Person" }, agent = { kind: "instance", name: A }, board = fm.scheduler.db.board;
  const [review, blocked] = board.createCards(person, { cards: [
    { title: "Serve the weekly leaderboard for every region 提供每週各地區的排行榜", assignee: A, acceptance: ["Resets every Monday"] },
    { title: "Archive last season 封存上一季", assignee: A }] }).cards;
  board.moveCard(agent, review!.code, "claimed"); board.moveCard(person, review!.code, "review");
  board.moveCard(agent, blocked!.code, "claimed"); board.moveCard(agent, blocked!.code, "blocked", { reason: "Which season goes? 要歸檔哪一季？" });
}
// Notices, as a Fleet without a chat app keeps them (the fixture has no connection).
const { t, setLocale } = await import(REPO + "/src/locale.ts");
function seedNotices(lang: MatrixCase["lang"]): void {
  setLocale(lang);
  fm.recordWebNotice("update", t("update.available_web_only", "v2.5.1", "v2.5.0"));
  fm.notifyInstanceTopic(A, t("inst.crashed_respawned", A));
  fm.notifyInstanceTopic(B, lang === "zh-TW" ? `⏳ ${B}：用量已達上限，18:00 重置。` : `⏳ ${B}: usage limit reached, resets at 18:00.`);
}
// Search: the product's index over the seeded chat.
fm.startSearchIndex(fm.fleetConfig);
for (let i = 0; i < 200 && fm.searchIndex?.status() !== "ready"; i++) await new Promise((done) => setTimeout(done, 50));
if (fm.searchIndex?.status() !== "ready") throw new Error(`the search index is not ready: ${fm.searchIndex?.status()}`);
for (const [who, text] of [["user", "Please move the nginx reverse proxy on staging to TLS 1.3 and reload it."], ["agent", "Done: nginx on staging now only offers TLS 1.3. 設定已測試並重新載入。"]] as const) {
  fm.emitSseEvent("message", { instance: A, sender: who === "user" ? "Alex 林" : A, role: who, text, ts: new Date(Date.now() - 3 * 3600_000).toISOString() });
}

const now = Date.now();
const STEPS = [
  { id: "s1", turn: "t1", ts: now - 90_000, kind: "user", body: "請幫我檢查部署前的清單，並標出還沒完成的項目。" },
  { id: "s2", turn: "t1", ts: now - 80_000, kind: "tool", tool: "Bash", cat: "run", subject: "npm run build --workspace=packages/dashboard -- --mode production", input: "npm run build", status: "done", durationMs: 42_000, exitCode: 0, body: "built in 41.8s" },
  { id: "s3", turn: "t1", ts: now - 30_000, kind: "tool", tool: "Read", cat: "read", subject: "/home/demo/projects/dashboard/src/components/ReleaseChecklist.tsx", status: "failed", durationMs: 120, body: "File not found" },
  { id: "s4", turn: "t1", ts: now - 20_000, kind: "assistant", body: "The build passes. Two items are still open: the changelog and the rollback plan." },
];
const TERMINAL = ["$ npm test", " RUN  v4.1.12 /home/demo/projects/dashboard", "", " ✓ src/checklist.test.ts (12 tests) 84ms", " ✓ src/release.test.ts (31 tests) 210ms", "",
  " Test Files  2 passed (2)", "      Tests  43 passed (43)", "", "› 所有測試都通過了，接著更新變更紀錄。"].join("\n");
const WINDOWS_AGENT = { id: WIN_ID, name: "windows-release-builder", cli: "codex", model: "gpt-6.1", cwd: "C:\\Users\\demo\\source\\repos\\dashboard-installer", sandbox: "read-only",
  description: "Builds and checks the Windows installer. 負責 Windows 安裝檔的建置與檢查。", activeId: null, blocked: false, turns: [
    { id: "w1", prompt: "Which files would the installer replace?", output: "12 files under C:\\Program Files\\Dashboard.\nNothing outside that folder.", status: "completed" },
    { id: "w2", prompt: "請列出缺少的簽章。", output: "", error: "The task was stopped after five minutes.", status: "failed" }] };
const WIZARD_ENV = { backends: ["claude-code", "codex"], channels: [], has_fleet: true, first_general: false, workspaces_dir: "/home/demo/.agend/workspaces",
  agents: agents.slice(0, 3).map((name) => ({ name, backend: "claude-code", working_directory: "/home/demo/projects/dashboard" })) };
const asked = fixAnswers(fx, [
  { is: (p) => p.startsWith("/api/pane/"), type: "text/plain; charset=utf-8", body: TERMINAL, headers: { "X-Pane-Cols": "120", "X-Pane-Rows": "36" } },
  { is: (p) => p === "/ui/steps", type: "application/json", body: JSON.stringify({ enabled: true, supported: true, backend: "claude-code", steps: STEPS, events: [], key: "core-gate", after: null, before: null }) },
  { is: (p) => p === `/ui/windows-cli/agents/${WIN_ID}`, type: "application/json", body: JSON.stringify({ agent: WINDOWS_AGENT }) },
  { is: (p) => p === "/api/settings/quickstart/environment", type: "application/json", body: JSON.stringify(WIZARD_ENV) },
]);

// ── Pages ────────────────────────────────────────────────────────────────────
const PAGES: Record<CorePage, GatePage> = {
  signin: { root: "main.signin-card", ready: "#code", path: "/signin", signedOut: true },
  chat: { root: ".panel.p-chat", ready: ".p-chat .msg", path: `/ui/chat/${encodeURIComponent(A)}`,
    scrolls: ".aw-chat_header" },   // the agent's own widget bar
  needs: { root: ".panel.p-needs", ready: ".p-needs .n-item", path: "/ui/needs" },
  notices: { root: ".panel.p-notices", ready: ".p-notices .n-item.notice", path: "/ui/notices" },
  search: { root: "dialog.search-dlg", ready: "dialog.search-dlg [role=option]", path: "/ui/needs", act: async (page, c) => {
    await page.waitForSelector(".p-needs .n-item", { timeout: 15_000 });
    await press(page, c, c.device === "phone" ? ".p-needs .panel-head .sb-search" : ".side-search");
    await page.locator("dialog.search-dlg .search-input").fill("nginx");
  } },
  // On a phone an agent's details open on the list of their sections; the overview is one tap away.
  details: { root: ".panel.p-details", ready: ".p-details .panel-body :is(.card, dl, section)", path: `/ui/fleet/agent/${encodeURIComponent(A)}`,
    act: async (page, c) => { if (c.device === "phone") await press(page, c, ".p-details .s-nav-group a, .p-details .s-nav-group button"); } },
  "details-list": { root: ".panel.p-details", ready: ".p-details .s-nav-group a, .p-details .s-nav-group button", path: `/ui/fleet/agent/${encodeURIComponent(A)}`, only: "phone" },
  log: { root: ".panel.p-log", ready: ".p-log .log-list > *", path: `/ui/log/${encodeURIComponent(A)}` },
  view: { root: ".panel.p-view", ready: ".p-view .v-pre:not(:empty)", path: `/view/${encodeURIComponent(A)}` },
  "windows-agent": { root: ".panel.p-windows-agent", ready: ".p-windows-agent .windows-agent-turn", path: `/ui/windows-agents/${WIN_ID}` },
  "setup-wizard": { root: "dialog[open]", ready: "dialog[open] #wz-agent, dialog[open] #wz-be", path: "/settings/agents", act: async (page, c) => {
    await page.waitForSelector(".p-settings .panel-head .btn:not(:disabled)", { timeout: 15_000 });
    await press(page, c, ".p-settings .panel-head .btn.btn-ghost.btn-sm");
  } },
};

await runPageGate({ smoke: "smoke-core-ui-gate-m5696", title: "Core", list: "scripts/manual/smoke/ui-gate-core-allowlist.json", fx, pages: PAGES,
  beforeCase: (c) => seedNotices(c.lang),
  // A page whose fixed answer nobody asked for drew something else than what this file says it measures.
  afterCase: (c, check) => { if (!process.env.PAGES) check(`${c.device}-${c.theme}-${c.lang}:answers`, asked.size === 4, [...asked]); } });
