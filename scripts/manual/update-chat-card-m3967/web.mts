/**
 * M-3967 real-app captures, web chat side (owned web fixture; no Fleet/CLI starts, accounts, npm or external services):
 * `/update` typed in General's web chat opens the update card in a dialog — the banner's own line and buttons — through
 * the REAL server objects; nothing installs (every launch path is stubbed before the first press). Synthetic names only.
 *   1 the card (Update when idle / Pick a time / Not now) · 2 after Update when idle: who it waits for, Update now /
 *   Pick a time / Cancel · 3 Update now's one question (how many agents are working).
 * Desk and phone, light and dark, en and zh-TW.
 *   CHROME=<chromium> PW_DIR=<playwright-core> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/update-chat-card-m3967/web.mts
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, mounted } from "../smoke-fixture/index.mts";

const OUT = process.env.OUT!, REPO = process.env.REPO!;
mkdirSync(OUT, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const shot = async (page: any, name: string) => {
  await page.waitForTimeout(500);
  const path = `m3967-${name}.png`;
  await page.screenshot({ path: join(OUT, path) });
  receipt.pictures.push({ path, sha256: createHash("sha256").update(readFileSync(join(OUT, path))).digest("hex") });
};

const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "general", general: true, backend: "claude-code", displayName: "General", status: "running" },
  { name: "dev", backend: "claude-code", displayName: "Example helper", status: "running" },
  { name: "writer", backend: "codex", displayName: "Sample writer", status: "running" },
  { name: "tester", backend: "codex", displayName: "Demo tester", status: "running" },
] });
const fm: any = fx.fm;
const launches: string[] = [];
fm.launchInstalledUpdate = async (origin: string) => { launches.push(origin); return null; };
fm.startWebUpdate = async () => { launches.push("web"); return { ok: false, status: 503, error: "capture_no_install" }; };
fm.getInstanceExecutionState = (name: string) => (name === "general" ? "idle" : "working");          // three at work
const { summarize } = await import(REPO + "/src/update-readiness.ts");
// A machine where AgEnD updates itself (every check it needs for that passes): Pick a time is offered.
const SELF = summarize(["P1", "P2", "P3", "P4", "P5", "P8", "P9"].map((id) => ({ id, ok: true })), Date.now());
fm.updatePreflight = SELF; fm.probeUpdatePreflight = async () => SELF; fm.refreshUpdatePreflight = async () => {};
const current = fm.runningAgendVersion();
const NEXT = current.replace(/(\d+)$/, (n: string) => String(Number(n) + 1));
fm.lookUpUpdateTarget = async () => ({ target: NEXT, fromChannel: true });
fm.recordUpdateCheck(current, { target: NEXT, fromChannel: true });
const card = () => fm.updateOfferView();
const reset = async () => { const c = card(); if (c && (c.state === "waiting-idle" || c.state === "scheduled")) await fm.ensureUpdateCard().answer(`reset-${Date.now()}`, "admin", { action: "cancel" }); fm.updateCheckNow.lastAt = 0; };
const W = (zh: boolean, en: string, zhText: string) => (zh ? zhText : en);
const inDialog = async (page: any) => page.evaluate(`(() => { const d = document.querySelector("dialog.dlg[open] .update-card-dialog"); return d ? { text: d.innerText, buttons: [...d.querySelectorAll("button")].map((b) => b.innerText.trim()), heights: [...document.querySelectorAll("dialog.dlg[open] button")].filter((b) => b.getBoundingClientRect().width).map((b) => Math.round(b.getBoundingClientRect().height)) } : null; })()`);
const scroll = async (page: any) => page.evaluate(`({ w: innerWidth, s: document.documentElement.scrollWidth })`);
// The words and the buttons share one left edge, and the buttons are under the words (the leader's capture look).
const edges = async (page: any) => page.evaluate(`(() => { const d = document.querySelector("dialog.dlg[open] .update-card-dialog"); if (!d) return null;
  const w = d.querySelector(".update-words").getBoundingClientRect(), b = d.querySelector(".update-actions .btn").getBoundingClientRect();
  return { words: Math.round(w.left), buttons: Math.round(b.left), under: b.top >= w.bottom - 1 }; })()`);

for (const c of matrix("desk-light-en,desk-dark-zh-TW,phone-dark-zh-TW,phone-light-en")) {
  const tag = caseName(c), zh = c.lang === "zh-TW", phone = c.device === "phone";
  await reset();
  const { page, ctx } = await fx.page(c, { path: "/ui/chat/general" });
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.goto(fx.base + "/ui/chat/general"); check(`${tag}: mounted`, await mounted(page, 30000));
    await page.waitForSelector(".composer textarea", { timeout: 20000 }); await page.waitForTimeout(600);
    const checksBefore = fm.updateCheckNow.lastAt;
    await page.locator(".composer textarea").fill("/update"); await page.waitForTimeout(200);
    // A phone's Enter is a new line: Send, as a person taps it.
    if (phone) await page.locator(".btn-send").click(); else await page.locator(".composer textarea").press("Enter");
    await page.waitForSelector("dialog.dlg[open] .update-card-dialog", { timeout: 15000 }).catch(() => {});
    let d = await inDialog(page);
    check(`${tag} 1: /update opened the card in a dialog, after a fresh check`, !!d && fm.updateCheckNow.lastAt > checksBefore, d);
    check(`${tag} 1: the card's words and its buttons, Update now first (the user's ask)`, !!d && d.text.includes(NEXT) && d.buttons.slice(0, 4).join("|") === [W(zh, "Update now", "立即更新"), W(zh, "Update when idle", "閒置時更新"), W(zh, "Pick a time", "選個時間"), W(zh, "Not now", "先不要")].join("|"), d);
    check(`${tag} 1: the composer is empty (nothing sent to General)`, (await page.locator(".composer textarea").inputValue()) === "", null);
    if (phone) check(`${tag} 1: 44 px buttons`, !!d && d.heights.every((h: number) => h >= 44), d?.heights);
    const sc = await scroll(page); check(`${tag} 1: no sideways scroll`, sc.s <= sc.w, sc);
    // Every button whole on screen, in the dialog and on the banner behind it (four buttons on a phone wrap).
    const off = await page.evaluate(`[...document.querySelectorAll(".update-line button")].filter((b) => b.getBoundingClientRect().width).filter((b) => { const r = b.getBoundingClientRect(); return r.right > innerWidth + 0.5 || r.left < -0.5; }).map((b) => b.innerText.trim())`);
    check(`${tag} 1: every button whole on screen`, (off as string[]).length === 0, off);
    let e = await edges(page); check(`${tag} 1: words and buttons share a left edge; buttons under the words`, !!e && Math.abs(e.words - e.buttons) <= 1 && e.under, e);
    await shot(page, `${tag}-1-card`);
    await page.locator("dialog.dlg[open] .update-card-dialog button", { hasText: W(zh, "Update when idle", "閒置時更新") }).click(); await page.waitForTimeout(900);
    d = await inDialog(page);
    check(`${tag} 2: waiting on the server; the dialog names who it waits for, with Update now / Cancel`, card()?.state === "waiting-idle" && !!d
      && d.text.includes(W(zh, "Example helper, Sample writer and 1 more", "Example helper、Sample writer，另有 1 個")) && [W(zh, "Update now", "立即更新"), W(zh, "Cancel", "取消")].every((x) => d.buttons.includes(x)), d);
    e = await edges(page); check(`${tag} 2: words and buttons share a left edge past the spinner; buttons under the words`, !!e && Math.abs(e.words - e.buttons) <= 1 && e.under, e);
    await shot(page, `${tag}-2-waiting`);
    await page.locator("dialog.dlg[open] .update-card-dialog button", { hasText: W(zh, "Update now", "立即更新") }).click(); await page.waitForTimeout(700);
    const q = await page.evaluate(`[...document.querySelectorAll("dialog.dlg[open]")].map((x) => x.innerText)`) as string[];
    check(`${tag} 3: one dialog at a time (the card's stepped aside)`, q.length === 1, q);
    check(`${tag} 3: Update now asks once in the chat card's words, naming the version and who works`, (q[0] ?? "").includes(W(zh, `Update AgEnD to ${NEXT} now?`, `現在就把 AgEnD 更新到 ${NEXT}？`))
      && (q[0] ?? "").includes(W(zh, "3 agents are working (Example helper, Sample writer and 1 more). They stop for a few minutes while AgEnD restarts. Some may need you to tell them to continue afterwards.", "有 3 個 Agent 正在工作（Example helper、Sample writer，另有 1 個）。AgEnD 重新啟動時會停下幾分鐘。更新後，有些可能需要你請它繼續。")), q);
    await shot(page, `${tag}-3-update-now`);
    // Cancel: the card's dialog is back, unchanged.
    await page.locator("dialog.dlg[open] button", { hasText: W(zh, "Cancel", "取消") }).last().click(); await page.waitForTimeout(600);
    check(`${tag} 3: Cancel brings the card back; nothing started`, !!(await inDialog(page)) && launches.length === 0, await inDialog(page));
    check(`${tag}: no page errors`, errors.length === 0, errors);
  } finally { await ctx.close(); }
}
check("nothing was installed: no launch reached", launches.length === 0, launches);
await fx.close();
const failed = receipt.checks.filter((x: any) => !x.ok).length;
receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
writeFileSync(join(OUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(`checks ${receipt.summary}`);
process.exitCode = failed ? 1 : 0;
