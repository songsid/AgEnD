// M-4801 phase 4b, real-app captures: AI subscription usage with an account no agent uses, its ⓘ's "Manage this account",
// the Settings → AI accounts & keys row it lands on (focused), that row's "View usage" opening the usage dialog at the
// account (focused), and the note for an account that has gone. Real web HTTP, sessions and DOM (scripts/manual/
// smoke-fixture: a scratch FleetManager, web server only — no CLI, no tmux, no fleet start); synthetic usage rows and
// account list, no account or network. Plain agent names (no chat-id shape).
//   REPO=<checkout> PW_DIR=<dir with playwright-core> OUT=<dir> [MATRIX=full] npx tsx scripts/manual/usage-links-m4801/capture.mts
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, shotPath } from "../smoke-fixture/index.mts";

const smoke = "usage-links-m4801", OUT = process.env.OUT!, REPO = process.env.REPO!;
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => {
  receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)?.slice(0, 300)}`}`);
};

const usageApi = await import(REPO + "/src/usage/usage-api.ts");
const HOUR = 3_600_000;
const pct = (label: string, key: string, used: number, windowH: number, resetH: number) =>
  ({ type: "percent", label, labelI18n: { key }, used, windowMs: windowH * HOUR, resetsAt: new Date(Date.now() + resetH * HOUR).toISOString() });
const rows = () => [
  { id: "claude", name: "Claude (default)", defaultLogin: true, backend: "claude-code", status: "ok", plan: "Max",
    metrics: [pct("Session", "usage.metric.session", 22, 5, 3), pct("Weekly", "usage.metric.weekly", 41, 168, 70)] },
  { id: "claude:work", name: "Claude (work)", profile: "work", backend: "claude-code", status: "ok", plan: "Team",
    metrics: [pct("Session", "usage.metric.session", 8, 5, 4), pct("Weekly", "usage.metric.weekly", 63, 168, 30)] },
  { id: "codex:spare", name: "Codex (spare)", profile: "spare", noAgents: true, backend: "codex", status: "ok",
    metrics: [pct("Session", "usage.metric.session", 3, 5, 2), pct("Weekly", "usage.metric.weekly", 12, 168, 100)] },
];
usageApi.setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: rows() }));

const none = { agents: [], classic: [], fleetDefault: false };
const ACCOUNTS = { clis: [
  { backend: "claude-code", profiles: true, installed: true, fleetDefault: null, agents: [{ name: "general", profile: null }], rows: [
    { scope: { kind: "host" }, backend: "claude-code", profile: null, state: "usable", signIn: true, identity: { maskedEmail: "op***@example.com", plan: "max" }, usedBy: { agents: ["general"], classic: [], fleetDefault: true } },
    { scope: { kind: "host" }, backend: "claude-code", profile: "work", state: "usable", signIn: true, identity: { maskedEmail: "te***@example.com", plan: "team" }, usedBy: none },
  ] },
  { backend: "codex", profiles: true, installed: true, fleetDefault: null, agents: [{ name: "docs-site-builder", profile: null }], rows: [
    { scope: { kind: "host" }, backend: "codex", profile: null, state: "usable", signIn: true, usedBy: { agents: ["docs-site-builder"], classic: [], fleetDefault: true } },
    { scope: { kind: "host" }, backend: "codex", profile: "spare", state: "usable", signIn: true, usedBy: none },
  ] },
] };

const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "general", displayName: "General", backend: "claude-code", general: true },
  { name: "docs-site-builder", displayName: "Docs site builder", backend: "codex" },
] });
const fm = fx.fm;
fm.accountsView = async () => JSON.parse(JSON.stringify(ACCOUNTS));
fm.getActiveUsageProviderIds = () => new Set(rows().map(r => r.id));
const ANCHOR = "account:codex:spare", HASH = "#" + encodeURIComponent(ANCHOR);
const W = (zh: boolean) => zh
  ? { manage: "管理這個帳號", view: "查看用量", gone: "這台電腦上已經沒有那個帳號。以下是目前的帳號。" }
  : { manage: "Manage this account", view: "View usage", gone: "That account isn't on this computer any more. These are the accounts it has now." };

