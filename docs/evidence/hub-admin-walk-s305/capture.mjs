// S-305 captures (PR #4826) on the AD-profile scratch Hub. argv: <en|zh-TW> <desk|phone>
import { readFileSync, mkdirSync, appendFileSync } from "node:fs"; import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE);
const R = process.env.RIG, LANG = process.argv[2] ?? "en", DEV = process.argv[3] ?? "desk", zh = LANG === "zh-TW";
const E = `${R}/s305/evidence/${DEV}-${LANG}`; mkdirSync(E, { recursive: true });
const log = (x) => { console.log(x); appendFileSync(`${E}/log.txt`, `${x}\n`); };
const W = DEV === "phone" ? 390 : 1280, H = DEV === "phone" ? 844 : 900;
const h = JSON.parse(readFileSync(`${R}/hub.json`, "utf8")), seed = readFileSync(`${R}/seed`, "utf8");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM,
  args: ["--host-resolver-rules=MAP hub.example.test 127.0.0.1"], env: { ...process.env, XDG_DATA_HOME: process.env.XDG_DATA_HOME } });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DEV === "phone" ? 2 : 1, isMobile: DEV === "phone", hasTouch: DEV === "phone", ignoreHTTPSErrors: true, reducedMotion: "reduce", locale: zh ? "zh-TW" : "en-US", timezoneId: "Asia/Taipei" });
await ctx.addInitScript((l) => { localStorage.setItem("agend_lang", l); localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1"); }, LANG);
const page = await ctx.newPage(); const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror ${e.message}`)); page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text()}`); });
// Element shots: scroll the element into view and capture just it (plus a margin), so each frame shows the change.
// The pages and dialogs scroll inside inner panels, so a viewport-height shot cuts them: grow the viewport to the content first.
const ONLY = (process.env.ONLY || "").split(",").filter(Boolean);
const el = async (name, loc, note = "") => { if (ONLY.length && !ONLY.includes(name.slice(0, 2))) return; await page.waitForTimeout(1200); await page.mouse.move(1, 1);
  const tall = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll("*")].filter(e => { const c = getComputedStyle(e); return /(auto|scroll)/.test(c.overflowY) && e.scrollHeight > e.clientHeight + 4; }).map(e => e.scrollHeight + e.getBoundingClientRect().top + 80)));
  await page.setViewportSize({ width: W, height: Math.min(Math.max(H, Math.ceil(tall)), 5000) }); await page.waitForTimeout(900);
  const l = typeof loc === "string" ? page.locator(loc).first() : loc; await l.scrollIntoViewIfNeeded();
  await l.screenshot({ path: `${E}/${name}.png` }); await page.setViewportSize({ width: W, height: H }); log(`shot ${name} ${note} | ${(await l.innerText()).replace(/\n+/g, " | ").slice(0, 500).trimEnd()}`); };
