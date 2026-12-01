// M-4028 / M-4026 real-app captures: Settings → Access & security → Overview when reads fail and when an action's answer
// never comes. Real web HTTP, sessions and DOM (scripts/manual/smoke-fixture), inert agents; the failures are injected at
// the browser's network layer only (Playwright routes): /ui/outside and /ui/page-share answer 502, the sign-out POST is
// aborted. Desktop and phone, light and dark, en and zh-TW. Synthetic names only.
//   PW_DIR=<dir with node_modules/playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/access-overview-unknown-m4028/capture.mts
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = "access-overview-unknown-m4028", REPO = process.env.REPO!, OUT = process.env.OUT!;
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const W = {
  en: { unknown: "Couldn't check", again: "Check again", fiveOpen: "open", signOut: "Sign out", lost: "No answer came back, so it isn't known whether" },
  "zh-TW": { unknown: "無法確認", again: "重新確認", fiveOpen: "開放中", signOut: "登出", lost: "沒有收到回應，不確定" },
} as const;

const fx = await bootFixture({ port: 0, instances: 3, host: true });
try {
  for (const c of matrix()) {
    // A second signed-in browser, so this one has another device it may sign out.
    const other = await fx.page({ ...c, device: "desk" }, { path: "/ui" });
    const { ctx, page, csp } = await fx.page(c, { path: "/settings/access" });
    const name = (s: string) => shotPath(SMOKE, c, s);
    const w = W[c.lang];
    const fail = async (route: any) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "bad gateway" }) });
    await page.route("**/ui/outside", fail);
    await page.route("**/ui/page-share", fail);
    await page.goto(page.url()); await page.waitForSelector("#accessOverview", { timeout: 15000 }); await page.waitForTimeout(800);
    const two = await page.locator("#ovTwoStep").innerText(), entry = await page.locator("#ovEntry").innerText(), devs = await page.locator("#ovDevices").innerText();
    check(`${c.device}-${c.theme}-${c.lang}: two-step facts unknown, not off/not set up`, two.includes(w.unknown) && !/Not set up|尚未設定/.test(two), two);
    check(`${c.device}-${c.theme}-${c.lang}: shared links unknown, not None`, entry.includes(w.unknown) && !/\bNone\b|沒有/.test(entry), entry);
    check(`${c.device}-${c.theme}-${c.lang}: devices still counted (their own read answered)`, !devs.includes(w.unknown), devs);
    check(`${c.device}-${c.theme}-${c.lang}: "connections from outside" says unknown rather than vanishing`, /Connections from outside|從外面連線/.test(entry), entry);
    await page.screenshot({ path: name("1-unknown"), fullPage: true });
    // A phone's settings page scrolls inside: picture the unknown facts' cards too.
    if (c.device === "phone") {
      await page.locator("#ovEntry").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      await page.screenshot({ path: name("1b-unknown-entry") });
      await page.locator("#ovTwoStep").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      await page.screenshot({ path: name("1c-unknown-owner") });
    }
    // The reads answer again: Check again shows the facts.
    await page.unroute("**/ui/outside"); await page.unroute("**/ui/page-share");
    await page.locator("#ovTwoStep .s-ov-again").click(); await page.waitForTimeout(800);
    const two2 = await page.locator("#ovTwoStep").innerText();
    check(`${c.device}-${c.theme}-${c.lang}: Check again reads the facts`, !two2.includes(w.unknown) && (await page.locator(".s-ov-again").count()) === 0, two2);
    await page.screenshot({ path: name("2-checked-again"), fullPage: true });
    // M-4026: the sign-out's answer never comes (the connection drops).
    await page.route("**/ui/devices/signout", (route: any) => route.abort("connectionreset"));
    const btn = page.locator("[data-ov-signout]:not([disabled])").first();
    check(`${c.device}-${c.theme}-${c.lang}: another device to sign out`, (await btn.count()) > 0);
    await btn.click(); await page.waitForTimeout(300);
    await page.locator("#ovSignOutGo").click(); await page.waitForTimeout(1200);
    const note = await page.locator("#ovDevices").innerText();
    const dialogs = await page.locator("dialog[open]").count();
    check(`${c.device}-${c.theme}-${c.lang}: dialog closed, outcome said unknown, buttons usable after the re-read`,
      dialogs === 0 && note.includes(w.lost) && (await page.locator("[data-ov-signout]:not([disabled])").count()) > 0, { dialogs, note });
    await page.screenshot({ path: name("3-signout-unknown"), fullPage: true });
    check(`${c.device}-${c.theme}-${c.lang}: no CSP violation`, (await csp()).length === 0, await csp());
    await ctx.close(); await other.ctx.close();
  }
} finally {
  writeFileSync(join(OUT, SMOKE, "receipt.json"), JSON.stringify(receipt, null, 2));
  await fx.close();
}
const failed = receipt.checks.filter((x: any) => !x.ok).length;
console.log(`${receipt.checks.length - failed}/${receipt.checks.length} checks`);
process.exit(failed ? 1 : 0);
