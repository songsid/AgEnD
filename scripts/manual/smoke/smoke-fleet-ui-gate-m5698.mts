// ui-gate: {"name": "Fleet pages: overflow, contrast, tap size, focus (M-5698)", "hp": 19773}
// The page gate (smoke-fixture/page-gate.mts: what it checks, its list of known gaps, GATE, PAGES and ALLOW_UPDATE) on the
// nine Fleet pages (design report, gap 8): tasks (the overview, and a project's board), schedules, teams, the org chart
// (a desktop's canvas, a phone's list), skills, cache, usage, authorizations and host health. Known gaps: ui-gate-fleet-allowlist.json.
//
// A real Chrome on the shared fixture (the product's own web server from an in-process FleetManager, a scratch home,
// loopback only; no fleet start). Tasks and schedules come from a real scheduler database, teams and agents from the
// fixture, usage from the product's own report over made-up ledgers. Made up whole, because the fixture has no agent
// transcripts, no monitored computer and no contact requests: the cache report, host health and the authorizations.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [GATE=ci|full] [PAGES=usage,cache] [CHROME=<chrome binary>] \
//   FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/smoke/smoke-fleet-ui-gate-m5698.mts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, seedIdentityColors } from "../smoke-fixture/index.mts";
import type { FleetPage } from "../smoke-fixture/gate-pages.mts";
import { runPageGate, type GatePage } from "../smoke-fixture/page-gate.mts";
import type { FixedAnswer } from "../smoke-fixture/page-gate-watch.mts";

const REPO = process.env.REPO!;
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 19773), instances: 12, classic: false });
const fm = fx.fm;
const agents = fx.instances.filter((i) => !i.general).map((i) => i.name);
const [A, B, C, D] = agents as [string, string, string, string];
const HOUR = 3_600_000, DAY = 24 * HOUR, GiB = 1024 ** 3, now = Date.now();
seedIdentityColors(fx, [A, B, C]);

// ── Tasks and schedules: the product's own scheduler, on a database of its own (no timers started) ───────────────
const { Scheduler, DEFAULT_SCHEDULER_CONFIG } = await import(REPO + "/src/scheduler/index.ts");
fm.scheduler?.db.close();
fm.scheduler = new Scheduler(join(fm.dataDir, "scheduler-fleet-gate.db"), () => {}, DEFAULT_SCHEDULER_CONFIG, (n: string) => !!fm.fleetConfig.instances[n]);
fm.attachTaskBoard(fm.scheduler.db);
const person = { kind: "person", name: "Demo Person" }, board = fm.scheduler.db.board;
const project = board.createProject(person, { name: "Weekly leaderboard 每週排行榜", description: "Rankings for every region, reset on Mondays. 各地區的排名，每週一重置。" });
{
  const cards = board.createCards(person, { project: project.id, cards: [
    { title: "Serve the weekly leaderboard for every region 提供每週各地區的排行榜", assignee: A, priority: "urgent", size: "M", acceptance: ["Resets every Monday", "Shows the top 100"] },
    { title: "Archive last season 封存上一季", assignee: B, priority: "high", size: "S" },
    { title: "Check the season-end totals against the database 核對賽季結算", assignee: C, size: "L" },
    { title: "Write the release note 撰寫更新說明", assignee: D, priority: "low" },
    { title: "Remove the old ranking page 移除舊的排名頁", assignee: null }] }).cards;
  const [review, blocked, claimed, done] = cards;
  const agent = (name: string) => ({ kind: "instance", name });
  const subs = board.createCards(person, { parent: claimed.code, cards: [{ title: "Export one region 匯出一個地區", assignee: C }, { title: "Compare the totals 比對總數", assignee: C }] }).cards;
  board.moveCard(agent(A), review.code, "claimed"); board.moveCard(person, review.code, "review");
  board.moveCard(agent(B), blocked.code, "claimed"); board.moveCard(agent(B), blocked.code, "blocked", { reason: "Which season goes? 要歸檔哪一季？" });
  board.moveCard(agent(C), subs[0].code, "claimed");   // its main card follows it
  board.moveCard(agent(D), done.code, "claimed"); board.moveCard(person, done.code, "done", { result: "Published. 已發佈。" });
  board.createCards(person, { cards: [{ title: "A card in no project 不屬於任何專案的卡片", assignee: A }] });
  const s = { source: "general", reply_chat_id: "web", reply_thread_id: null, timezone: "Asia/Taipei" }, db = fm.scheduler.db;
  db.create({ ...s, cron: "0 9 * * 1-5", target: A, label: "Morning check of every open pull request 早上檢查待審的 PR", message: "List the open pull requests." });
  db.create({ ...s, cron: "*/30 * * * *", target: B, message: "Look at the staging error rate, and say something only when it is above one percent. 只在錯誤率超過 1% 時回報。", silent: true });
  db.create({ ...s, at: new Date(now + 3 * DAY).toISOString(), target: C, label: "Season end 賽季結束", message: "Freeze the ranking." });
  db.update(db.create({ ...s, cron: "0 0 1 * *", target: D, label: "Monthly archive 每月封存", message: "Archive the logs." }).id, { enabled: false });
}