try {
  for (const c of matrix(process.env.MATRIX ?? "desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
    const tag = caseName(c), zh = c.lang === "zh-TW", words = W(zh), phone = c.device === "phone";
    // A desk shows the usage rail on the chat page; a phone opens usage from an agent's chat: ⋯ → the Usage tile.
    const { ctx, page, csp } = await fx.page(c, { path: phone ? "/ui/chat/general" : "/ui", host: true, storage: phone ? {} : { agend_usage_rail: "1" } });
    const errors: string[] = [];
    page.on("pageerror", (e: any) => errors.push(String(e)));
    const shot = async (name: string) => {
      const text = await page.evaluate(() => document.body.innerText);
      check(`${tag}/${name}: no chat-id shape on the page`, !/-t\d{6,}/.test(text), text.match(/\S*-t\d{6,}\S*/)?.[0]);
      const over = await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);
      check(`${tag}/${name}: no horizontal overflow`, over <= 0, over);
      const file = shotPath(smoke, c, name);
      await page.screenshot({ path: file });
      receipt.pictures.push(file.slice(file.lastIndexOf("/") + 1));
    };
    try {
      // 1. The panel: the rail on a desk, the ◔ dialog on a phone. The account no agent uses, its ⓘ open.
      if (phone) {
        await page.locator(".chat-sheet-more").first().click();
        await page.locator(".chat-sheet-tile").filter({ hasText: zh ? "用量" : "Usage" }).first().click();
      }
      const spare = page.locator(".u-provider, .u-crow").filter({ hasText: "spare" }).first();
      await spare.waitFor({ state: "visible", timeout: 20_000 });
      await spare.locator(".u-agents-tip .info-tip-btn").first().click();
      const link = spare.locator(".u-manage-account");
      await link.waitFor({ state: "visible", timeout: 10_000 });
      check(`${tag}: the link reads ${words.manage}`, (await link.innerText()).trim() === words.manage, await link.innerText());
      check(`${tag}: the link goes to that account's Settings row`, await link.getAttribute("href") === "/settings/accounts" + HASH, await link.getAttribute("href"));
      check(`${tag}: its bubble is a region (focus can move into it)`, await spare.locator(".u-agents-tip .info-tip-body").getAttribute("role") === "region", null);
      const box = await link.boundingBox();
      check(`${tag}: the link has its own line in the bubble`, !!box && box.width > 0 && box.height > 0, box);
      if (phone) {
        receipt.phoneLinkHeight = { ...(receipt.phoneLinkHeight ?? {}), [tag]: Math.round(box?.height ?? 0) };
        // TAP=1 (the M-4801 tap-target fix): the link is a full 44 px tap target on a touch screen.
        if (process.env.TAP === "1") check(`${tag}: the link is at least 44 px tall on a touch screen`, (box?.height ?? 0) >= 44, box?.height);
      }
      await shot("1-panel-manage");

      // 2. Follow it: Settings → AI accounts & keys at that row, focused once the accounts are read.
      await link.click();
      await page.waitForURL(u => u.pathname === "/settings/accounts" && u.hash === HASH, { timeout: 15_000 });
      const focused = await page.waitForFunction((id: string) => document.activeElement?.id === id, ANCHOR, { timeout: 15_000 }).then(() => true, () => false);
      check(`${tag}: Settings focuses the account's row`, focused, await page.evaluate(() => document.activeElement?.id ?? document.activeElement?.tagName));
      const inView = await page.evaluate((id: string) => { const r = document.getElementById(id)!.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }, ANCHOR);
      check(`${tag}: the row is on screen`, inView, null);
      check(`${tag}: no gone note for an account that is here`, await page.locator(".s-account-gone").count() === 0, null);
      await shot("2-settings-row");

      // 3. View usage on that row: the usage dialog at the account, its card focused; Esc gives the focus back.
      const view = page.locator(`[id="${ANCHOR}"] .s-account-view-usage`);
      check(`${tag}: the row's button reads ${words.view}`, (await view.innerText()).trim() === words.view, await view.innerText());
      const vb = await view.boundingBox();
      if (phone) receipt.phoneViewUsageHeight = { ...(receipt.phoneViewUsageHeight ?? {}), [tag]: Math.round(vb?.height ?? 0) };
      await view.click();
      const card = page.locator("[data-usage-focus]");
      await card.waitFor({ state: "visible", timeout: 15_000 });
      check(`${tag}: one card is marked, the account's`, await card.count() === 1 && (await card.innerText()).includes("spare"), await card.count());
      check(`${tag}: the card has the focus`, await card.evaluate((e: Element) => document.activeElement === e), null);
      check(`${tag}: full cards, no compact toggle in this dialog`, await page.locator(".u-crow").count() === 0, await page.locator(".u-crow").count());
      await shot("3-view-usage");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      check(`${tag}: closing gives the focus back to View usage`, await view.evaluate((e: Element) => document.activeElement === e), null);

      // 4. A link to an account that has gone since: the list, with the note. A fresh load, as the panel's link makes
      // (a hash change on the same page would keep the previous scroll).
      await page.goto(fx.base + "/ui");
      await page.goto(fx.base + "/settings/accounts#" + encodeURIComponent("account:codex:removed"));
      const gone = page.locator(".s-account-gone");
      await gone.waitFor({ state: "visible", timeout: 15_000 });
      check(`${tag}: the gone note`, (await gone.innerText()).trim() === words.gone, await gone.innerText());
      const noteTop = await gone.evaluate((e: Element) => e.getBoundingClientRect().top);
      check(`${tag}: the gone note is on screen`, noteTop >= 0 && noteTop < (phone ? 844 : 900), noteTop);
      await shot("4-gone");
      check(`${tag}: no page errors`, errors.length === 0, errors);
      check(`${tag}: no CSP violations`, (await csp()).length === 0, await csp());
    } finally { await ctx.close(); }
  }
} finally {
  writeFileSync(join(OUT, smoke, "receipt.json"), JSON.stringify(receipt, null, 2));
  await fx.close();
}
const failed = receipt.checks.filter((x: any) => !x.ok).length;
console.log(`${receipt.checks.length - failed}/${receipt.checks.length} checks pass; ${receipt.pictures.length} pictures`);
process.exit(failed ? 1 : 0);
