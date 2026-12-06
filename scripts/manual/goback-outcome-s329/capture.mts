/**
 * S-329 real-app captures (owned web fixture; no Fleet/CLI starts, accounts, npm or external services): the update line
 * after a web Go back's restart, on the real app shell and its real GET /ui/update. What a capture can't have here is
 * added to that answer: the outcome (a real one needs a go-back attempt in a journal) and, for the refusal, the progress
 * and the log. The refusal's text is the real one, made by watchUpdateLaunch for a Go back updater that exits 1.
 *   1 went back, a tab still on the version it left (Reload) · 2 went back, reloaded · 3 rolled back ·
 *   4 refused before the restore (its line, then the log dialog) · 5 the fallback (no outcome in the journal) ·
 *   6 a tab on the newer version, the fleet back on the older one with no record (a target without S-329)
 * Desk light en and phone dark zh-TW.
 *   CHROME=<chromium> PW_DIR=<playwright-core> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/goback-outcome-s329/capture.mts
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, mounted } from "../smoke-fixture/index.mts";

const OUT = process.env.OUT!, REPO = process.env.REPO!;
mkdirSync(OUT, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const shot = async (page: any, name: string) => {
  await page.waitForTimeout(400);
  const path = `s329-${name}.png`;
  const leaks = await page.evaluate(`[...document.body.innerText.matchAll(/\\/tmp\\/[^\\s]*/g)].map((m) => m[0])`) as string[];
  check(`${name}: no host path on screen`, leaks.length === 0, leaks);
  await page.screenshot({ path: join(OUT, path) });
  receipt.pictures.push({ path, sha256: createHash("sha256").update(readFileSync(join(OUT, path))).digest("hex") });
};

const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "general", general: true, backend: "claude-code", displayName: "General", status: "running" },
  { name: "dev", backend: "claude-code", displayName: "Example helper", status: "running" },
] });
const fm = fx.fm;
const launches: string[] = [];
fm.launchInstalledUpdate = async (origin: string) => { launches.push(origin); return null; };
const NEW = fm.runningAgendVersion() as string;
const OLD = (() => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(NEW)!; const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return pat > 0 ? `${maj}.${min}.${pat - 1}` : `${maj}.${Math.max(0, min - 1)}.0`; })();
if (OLD === NEW) throw new Error(`no earlier version than ${NEW} to show`);
const STARTED = Date.now() - 120_000;

// The refusal's real text: watchUpdateLaunch for a Go back updater that exits 1 after its log says why (in the fleet's language).
const { watchUpdateLaunch, updateLogPath } = await import(REPO + "/src/update-launch.ts");
const { setLocale } = await import(REPO + "/src/locale.ts");
const refusal = (zh: boolean): string => {
  setLocale(zh ? "zh-TW" : "en");
  const log = updateLogPath(fx.dir);
  writeFileSync(log, `--- Go back ---\n  ✗ Not gone back to v${OLD}: the update's Go back window has ended — nothing was changed.\n`);
  let text = ""; const child = new EventEmitter();
  watchUpdateLaunch(child as never, (m: string) => { text = m; }, log, 0, undefined, true);
  child.emit("exit", 1, null);
  setLocale("en");
  return text.replace(fx.dir, "~/.agend");
};

type Shape = { current: string; goBackResult?: unknown; progress?: unknown; log?: { text: string; error: string } };
let shape: Shape = { current: NEW };
const W = (zh: boolean, en: string, zhText: string) => (zh ? zhText : en);
const lineText = async (page: any) => page.evaluate(`(document.querySelector(".update-line") || {}).innerText || ""`) as Promise<string>;
const buttons = async (page: any) => page.evaluate(`[...document.querySelectorAll(".update-line button")].map((b) => ({ t: (b.innerText || b.getAttribute("aria-label") || "").trim(), h: Math.round(b.getBoundingClientRect().height) }))`) as Promise<{ t: string; h: number }[]>;
const waitFor = async (page: any, expr: string, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await page.evaluate(expr)) return true; await page.waitForTimeout(100); } return false; };
const scroll = async (page: any) => page.evaluate(`({ w: innerWidth, s: document.documentElement.scrollWidth })`);
const refresh = async (page: any) => { await page.evaluate(`import("/assets/app-update.js").then((m) => m.refreshUpdate())`); await page.waitForTimeout(500); };