// ── Skills: the product's own reader, over two agents' folders and a home folder made here (never this computer's) ──
{
  const { SkillInventory } = await import(REPO + "/src/skill-inventory.ts");
  const home = join(fm.dataDir, "skills-home"), folder = (name: string) => fm.fleetConfig.instances[name].working_directory as string;
  const skill = (dir: string, name: string, description: string, header = "", body = "1. Read the list.\n2. Write the note.\n") => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n${header}---\n\n${body}`); };
  skill(join(folder(A), ".claude/skills"), "release-notes", "Write the release notes from the merged changes. 從已合併的變更撰寫更新說明。", "allowed-tools: Bash\n");
  skill(join(folder(B), ".claude/skills"), "page-check", "Check a page on a phone and a desktop before it is sent for review. 送審前檢查手機與桌面的頁面。");
  skill(join(home, ".claude/skills"), "a-name-as-long-as-a-skill-on-this-computer-may-reasonably-have", "Read a spreadsheet. 讀取試算表。", "model: large\n", "Today: !`date`\n");
  fm.skillInventory = new SkillInventory({ home });
}

// ── Usage: the product's report over made-up ledgers (a priced model, one without a price, days without data) ──────
const { buildUsageReport } = await import(REPO + "/src/usage-report.ts");
const { addTurn, emptyLedger } = await import(REPO + "/src/cache-ledger.ts");
const { emptyDays } = await import(REPO + "/src/usage-rollup.ts");
const ledger = (model: string, days: number[], profile = "default") => {
  const l = emptyLedger(), file = { kind: "claude" as const, ino: 1, offset: 0 };
  for (const d of days) for (let i = 0; i < 6; i++) addTurn(l, file, { t: now - d * DAY - i * 20 * 60_000, model, prompt: 90_000, uncached: 2_000, read: 80_000, write5m: 0, write1h: 8_000, write: null, output: 3_500 }, 0, profile);
  return l;
};
const usageInstances = [
  { name: A, backend: "claude-code", team: fx.instances.find((i) => i.name === A)?.team ?? null, status: "ok" as const, ledger: ledger("claude-opus-5-5", [6, 5, 3, 2, 1, 0].reverse()), days: { ...emptyDays(), coverage: [[now - 31 * DAY, now]] as Array<[number, number]> } },
  { name: B, backend: "claude-code", team: null, status: "ok" as const, ledger: ledger("a-model-without-a-listed-price-20261101", [4, 1]), days: { ...emptyDays(), coverage: [[now - 5 * DAY, now]] as Array<[number, number]> } },
  { name: C, backend: "kiro-cli", team: null, status: "credit_billed" as const },
  { name: D, backend: "codex", team: null, status: "no_data" as const },
];
fm.usageReport = async (p: { range: unknown; group: unknown }) => buildUsageReport({ now, zone: "Asia/Taipei", range: p.range, group: p.group, instances: usageInstances,
  messages: p.range && (p.range as { kind?: string }).kind === "hours" ? [] : [{ instance: A, hour: Math.floor((now - DAY) / HOUR) * HOUR, count: 42 }], scanning: { active: true, caughtUp: true, pendingBytes: 12e6, pendingFiles: 3 } } as never);

// ── Cache ────────────────────────────────────────────────────────────────────────────────────────────────────
const sim = (o: Record<string, unknown> = {}) => ({ pastTtl: 0, expired: 0, rewriteTokens: 0, expiryCost: 0, pings: 0, pingCost: 0, tailPings: 0, tailCost: 0, net: 0, priced: true, ...o });
const analysis = (o: Record<string, unknown>) => ({ requests: 1_240, ttlSec: 3600, estimate: false, priced: true, models: ["claude-opus-5-5"], gapBuckets: [100, 10, 3, 1, 1, 0, 2], totalCost: 20, share: 0.095,
  recommendation: { on: false, reason: "never_expired" }, sim: sim(), effectiveTtl: { ttlSec: 3600, fiveMinute: null, basis: "label_1h", sample: 0, misses: 0, rate: null }, writeMix: { "5m": 0, "1h": 4e6 }, ...o });
fm.cacheReport = async (window: string) => ({ window, from: now - 7 * DAY, to: now, pricesChecked: "2026-12-01", priceSources: [], scanning: { active: true, caughtUp: true, pendingBytes: 48e6, pendingFiles: 4 },
  fleet: { expiryCost: 9.3, saving: 0.8, recommended: 1, analysed: 3, priced: false, switchTo1h: 1 },
  instances: [
    { name: A, backend: "claude-code", status: "ok", analysis: analysis({ sim: sim({ pastTtl: 7, expired: 6, rewriteTokens: 6e6, expiryCost: 7.4, pings: 156, pingCost: 15.6, tailPings: 16, tailCost: 1.6, net: -5.8 }), recommendation: { on: false, reason: "costs_more", pingsPerExpiry: 29 } }) },
    { name: B, backend: "claude-code", status: "ok", analysis: analysis({ sim: sim({ pastTtl: 1, expired: 1, rewriteTokens: 1e6, expiryCost: 1.9, pings: 11, pingCost: 1.1, net: 0.8 }), recommendation: { on: true, reason: "saves" } }) },
    { name: C, backend: "codex", status: "ok", analysis: analysis({ ttlSec: 1800, estimate: true, priced: false, share: null, models: ["gpt-6.1-sol"], gapBuckets: [50, 2, 1, 0, 0, 0, 0], sim: sim({ pastTtl: 2, priced: false }) }) },
    { name: D, backend: "kiro-cli", status: "credit_billed" }, { name: agents[4], backend: "claude-code", status: "no_data" }, { name: agents[5], backend: "codex", status: "shared", with: [C] }] });

// ── Host health: a WSL computer with its Windows drive, one open alert, and a history with a gap ───────────────────
const { disabledHostHealth } = await import(REPO + "/src/host-monitoring.ts");
fm.hostHealthSnapshot = () => {
  const at = Date.now(), read = { status: "ok", sampledAt: at, attemptedAt: at };
  return { ...disabledHostHealth(), enabled: true, state: "sampling", platform: "wsl", history: { state: "recording" },
    cpu: { ...read, value: { usedPercent: 96.4, logicalCpus: 12, loadAverage: [11.2, 9.8, 6.1] } },
    memory: { ...read, value: { totalBytes: 32 * GiB, availableBytes: 5 * GiB, availableKind: "estimate", pressure: "elevated", swapTotalBytes: 8 * GiB, swapFreeBytes: 3 * GiB } },
    disks: { ...read, value: { backingDrive: "identified", volumes: [
      { id: "a".repeat(16), roles: ["root", "state"], availableBytes: 100 * GiB, totalBytes: 1007 * GiB, usedPercent: 90, sampledAt: at },
      { id: "b".repeat(16), roles: ["wsl-backing"], drive: "D", availableBytes: 40 * GiB, totalBytes: 931 * GiB, usedPercent: 95.7, sampledAt: at }] } },
    alerts: { state: "ready", needsYou: true, general: true, pending: 0, resolved: [],
      active: [{ key: "cpu", kind: "cpu", level: "warning", revision: 1, value: 96.4, threshold: 90, openedAt: at - 12 * 60_000, updatedAt: at }] } };
};
// The page asks for a byte count by the series' name; any other series is a percentage or a pressure level.
const point = (id: string, i: number) => (/byte|free|available/i.test(id) ? (40 + (i % 7)) * GiB : /pressure/i.test(id) ? 1 + (i % 2) : 30 + ((i * 7) % 60));
fm.hostHistoryQuery = async (_range: unknown, series: unknown) => ({ ok: true, value: { series: (series as string[]).map((id) => ({ id,
  buckets: Array.from({ length: 120 }, (_, i) => (i > 50 && i < 65 ? { average: null, min: null, max: null, count: 0 } : { average: point(id, i), min: point(id, i), max: point(id, i), count: 1 })) })) } });

// ── Authorizations: one request that waits and one that was answered ──────────────────────────────────────────────
const asker = { platform: "host", adapterId: "host", userId: "operator", label: "Example owner 範例擁有者" };
const pending = { id: "R11111111-2222-4333-8444-555555555555", revision: 1, scope: "peer.dispatch", state: "pending", source: A, target: B, sourceGeneration: "one", targetGeneration: "two", verb: "request_information",
  origin: { kind: "human", people: [asker], receiptIds: [], chain: [A, C] }, message: "Please summarize the release checklist and explain which checks are still pending.\n請整理發佈檢查清單，並說明還有哪些項目需要確認。",
  createdAt: new Date(now - 2 * HOUR).toISOString(), expiresAt: new Date(now + 6 * DAY).toISOString(), canDecide: true };
const decided = { ...pending, id: "R22222222-2222-4333-8444-555555555555", state: "delivered", canDecide: false, decidedAt: new Date(now - HOUR).toISOString(), decidedBy: asker };
const ANSWERS: FixedAnswer[] = [{ name: "authorizations", is: (p) => p === "/ui/api/contact-authorizations", type: "application/json", body: JSON.stringify({ items: [pending, decided], nextCursor: null }) }];

// ── Pages ────────────────────────────────────────────────────────────────────────────────────────────────────
// On a phone every page starts with the row of Fleet tabs, which scrolls sideways on purpose (#6034).
const root = ".panel.p-fleet", tabs = ".fleet-phone-tabs";
const PAGES: Record<FleetPage, GatePage> = {
  tasks: { root, scrolls: tabs, ready: ".p-fleet .tb-home .tb-project", path: "/ui/fleet" },
  "task-board": { root, scrolls: `${tabs}, .tb-scroll, .tb-status-seg`, ready: ".p-fleet .tb-board-page [data-tile]", path: `/ui/fleet?tp=${project.id}` },
  schedules: { root, scrolls: tabs, ready: ".p-fleet .row-item.sched", path: "/ui/fleet/schedules" },
  teams: { root, scrolls: tabs, ready: ".p-fleet .row-item .team-edit", path: "/ui/fleet/teams" },
  org: { root, scrolls: `${tabs}, .oc-tools`, pans: ".oc-stage", ready: ".p-fleet :is(.oc-card, .org-node-head)", path: "/ui/fleet/org" },
  skills: { root, scrolls: tabs, ready: ".p-fleet .skill-row", path: "/ui/fleet/skills" },
  cache: { root, scrolls: tabs, ready: ".p-fleet .ch-card", path: "/ui/fleet/cache" },
  usage: { root, scrolls: `${tabs}, .us-scroll`, ready: ".p-fleet .us-table .us-row", path: "/ui/fleet/usage" },
  // The fixture has no requests from outside agents: the page asks, gets a 404, and shows no section for them.
  authorizations: { root, scrolls: tabs, ready: ".p-fleet .contact-ticket", path: "/ui/fleet/authorizations", expected404: "/ui/api/request-contact-authorizations" },
  "host-health": { root, scrolls: tabs, ready: ".p-fleet .host-chart svg", path: "/ui/fleet/host-health" },
};

await runPageGate({ smoke: "smoke-fleet-ui-gate-m5698", title: "Fleet", list: "scripts/manual/smoke/ui-gate-fleet-allowlist.json", fx, pages: PAGES, answers: ANSWERS });