const T = (en, z) => zh ? z : en;
const A = async (v) => { await page.goto(`${h.webOrigin}/ui/hub/admin?view=${v}`); await page.waitForTimeout(2500); };
const step = async (name, fn) => { try { await fn(); } catch (e) { log(`FAIL ${name}: ${String(e.message).split("\n")[0]}`); await page.screenshot({ path: `${E}/${name}-error.png` }).catch(() => {}); } };
try {
  await page.goto(`${h.webOrigin}/`); await page.waitForTimeout(2500);
  await page.locator('#hubLogin').fill("erin"); await page.locator('#hubPassword').fill(seed); await page.locator('#hubPassword').press("Enter"); await page.waitForTimeout(3500);
  await A("people");
  const card = ".hub-join-card", sw = page.locator(`${card} li[data-step='1'] input[role=switch]`);
  // A partial re-shoot (ONLY without 01-05) only needs step 1 on for the join-code dialog.
  if (ONLY.length && !ONLY.some(f => ["01","02","03","04","05"].includes(f))) { if (!(await sw.isChecked())) { await sw.click(); await page.waitForTimeout(2500); } }
  else {
  // Each run starts from step 1 off: an earlier run left it on, so turn it off first (not captured).
  if (await sw.isChecked()) { await sw.click(); await page.waitForTimeout(600); await page.locator(`${card} .hub-join-off-confirm button.btn-danger`).click(); await page.waitForTimeout(2000); await A("people"); }
  await step("01", async () => { if (await sw.isChecked()) throw new Error("step 1 already on"); await el("01-step1-off-paused", card, "step 1 off: steps 2-3 paused"); });
  await step("02", async () => { await sw.click(); await page.waitForTimeout(2000); await el("02-step1-on-saved", card, "turned on: saved line"); });
  await step("03", async () => { await sw.click(); await page.waitForTimeout(800); await el("03-step1-off-confirm", card, "turning off asks first"); });
  await step("04", async () => { await page.locator(`${card} .hub-join-off-confirm button`, { hasText: T("Turn off", "關閉") }).click(); await page.waitForTimeout(2000); await el("04-step1-off-saved", card, "turned off: saved + paused"); });
  await step("05", async () => { await sw.click(); await page.waitForTimeout(2000); await el("05-step1-on-again", card, "back on (needed for codes)"); });
  }
  await step("06", async () => { await page.locator("button", { hasText: T("Create join code", "建立加入碼") }).click(); await page.waitForTimeout(1500);
    const dlg = page.locator("dialog[open], [role=dialog]").first(); await el("06-code-dialog-hint", dlg, "Maximum Fleets hint");
    await page.locator("#hubCodeScope").selectOption("group"); await page.waitForTimeout(800);
    await page.locator("#hubEnrolmentScopeSearch").fill("zz"); await page.waitForTimeout(2500); await el("07-code-dialog-no-match", dlg, "no match + DN route");
    await dlg.locator("button", { hasText: T("Use the group's distinguished name", "使用群組的辨別名稱") }).click(); await page.waitForTimeout(800); await el("08-code-dialog-dn", dlg, "DN input after the button");
    await page.keyboard.press("Escape"); await page.waitForTimeout(800); });
  await A("allowed-list");
  await step("09", async () => { const box = page.locator("#hubGroupSearch, input[type=search]").first(); await box.fill("zz"); await page.waitForTimeout(2500);
    await el("09-allowed-no-match", ".hub-groups-list", "no match + DN route");
    await page.locator("[data-group-use-dn]").click(); await page.waitForTimeout(500); log(`focused: ${await page.evaluate(() => document.activeElement?.id)}`); await el("10-allowed-dn-focused", ".hub-groups-list", "DN field focused"); });
  await A("permissions");
  await step("11", async () => { await el("11-roles-order", ".hub-role-list-page", "Administrator last");
    await page.locator(".hub-role-list-page tbody tr").last().locator("button.btn").last().click(); await page.waitForTimeout(1500);
    await el("12-assign-admin-people-only", ".hub-role-panel", "Administrator: subject fixed to People"); });
  await A("teams");
  await step("13", async () => { await el("13-teams-list-creators", ".hub-admin-col", "creators card on the list");
    await page.locator("button", { hasText: T("New team", "新增團隊") }).first().click(); await page.waitForTimeout(1500);
    await el("14-team-editor-alone", ".hub-admin-col", "editor alone, no creators card"); });
  await A("features");
  await step("15", async () => { const m = await page.locator("[data-rooms-chat-note]").evaluate(n => { const r = n.getBoundingClientRect(), pr = n.parentElement.getBoundingClientRect(), c = getComputedStyle(n);
      const range = document.createRange(); range.selectNodeContents(n); const lines = [...range.getClientRects()].map(x => Math.round(x.width));
      return { note: Math.round(r.width), parent: Math.round(pr.width), display: c.display, textWrap: c.textWrap || c.getPropertyValue("text-wrap"), lines, inLabel: !!n.closest("label") }; });
    log(`chat note box: ${JSON.stringify(m)}`); await el("15-rooms-chat-note", ".hub-admin-creators", "rooms chat note"); });
  await step("16", async () => { const c = page.locator("section.card", { hasText: T("Allow personal agents", "允許個人 Agent") }).first(); await el("16-personal-off", c, "personal agents off: only the off line"); });
} catch (e) { log(`ERROR ${e.stack ?? e}`); await page.screenshot({ path: `${E}/error.png` }).catch(() => {}); }
log(errors.length ? `errors:\n  ${[...new Set(errors)].slice(0, 20).join("\n  ")}` : "errors: none");
await browser.close(); process.exit(0);
