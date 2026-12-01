// M-4051 real-app captures: Settings → Access & security after the three fixes — the public-link help by role
// (Public & sharing, Overview), Settings search → Preview address without and with a fixed hostname (click and Enter),
// and Guests → Guests may chat stating the selected policy. Real web HTTP, sessions and DOM (scripts/manual/smoke-fixture),
// inert agents. Desktop and phone, light and dark, en and zh-TW. Synthetic names only.
//   PW_DIR=<dir with node_modules/playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/access-copy-m4051/capture.mts
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = "access-copy-m4051", REPO = process.env.REPO!, OUT = process.env.OUT!;
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const W = {
  en: { admin: "a fleet admin gets the dashboard's admin tools", guest: "gets only the chats guest access allows", full: /full web-admin|link users have/,
    ovAdmin: "A fleet admin who signs in there gets the admin tools", sharing: "Public & sharing", guests: "Guests",
    on: "Now: read and reply.", off: "After you save: read only.", needs: "Guest sign-in is off, so no guest can use this until it is turned on.", pending: "Guest sign-in stays off until this is saved." },
  "zh-TW": { admin: "Fleet 管理員可使用儀表板的管理功能", guest: "只能使用訪客權限允許的聊天", full: /登入者具有完整網頁管理權限/,
    ovAdmin: "在那裡登入的 Fleet 管理員可使用管理功能", sharing: "公開與分享", guests: "訪客",
    on: "目前：可閱讀與回覆。", off: "儲存後：唯讀。", needs: "訪客登入目前關閉，開啟後訪客才能使用這項設定。", pending: "訪客登入在儲存前仍是關閉的。" },
} as const;
const NAMED = "  public_link:\n    hostname: agend.example.net\n    tunnel_token_env: AGEND_EXAMPLE_TUNNEL_TOKEN";

// On a phone the search box sits on Settings' list of sections; on a desk, above any section.
async function search(page: any, how: "click" | "Enter", phone: boolean) {
  await page.goto(new URL(phone ? "/settings" : "/settings/agents", page.url()).href); await page.waitForSelector("#settingsSearch", { timeout: 15000 }); await page.waitForTimeout(600);
  await page.locator("#settingsSearch").fill("web.public_link.preview_hostname"); await page.waitForTimeout(400);
  if (how === "click") await page.locator(".s-find-item.on").click(); else await page.locator("#settingsSearch").press("Enter");
  await page.waitForTimeout(1500);
}
const tabOpen = (page: any, id: string) => page.evaluate((t: string) => !(document.querySelector(`[data-settings-tabs=access][data-settings-tab=${t}]`) as HTMLElement)?.hidden, id);
const focused = (page: any) => page.evaluate(() => document.activeElement?.id || "");

for (const named of [false, true]) {
  const fx = await bootFixture({ port: 0, instances: 3, host: true, ...(named ? { webYaml: NAMED } : {}) });
  try {
    for (const c of matrix()) {
      const { ctx, page, csp } = await fx.page(c, { path: "/settings/access" });
      const name = (s: string) => shotPath(SMOKE, c, `${named ? "named" : "quick"}-${s}`);
      const w = W[c.lang], tag = `${named ? "named" : "quick"} ${c.device}-${c.theme}-${c.lang}`;
      for (const how of ["click", "Enter"] as const) {
        await search(page, how, c.device === "phone");
        const want = named ? "publicWebPreviewHostname" : "publicPreviewNeedsFixed";
        const [sharing, overview, f] = [await tabOpen(page, "sharing"), await tabOpen(page, "overview"), await focused(page)];
        check(`${tag}: search (${how}) → Public & sharing, ${want} focused`, sharing && !overview && f === want, { sharing, overview, f });
        if (how === "click") {
          await page.screenshot({ path: name("1-search-preview") });
          // The same landing with the inner tabs in view: Public & sharing is the selected one.
          await page.locator("#access-tab-sharing").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
          check(`${tag}: Public & sharing is the selected inner tab`, (await page.locator("#access-tab-sharing").getAttribute("aria-selected")) === "true");
          await page.screenshot({ path: name("1b-search-preview-tabs") });
        }
      }
      if (!named) {
        const hint = await page.locator("#publicWebLink").locator("xpath=ancestor::label/following-sibling::p[1]").innerText();
        check(`${tag}: public-link hint names each role, no full-admin claim`, hint.includes(w.admin) && hint.includes(w.guest) && !w.full.test(hint), hint);
        await page.locator("#publicWebLink").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
        await page.screenshot({ path: name("2-public-hint") });
        await page.locator("#access-tab-overview").click(); await page.waitForTimeout(800);
        const ov = await page.locator("#accessOverview").innerText();
        check(`${tag}: Overview's public-link row says the same`, ov.includes(w.ovAdmin), ov.slice(0, 400));
        await page.screenshot({ path: name("3-overview-tabs") });
        await page.locator("#ovEntry").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
        await page.screenshot({ path: name("3-overview") });
        await page.locator("#access-tab-guests").click(); await page.waitForTimeout(800);
        const st = () => page.locator("#guestsChatState").innerText();
        const s1 = await st();
        check(`${tag}: chat on + sign-in off → read and reply, sign-in must be on`, s1.startsWith(w.on) && s1.includes(w.needs), s1);
        await page.locator("#guestsChatState").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
        await page.screenshot({ path: name("4-guests-on-signin-off") });
        await page.locator("#guestsChat").click({ force: true }); await page.waitForTimeout(400);
        const s2 = await st();
        check(`${tag}: chat off (draft) → after you save: read only`, s2.startsWith(w.off), s2);
        await page.locator("#guestsEnabled").click({ force: true }); await page.waitForTimeout(400);
        const s3 = await st();
        check(`${tag}: sign-in on (draft) → still off until saved`, s3.startsWith(w.off) && !s3.includes(w.needs) && s3.includes(w.pending), s3);
        await page.locator("#guestsChatState").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
        await page.screenshot({ path: name("5-guests-readonly-signin-on") });
      }
      check(`${tag}: no CSP violation`, (await csp()).length === 0, await csp());
      await ctx.close();
    }
  } finally { await fx.close(); }
}
writeFileSync(join(OUT, SMOKE, "receipt.json"), JSON.stringify(receipt, null, 2));
const failed = receipt.checks.filter((x: any) => !x.ok).length;
console.log(`${receipt.checks.length - failed}/${receipt.checks.length} checks`);
process.exit(failed ? 1 : 0);
