// M-4053 (Ridge's Settings review M-4049, #3 #4 #5 #7 #8): the five screens in a real browser on the shared fixture
// (scripts/manual/smoke-fixture: the product's own web server from an in-process FleetManager, a scratch home, no fleet
// start), desk 1366 / phone 390, light / dark, en / zh-TW. Per case, one picture each:
//   discard   two "You" preferences changed, then leaving Settings: the question's count beside the Save bar's;
//   kept      Cancel: both edits still there (the bar still says 2);
//   quota     Notifications, the Fleet threshold edited to 35 before Save: "In effect" and "After saving";
//   help      the Help dialog;
//   accounts  AI accounts & keys: the lead and the key card;
//   filter    Chat & connections filtered to "absent-example".
// On the branch it also checks the words (LABEL=base records what is, nothing asserted).
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [LABEL=base|branch] [MATRIX=…] \
//   npx --prefix <dir with tsx> tsx scripts/manual/smoke/smoke-settings-ux-m4053.mts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, shotPath, VIEWPORTS, type MatrixCase } from "../smoke-fixture/index.mts";

const SMOKE = "smoke-settings-ux-m4053";
const LABEL = process.env.LABEL ?? "branch", BASE = LABEL === "base";
const OUT = join(process.env.OUT ?? "/tmp/smoke-out", SMOKE);
mkdirSync(OUT, { recursive: true });
const r: Record<string, unknown> = { label: LABEL };
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => { r[name] = ok ? "PASS" : { FAIL: detail ?? true }; if (!ok) fail.push(name); };
const zh = (c: MatrixCase) => c.lang === "zh-TW";

