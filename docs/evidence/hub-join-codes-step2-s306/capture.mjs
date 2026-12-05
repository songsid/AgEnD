// S-306 captures (PR #4827) on the AD-profile scratch Hub. argv: <en|zh-TW> <desk|phone>
import { readFileSync, mkdirSync, appendFileSync } from "node:fs"; import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("/home/han/.cache/a7-main/node_modules/playwright-core");
const R = "/home/han/.cache/rh-s304", LANG = process.argv[2] ?? "en", DEV = process.argv[3] ?? "desk", zh = LANG === "zh-TW";
const E = `${R}/s306/evidence/${DEV}-${LANG}`; mkdirSync(E, { recursive: true });
const log = (x) => { console.log(x); appendFileSync(`${E}/log.txt`, `${x}\n`); };
const W = DEV === "phone" ? 390 : 1280, H = DEV === "phone" ? 844 : 900;
const h = JSON.parse(readFileSync(`${R}/hub.json`, "utf8")), seed = readFileSync(`${R}/seed`, "utf8");
const browser = await chromium.launch({ executablePath: "/home/han/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--host-resolver-rules=MAP hub.example.test 127.0.0.1"], env: { ...process.env, XDG_DATA_HOME: "/home/han/.local/share" } });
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
  const card = ".hub-join-card", sw = page.locator(`${card} li[data-step='1'] input[role=switch]`), s2 = `${card} li[data-step='2']`;
  const off = async () => { await sw.click(); await page.waitForTimeout(600); await page.locator(`${card} .hub-join-off-confirm button.btn-danger`).click(); await page.waitForTimeout(2000); await A("people"); };
  // Reset (not captured): step 1 on, end every live code an earlier run made, then step 1 off.
  if (!(await sw.isChecked())) { await sw.click(); await page.waitForTimeout(2000); }
  for (let i = 0; i < 10; i++) { const end = page.locator(`${s2} button.btn-danger`); if (!(await end.count())) break;
    await end.first().click(); await page.waitForTimeout(800); await page.locator("dialog[open] button.btn-danger, [role=dialog] button.btn-danger").first().click(); await page.waitForTimeout(1500); }
  await off();
  await step("01", async () => { if (await sw.isChecked()) throw new Error("step 1 still on"); await el("01-step1-off", card, "step 1 off: step 2 hint + paused, codes in step 2, Create off"); });
  await step("02", async () => { await sw.click(); await page.waitForTimeout(2000); await A("people"); await el("02-step1-on-no-code", card, "step 1 on, no entry, no code: either lead line; step 3 waits"); });
  await step("03", async () => { await page.locator(`${s2} button`, { hasText: T("Create join code", "建立加入碼") }).click(); await page.waitForTimeout(1500);
    await page.locator("dialog[open] button[type=submit], [role=dialog] button[type=submit]").first().click(); await page.waitForTimeout(2500);
    await el("03-code-live", card, "a live code: step 2 done by the code; step 3 sentence + Copy"); });
  await step("04", async () => { await A("people"); await el("04-code-live-reload", card, "after reload"); });
  log(`slot in step 2: ${await page.locator(`${s2} #hubEnrolmentCodeSlot`).count()} | slot in step 3: ${await page.locator(`${card} li[data-step='3'] #hubEnrolmentCodeSlot`).count()} | step 3 buttons: ${await page.locator(`${card} li[data-step='3'] button`).count()}`);
} catch (e) { log(`ERROR ${e.stack ?? e}`); await page.screenshot({ path: `${E}/error.png` }).catch(() => {}); }log(errors.length ? `errors:\n  ${[...new Set(errors)].slice(0, 20).join("\n  ")}` : "errors: none");
await browser.close(); process.exit(0);