async function walk(c: any) {
  const tag = caseName(c), zh = c.lang === "zh-TW", phone = c.device === "phone";
  const LOG = W(zh, "See the full log", "看完整紀錄"), RELOAD = W(zh, "Reload", "重新載入"), X = W(zh, "Dismiss", "關閉");
  shape = { current: NEW };
  const { page, ctx } = await fx.page(c, { path: "/ui/fleet" });
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.route("**/ui/update", async (route: any) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch(); const real = res.status();
    let body: any = {}; try { body = await res.json(); } catch { /* checked below */ }
    if (real !== 200 || body.admin !== true) check(`GET /ui/update is the real admin answer`, false, { real, admin: body.admin });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...body, current: shape.current, offer: null, goBack: null, progress: shape.progress ?? null, ...(shape.goBackResult ? { goBackResult: shape.goBackResult } : { goBackResult: null }) }) });
  });
  await page.route("**/ui/update/log", async (route: any) => route.fulfill({ json: shape.log ?? { text: "", error: "" } }));
  const open = async () => { await page.goto(fx.base + "/ui/fleet"); await mounted(page, 30000); await page.waitForTimeout(800); };
  const common = async (n: string) => {
    const sc = await scroll(page); check(`${tag} ${n}: no sideways scroll`, sc.s <= sc.w, sc);
    if (phone) { const b = await buttons(page); check(`${tag} ${n}: buttons are 44 px`, b.every((x) => x.h >= 44), b); }
  };
  try {
    // 1 went back, on a tab that loaded the version it left: the tab opens on NEW, then the fleet comes back on OLD.
    await open();
    shape = { current: OLD, goBackResult: { startedAt: STARTED, outcome: "went-back", version: OLD, installed: NEW } };
    await refresh(page);
    let text = await lineText(page);
    check(`${tag} 1: went back, its data, Reload this tab`, text.includes(W(zh, `AgEnD went back to v${OLD}.`, `AgEnD 已退回 v${OLD}。`))
      && text.includes(W(zh, `Its data is as it was just before v${NEW} was installed.`, `資料已回到安裝 v${NEW} 之前的樣子。`))
      && text.includes(W(zh, `Reload this tab to use v${OLD}.`, `重新載入這個分頁即可使用 v${OLD}。`)), text);
    check(`${tag} 1: never "updated"`, !text.includes(W(zh, "is updated to", "已更新到")), text);
    let b = await buttons(page);
    check(`${tag} 1: Reload and Dismiss`, JSON.stringify(b.map((x) => x.t)) === JSON.stringify([RELOAD, X]), b);
    await common("1"); await shot(page, `${tag}-1-went-back-reload`);
    // 2 went back, the tab reloaded on OLD: no Reload.
    await open();
    text = await lineText(page);
    check(`${tag} 2: went back, its data, no reload sentence`, text.includes(W(zh, `AgEnD went back to v${OLD}.`, `AgEnD 已退回 v${OLD}。`)) && !text.includes(W(zh, "Reload this tab", "重新載入這個分頁")), text);
    b = await buttons(page);
    check(`${tag} 2: Dismiss only`, JSON.stringify(b.map((x) => x.t)) === JSON.stringify([X]), b);
    await common("2"); await shot(page, `${tag}-2-went-back`);
    // 3 rolled back: back on NEW.
    shape = { current: NEW, goBackResult: { startedAt: STARTED + 1, outcome: "rolled-back", version: OLD, installed: NEW } };
    await open();
    text = await lineText(page);
    check(`${tag} 3: did not finish, back on the version it was on, nothing changed`, text.includes(W(zh, "Going back did not finish.", "退回沒有完成。"))
      && text.includes(W(zh, `AgEnD is back on v${NEW}, as it was before you chose Go back. Nothing was changed.`, `AgEnD 已回到 v${NEW}，和你選擇退回之前一樣，沒有任何變更。`)), text);
    b = await buttons(page);
    check(`${tag} 3: the log and Dismiss, no Try again`, JSON.stringify(b.map((x) => x.t)) === JSON.stringify([LOG, X]), b);
    await common("3"); await shot(page, `${tag}-3-rolled-back`);
    // 4 refused before the restore: the fleet's own failed receipt, then the log dialog with the updater's words.
    const words = refusal(zh);
    check(`${tag} 4: the refusal never says try the update again`, !/try the update again|再試一次更新|\/update could not complete|\/update 未完成/.test(words)
      && words.startsWith(W(zh, "Go back did not start. Nothing was changed.", "退回沒有開始，沒有任何變更。")), words);
    shape = { current: NEW, progress: { stage: "failed", failed_stage: "preparing", cause: "other", started_at: STARTED + 2, version: OLD, web: true, kind: "go-back" },
      log: { text: `--- Go back ---\n  ✗ Not gone back to v${OLD}: the update's Go back window has ended — nothing was changed.\n`, error: words } };
    await open();
    text = await lineText(page);
    check(`${tag} 4: did not finish, still on the version, nothing changed (no semicolon)`, text.includes(W(zh, "Going back did not finish.", "退回沒有完成。"))
      && text.includes(W(zh, `AgEnD is still on v${NEW}. Nothing was changed.`, `AgEnD 仍是 v${NEW}，沒有任何變更。`)), text);
    await common("4"); await shot(page, `${tag}-4-refused-line`);
    await page.locator(".update-line button", { hasText: LOG }).click();
    await waitFor(page, `!!document.querySelector("dialog.dlg[open] .update-log-cause")`);
    const cause = await page.evaluate(`(document.querySelector("dialog.dlg[open] .update-log-cause") || {}).innerText || ""`) as string;
    check(`${tag} 4: the log dialog gives the updater's words`, cause.includes(W(zh, "Go back was refused (", "退回遭到拒絕（")), cause);
    await shot(page, `${tag}-4-refused-log`);
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    // 5 the fallback: no outcome in the journal.
    shape = { current: NEW, goBackResult: { startedAt: STARTED + 3, outcome: "unknown", version: OLD, installed: null } };
    await open();
    text = await lineText(page);
    const subs = await page.evaluate(`document.querySelectorAll(".update-line .update-sub").length`);
    check(`${tag} 5: did not finish, no claim about what changed`, text.includes(W(zh, "Going back did not finish.", "退回沒有完成。")) && subs === 0, { text, subs });
    b = await buttons(page);
    check(`${tag} 5: the log and Dismiss`, JSON.stringify(b.map((x) => x.t)) === JSON.stringify([LOG, X]), b);
    await common("5"); await shot(page, `${tag}-5-fallback`);
    // 6 Prism #4897 P2-2: a tab that loaded NEW, the fleet back on OLD with no record (a target without S-329).
    shape = { current: NEW };
    await open();
    shape = { current: OLD };
    await refresh(page);
    text = await lineText(page);
    check(`${tag} 6: went back, Reload this tab, never "updated"`, text.includes(W(zh, `AgEnD went back to v${OLD}.`, `AgEnD 已退回 v${OLD}。`))
      && text.includes(W(zh, `Reload this tab to use v${OLD}.`, `重新載入這個分頁即可使用 v${OLD}。`)) && !text.includes(W(zh, "is updated to", "已更新到")), text);
    b = await buttons(page);
    check(`${tag} 6: Reload and Dismiss`, JSON.stringify(b.map((x) => x.t)) === JSON.stringify([RELOAD, X]), b);
    await common("6"); await shot(page, `${tag}-6-older-fleet-no-record`);
    check(`${tag}: no page errors`, errors.length === 0, errors);
  } finally { await ctx.close(); }
}

try {
  for (const c of matrix("desk-light-en,phone-dark-zh-TW")) await walk(c);
  check("nothing launched", launches.length === 0, launches);
} finally {
  await fx.close();
  const failed = receipt.checks.filter((x: any) => !x.ok).length;
  receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
  writeFileSync(join(OUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(`checks ${receipt.summary}`);
  process.exitCode = failed ? 1 : 0;
}