const fx = await bootFixture({ port: 0, instances: 12 });
try {
  for (const c of matrix(process.env.MATRIX ?? "desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
    const cn = caseName(c);
    const { ctx, page, csp } = await fx.page(c, { path: "/settings/look" });
    const errs: string[] = [];
    page.on("pageerror", (e: any) => errs.push(String(e).slice(0, 200)));
    const open = async (section: string) => {
      await page.setViewportSize(VIEWPORTS[c.device]);
      await page.goto(`${fx.base}/settings/${section}`);
      await page.waitForSelector(`[data-settings-section="${section}"] .s-section-layout`, { timeout: 15000 });
      await page.waitForTimeout(800);
    };
    const got: Record<string, unknown> = {};

    // #3: two held preferences (the sidebar's density and the identity card's size), then a way out of Settings.
    await open("look");
    await page.evaluate(`import("/assets/app-prefs.js").then((m) => { m.savePref("nav.density", "detailed"); m.savePref("card.size", "l"); })`);
    await page.waitForSelector(".s-pending", { timeout: 5000 });
    await page.waitForTimeout(300);
    await page.evaluate(`import("/assets/app-nav.js").then((m) => m.navigate("/ui/fleet"))`);
    await page.waitForSelector("dialog .confirm-text", { timeout: 5000 });
    await page.waitForTimeout(300);
    got.bar = (await page.textContent(".s-pending strong"))?.trim();
    got.question = (await page.textContent("dialog .confirm-text"))?.trim();
    await page.screenshot({ path: shotPath(SMOKE, cn, `${LABEL}-discard`) });
    await page.locator("dialog button", { hasText: zh(c) ? "取消" : "Cancel" }).first().click();
    await page.waitForTimeout(500);
    got.barAfterCancel = (await page.textContent(".s-pending strong").catch(() => null))?.trim() ?? null;
    got.heldAfterCancel = await page.evaluate(`import("/assets/app-prefs.js").then((m) => m.heldPrefsCount())`);
    await page.screenshot({ path: shotPath(SMOKE, cn, `${LABEL}-kept`) });
    await page.locator(".s-pending button", { hasText: zh(c) ? "捨棄" : "Discard" }).first().click();
    await page.waitForTimeout(500);
    got.heldAfterDiscard = await page.evaluate(`import("/assets/app-prefs.js").then((m) => m.heldPrefsCount())`);

    // #4: the Fleet threshold edited before Save.
    await open("notifications");
    await page.fill("#qn-thresholds", "35");
    await page.waitForTimeout(500);
    got.effective = (await page.textContent("[data-quota-effective]"))?.trim();
    got.after = (await page.textContent("[data-quota-after]").catch(() => null))?.trim() ?? null;
    await page.locator("#quota-notices").scrollIntoViewIfNeeded();
    await page.locator("#quota-notices").screenshot({ path: shotPath(SMOKE, cn, `${LABEL}-quota`) });
    await page.locator(".s-pending button", { hasText: zh(c) ? "捨棄" : "Discard" }).first().click();
    await page.waitForTimeout(800);
    got.effectiveAfterDiscard = (await page.textContent("[data-quota-effective]"))?.trim();

    // #5: Help.
    await page.click(`.p-settings button[aria-label="${zh(c) ? "使用說明" : "Help"}"]`);
    await page.waitForSelector("dialog .help-list", { timeout: 5000 });
    await page.waitForTimeout(300);
    got.help = await page.$$eval("dialog .help-list li", (els: any[]) => els.map((e) => e.textContent.trim()));
    await page.screenshot({ path: shotPath(SMOKE, cn, `${LABEL}-help`) });
    await page.keyboard.press("Escape");

    // #7: AI accounts & keys.
    await open("accounts");
    got.accountsLead = (await page.textContent(".page-head .lead, .page-head p").catch(() => null))?.trim() ?? null;
    await page.screenshot({ path: shotPath(SMOKE, cn, `${LABEL}-accounts`) });

    // #8: Chat & connections, an unmatched filter.
    await open("chat");
    got.placeholder = await page.getAttribute(".s-toolbar input", "placeholder");
    await page.fill(".s-toolbar input", "absent-example");
    await page.waitForTimeout(500);
    got.empties = await page.$$eval(".s-chat-empty", (els: any[]) => els.map((e) => e.innerText.trim().replace(/\s+/g, " ")));
    await page.locator(".s-chat-connections").scrollIntoViewIfNeeded();
    await page.screenshot({ path: shotPath(SMOKE, cn, `${LABEL}-filter`) });

    r[cn] = got;
    if (!BASE) {
      const two = zh(c) ? ["2 項變更未儲存", "要捨棄 2 項未儲存的變更嗎？"] : ["2 unsaved change(s)", "Discard 2 unsaved change(s)?"];
      check(`${cn}:discard-count`, got.bar === two[0] && got.question === two[1] && got.barAfterCancel === two[0] && got.heldAfterCancel === 2 && got.heldAfterDiscard === 0, got);
      const [inEffect, after] = zh(c) ? ["目前生效：", "儲存後："] : ["In effect: ", "After saving: "];
      check(`${cn}:quota`, String(got.effective).startsWith(inEffect) && !String(got.effective).includes("35%") && String(got.after).startsWith(after) && String(got.after).includes("35%")
        && got.effectiveAfterDiscard === got.effective, got);
      const help = (got.help as string[]).join("\n");
      check(`${cn}:help`, zh(c) ? ["AI 帳號與金鑰", "存取與安全", "「儲存」", "Fleet 管理員"].every((w) => help.includes(w)) && !help.includes("套用變更")
        : ["AI accounts & keys", "Access & security", "Save", "Fleet admin"].every((w) => help.includes(w)) && !help.includes("Apply changes"), got.help);
      check(`${cn}:filter`, (zh(c) ? got.placeholder === "篩選連線與 ClassicBot 房間…" : got.placeholder === "Filter connections and ClassicBot rooms…")
        && (got.empties as string[]).length > 0 && !(got.empties as string[]).some((e) => /No agents match|的 Agent。/.test(e)), got);
    }
    check(`${cn}:no-errors`, errs.length === 0 && (await csp()).length === 0, { errs, csp: await csp() });
    await ctx.close();
  }
} catch (e) {
  fail.push("error"); r.error = String((e as Error).stack ?? e).slice(0, 1500);
} finally {
  writeFileSync(join(OUT, `result-${LABEL}.json`), JSON.stringify(r, null, 1));
  console.log(fail.length ? `FAIL (${fail.length}): ${fail.slice(0, 40).join(", ")}` : (BASE ? "RECORDED" : "ALL PASS"));
  await fx.close();
  process.exit(fail.length ? 1 : 0);
}
