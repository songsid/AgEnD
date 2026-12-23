/**
 * S-277 (beta.36) real-app captures: on a phone, the top update line steps aside while the /update card (or its Update now
 * question) is open, and the question says "1 agent is working" for one working agent. Adapted from M-3967's web.mts.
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
// The bytes the pictures were taken from (a dirty tree is named by its files, not only by HEAD).
const SOURCES = ["src/fleet-manager.ts", "src/locale.ts", "src/ui/shared/app-update.js", "src/ui/shared/update-card-ui.js", "scripts/manual/update-banner-s277/web.mts"];
receipt.sources = SOURCES.map((file) => ({ file, sha256: createHash("sha256").update(readFileSync(join(REPO, file))).digest("hex") }));
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const shot = async (page: any, name: string) => {
  await page.waitForTimeout(500);
  const path = `s277-${name}.png`;
  await page.screenshot({ path: join(OUT, path) });
  receipt.pictures.push({ path, sha256: createHash("sha256").update(readFileSync(join(OUT, path))).digest("hex") });
};

const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "general", general: true, backend: "claude-code", displayName: "General", status: "running" },
  { name: "dev", backend: "claude-code", displayName: "Example helper", status: "running" },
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

const tops = async (page: any) => page.evaluate(`[...document.querySelectorAll(".update-line")].filter((el) => !el.closest("dialog") && el.getBoundingClientRect().height > 0).length`) as Promise<number>;
for (const c of matrix("phone-light-en,phone-dark-zh-TW,desk-light-en")) {
  const tag = caseName(c), zh = c.lang === "zh-TW", phone = c.device === "phone";
  await reset();
  const { page, ctx } = await fx.page(c, { path: "/ui/chat/general" });
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.goto(fx.base + "/ui/chat/general"); check(`${tag}: mounted`, await mounted(page, 30000));
    await page.waitForSelector(".composer textarea", { timeout: 20000 }); await page.waitForTimeout(900);
    check(`${tag} 0: the top update line shows the offer`, (await tops(page)) === 1, await tops(page));
    await shot(page, `${tag}-0-banner`);
    await page.locator(".composer textarea").fill("/update"); await page.waitForTimeout(200);
    if (phone) await page.locator(".btn-send").click(); else await page.locator(".composer textarea").press("Enter");
    await page.waitForSelector("dialog.dlg[open] .update-card-dialog", { timeout: 15000 }).catch(() => {});
    check(`${tag} 1: /update opened the card's dialog`, !!(await inDialog(page)), null);
    if (phone) check(`${tag} 1: phone — no top update line behind the card (buttons not shown twice)`, (await tops(page)) === 0, await tops(page));
    else check(`${tag} 1: desktop — the top line stays (unchanged)`, (await tops(page)) === 1, await tops(page));
    await shot(page, `${tag}-1-card`);
    await page.locator("dialog.dlg[open] .update-card-dialog button", { hasText: W(zh, "Update now", "立即更新") }).click(); await page.waitForTimeout(700);
    const q = await page.evaluate(`[...document.querySelectorAll("dialog.dlg[open]")].map((x) => x.innerText)`) as string[];
    check(`${tag} 2: one working agent — singular in the question`, (q[0] ?? "").includes(W(zh, "1 agent is working (Example helper). It stops for a few minutes while AgEnD restarts. You may need to tell it to continue afterwards.", "有 1 個 Agent 正在工作（Example helper）。AgEnD 重新啟動時會停下幾分鐘。更新後，可能需要你請它繼續。")), q[0]);
    if (phone) check(`${tag} 2: phone — still no top line while the question is open`, (await tops(page)) === 0, await tops(page));
    await shot(page, `${tag}-2-question`);
    await page.locator("dialog.dlg[open] button", { hasText: W(zh, "Cancel", "取消") }).last().click(); await page.waitForTimeout(600);
    await page.keyboard.press("Escape"); await page.waitForTimeout(700);
    check(`${tag} 3: the card closed`, !(await inDialog(page)), null);
    check(`${tag} 3: the top line is back`, (await tops(page)) === 1, await tops(page));
    await shot(page, `${tag}-3-closed`);
    check(`${tag}: no page errors`, errors.length === 0, errors);
    check(`${tag}: no sideways scroll`, ((s: any) => s.s <= s.w)(await scroll(page)), await scroll(page));
  } finally { await ctx.close(); }
}
check("nothing was installed: no launch reached", launches.length === 0, launches);
await fx.close();
const failed = receipt.checks.filter((x: any) => !x.ok).length;
receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
writeFileSync(join(OUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(`checks ${receipt.summary}`);
process.exitCode = failed ? 1 : 0;
