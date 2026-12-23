// M-5391 (#5830): what Refresh does to the AI usage panel in a real headless Chrome, on the shared fixture with synthetic accounts (scratch home,
// loopback only, no vendor call). Seven accounts, so the footer is reached by scrolling: after the press the button is still in view, no account has
// opened its details, and the result is in the footer; a press followed by scrolling up leaves the person where they are.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/smoke/smoke-m5391-usage-refresh.mts
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
const SMOKE = "smoke-m5391-usage-refresh", fx = await bootFixture({ port: 0, instances: 4, classic: false }), fail: string[] = [];
const { setUsageFetcherForTests } = await import(process.env.REPO + "/src/usage/usage-api.ts");
const at = () => new Date().toISOString();
/** pressed: login1 has new numbers, the others must wait — the longest sentence there is. */
const snapshot = (pressed: boolean) => ({ fetchedAt: at(), refreshing: false, providers: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `claude:login${n}`, name: `Claude (login${n})`, profile: `login${n}`,
  backend: "claude-code", status: "ok", metrics: ["Session", "Weekly"].map((label) => ({ type: "percent", label, used: pressed && n === 1 ? 77 : 10 * n })),
  read: { source: "service", requestedAt: at(), serviceAt: at(), recordedAt: at(), ...(pressed && n > 1 ? { result: "waiting", reason: "cooldown", retryAt: new Date(Date.now() + 26_000).toISOString() } : { result: "read" }) } })) });
setUsageFetcherForTests(async () => snapshot(false)); fx.fm.getActiveUsageProviderIds = () => null;
const LOOK = `(() => { const b = [...document.querySelectorAll(".u-foot button")].at(-1), list = b.closest(".u-rail-body, .dlg-body"), r = b.getBoundingClientRect(), l = list.getBoundingClientRect(), n = document.querySelector(".u-foot .note");
  return { said: document.querySelector(".u-refresh-all")?.textContent ?? "", top: Math.round(r.top), inView: r.height > 0 && r.bottom <= Math.min(l.bottom, innerHeight) + 1 && r.top >= l.top - 1,
    noteLines: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)), open: document.querySelectorAll(".u-read-details[open]").length, details: document.querySelectorAll(".u-read-details").length,
    scrollTop: Math.round(list.scrollTop), scrolls: list.scrollHeight > list.clientHeight + 1, sideways: document.documentElement.scrollWidth > innerWidth, width: Math.round(l.width) }; })()`;
for (const c of matrix("desk-light-en,phone-dark-zh-TW")) for (const away of [false, true]) {
  const key = `${caseName(c)}-${away ? "scrolled-away" : "at-button"}`, { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${encodeURIComponent(fx.instances[0]!.name)}`, storage: { agend_usage_rail: "0" } }), errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    let hold: Promise<void> | null = null, release = () => {};
    await page.route("**/api/ai-usage*", async (r: any) => { const pressed = r.request().url().includes("force=1"); if (pressed && hold) await hold; await r.fulfill({ json: snapshot(pressed) }).catch(() => {}); });
    await page.setViewportSize(c.device === "phone" ? { width: 360, height: 640 } : { width: 1366, height: 560 });
    await page.reload();
    // A desk's header has the button; a phone's chat has it in the ⋯ sheet.
    if (c.device === "phone") { await page.locator(".chat-sheet-more:visible").click({ timeout: 10000 }); await page.locator("dialog[open]").getByRole("button", { name: c.lang === "zh-TW" ? "用量" : "Usage", exact: true }).click({ timeout: 10000 }); }
    else await page.locator("button.hd-usage:visible").first().click({ timeout: 10000 });
    const button = page.locator(".u-foot button:visible").last(); await button.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    const before: any = await page.evaluate(LOOK); await page.screenshot({ path: shotPath(SMOKE, c, `${away ? "away" : "at"}-1-before`) });
    if (away) hold = new Promise<void>((r) => { release = r; });
    await button.click();
    if (away) { await page.evaluate(`(document.querySelector(".u-foot").closest(".u-rail-body, .dlg-body")).scrollTop = 0`); release(); }
    await page.waitForSelector(".u-refresh-all", { state: "attached", timeout: 8000 }); await page.waitForTimeout(200);   // the element is there only while it says something
    const after: any = await page.evaluate(LOOK); await page.screenshot({ path: shotPath(SMOKE, c, `${away ? "away" : "at"}-2-after`) });
    const reports = await csp(), ok = before.scrolls && !!after.said && after.details === 0 && !after.sideways && !errors.length && !reports.length && (away ? after.scrollTop === 0 : before.inView && after.inView);
    console.log(key, JSON.stringify({ ok, before, after, errors, csp: reports })); if (!ok) fail.push(key);
    if (!away) { await page.waitForTimeout(6300); const later: any = await page.evaluate(LOOK), gone = !later.said && later.inView; console.log(`${key}-later`, JSON.stringify({ ok: gone, later })); if (!gone) fail.push(`${key}-later`); }
  } catch (e) { fail.push(key); console.log(key, "BROKE", String(e).split("\n").slice(0, 4).join(" | ")); await page.screenshot({ path: shotPath(SMOKE, c, `${away ? "away" : "at"}-broke`) }).catch(() => {}); }
  await ctx.close();
}
console.log(fail.length ? `FAIL ${fail.join(", ")}` : "PASS"); await fx.close(); process.exit(fail.length ? 1 : 0);
