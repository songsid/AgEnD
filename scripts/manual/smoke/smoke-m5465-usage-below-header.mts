// M-5465 (the user): the docked usage panel starts under the page's header, and the header keeps the whole width. In a real headless Chrome, on the
// shared fixture with synthetic accounts (scratch home, loopback only, no vendor call). Numbers, not only pictures:
//   on Chat, View, Log, Details and Fleet, at three widths: the header is as wide, and cuts off as little, as with the panel closed; the panel begins where
//   the header ends, reaches the right edge and the bottom, and covers nothing of the page below the header; it follows a header that moves or wraps;
//   the header's menus open over it; two chats side by side, and a window too narrow for the panel, are as before.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [BEFORE=1: only pictures] [ONLY=split: two chats side by side] npx tsx scripts/manual/smoke/smoke-m5465-usage-below-header.mts
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
import { publicRoster } from "../smoke-fixture/public-roster.mts";
const SMOKE = "smoke-m5465-usage-below-header", before = process.env.BEFORE === "1", fail: string[] = []; let passed = 0;
const roster = publicRoster(4); (roster[1] as any).displayName = "Documentation and release notes"; const fx = await bootFixture({ port: 0, roster, instances: 4, classic: false }), name = roster[1]!.name;
Object.assign(fx.fm.fleetConfig.instances[name], { effort: "high", backend: "claude-code", model: "claude-opus-5-6[1m]" });
const { setUsageFetcherForTests } = await import(process.env.REPO + "/src/usage/usage-api.ts"), at = () => new Date().toISOString();
const usage = { fetchedAt: at(), refreshing: false, providers: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `claude:login${n}`, name: `Claude (login${n})`, profile: `login${n}`, backend: "claude-code", status: "ok",
  metrics: ["Session", "Weekly"].map((label) => ({ type: "percent", label, used: 12 * n })), read: { source: "service", requestedAt: at(), serviceAt: at(), recordedAt: at() } })) };
setUsageFetcherForTests(async () => usage as any); fx.fm.getActiveUsageProviderIds = () => null;
const check = (ok: boolean, what: string, seen: unknown = "") => { console.log(ok ? "ok  " : "FAIL", what, seen === "" ? "" : "— " + JSON.stringify(seen)); if (ok) passed++; else fail.push(what); };
const LOOK = `(() => { const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; };
  const panel = document.querySelector(".main > .panel"), head = panel?.querySelector(":scope > .panel-head"), rail = document.querySelector(".shell > .u-rail"), side = document.querySelector(".sidebar");
  const cut = head ? [...head.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible" && e.clientWidth > 0).map((e) => (e.className || e.tagName) + ":" + (e.scrollWidth - e.clientWidth)) : [];
  const below = panel ? [...panel.children].filter((e) => e !== head && e.getBoundingClientRect().height > 0).map((e) => Math.round(e.getBoundingClientRect().right)) : [];
  return { head: box(head), rail: box(rail), side: side ? side.getBoundingClientRect().right : 0, cut, below, w: innerWidth, h: innerHeight, sideways: document.documentElement.scrollWidth > innerWidth }; })()`;
const near = (a: number, b: number) => Math.abs(a - b) <= 1, pages: Record<string, string> = { chat: `/ui/chat/${name}`, view: `/view/${name}`, log: `/ui/log/${name}`, details: `/ui/fleet/agent/${name}`, fleet: "/ui/fleet/org" };
for (const c of matrix("desk-light-zh-TW,desk-dark-en")) for (const width of [1200, 1366, 1920]) {
  if (process.env.ONLY === "split" && (c.theme !== "light" || width !== 1920)) continue;
  const { ctx, page, csp } = await fx.page(c, { path: pages.chat, storage: { agend_usage_rail: "0" } }), errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.route("**/api/ai-usage*", (r: any) => r.fulfill({ json: usage })); await page.setViewportSize({ width, height: 800 });
  try {
    for (const [what, path] of Object.entries(process.env.ONLY === "split" ? {} : pages)) {
      if (what !== "chat" && (c.theme === "dark" || width === 1920)) continue;
      await page.goto(fx.base + path); await page.locator(".panel-head .hd-usage").waitFor(); await page.waitForTimeout(400);
      const key = `${caseName(c)}-${width}-${what}`, shut: any = await page.evaluate(LOOK); await page.screenshot({ path: shotPath(SMOKE, c, `${width}-${what}-0-closed`) });
      await page.locator(".panel-head .hd-usage").click(); await page.locator(".shell > .u-rail .u-provider").first().waitFor(); await page.waitForTimeout(300);
      const open: any = await page.evaluate(LOOK); await page.screenshot({ path: shotPath(SMOKE, c, `${width}-${what}-1-open`) }); if (before) { console.log(key, JSON.stringify({ shut: shut.head.w, open: open.head.w, cut: open.cut, rail: open.rail })); continue; }
      check(near(open.head.w, shut.head.w) && near(open.head.r, open.w), `${key}: the header is as wide as with the panel closed`, [shut.head.w, open.head.w]);
      check(JSON.stringify(open.cut) === JSON.stringify(shut.cut), `${key}: nothing in it is cut off more`, { closed: shut.cut, open: open.cut });
      check(near(open.rail.t, open.head.b) && near(open.rail.r, open.w) && near(open.rail.b, open.h) && near(open.rail.w, 320), `${key}: the panel is under it, at the right, to the bottom`, open.rail);
      check(open.below.length > 0 && open.below.every((r: number) => r <= Math.round(open.rail.l) + 1) && !open.sideways, `${key}: it covers nothing of the page`, { ends: open.below, panel: open.rail.l });
      if (what !== "chat") continue;
      // A header menu opens over the panel: what is under the menu's last row is the menu.
      const more = page.locator(".panel-head .menu > button").last(); if (await more.count()) { await more.click(); await page.waitForTimeout(250);
        const top: any = await page.evaluate(`(() => { const m = [...document.querySelectorAll(".panel-head .menu-list, .panel-head [role=menu]")].find((e) => e.getBoundingClientRect().height > 0); if (!m) return null; const r = m.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 12); return { mine: m.contains(hit), overPanel: r.right > innerWidth - 320 && r.bottom > document.querySelector(".u-rail").getBoundingClientRect().top }; })()`);
        check(!!top?.mine && !!top?.overPanel, `${key}: the header's menu opens over the panel`, top); await page.screenshot({ path: shotPath(SMOKE, c, `${width}-chat-2-menu`) }); await page.keyboard.press("Escape"); }
      for (const [how, make, undo] of [["a line above it", `(() => { const d = document.createElement("div"); d.id = "probe"; d.textContent = "x"; d.style.height = "37px"; d.style.flexShrink = "0"; document.querySelector(".main").prepend(d); })()`, `document.getElementById("probe").remove()`],
        ["a header of two rows", `document.querySelector(".panel-head").style.minHeight = "96px"`, `document.querySelector(".panel-head").style.minHeight = ""`]] as const) {
        await page.evaluate(make); await page.waitForTimeout(150); const moved: any = await page.evaluate(LOOK); await page.evaluate(undo); await page.waitForTimeout(150); const back: any = await page.evaluate(LOOK);
        check(moved.head.b > open.head.b + 20 && near(moved.rail.t, moved.head.b) && near(back.rail.t, back.head.b), `${key}: it follows ${how}`, [open.rail.t, moved.rail.t, back.rail.t]); }
      const drop: any = await page.evaluate(`(() => { const p = document.querySelector(".p-chat"); p.classList.add("dragging"); const o = p.querySelector(".drop-overlay"), r = o?.getBoundingClientRect(); p.classList.remove("dragging"); return r ? { r: r.right, w: r.width } : null; })()`);
      check(drop === null || drop.w === 0 || drop.r <= open.rail.l, `${key}: the "drop files" area ends at the panel`, drop);
      // Too narrow for the panel: gone, the page as wide as the window; wide again: under the header again.
      await page.setViewportSize({ width: 1100, height: 800 }); await page.waitForTimeout(250); const small: any = await page.evaluate(LOOK); if (c.theme === "light" && width === 1366) await page.screenshot({ path: shotPath(SMOKE, c, "1100-chat-1-open") });
      await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(300); const again: any = await page.evaluate(LOOK);
      check(small.rail === null && near(small.head.r, 1100) && small.below.every((r: number) => near(r, 1100)) && again.rail && near(again.rail.t, again.head.b), `${key}: under 1200 px there is no panel and no gap for it; wide again it is back`, { small: small.below, again: again.rail?.t });
    }
    if (c.theme === "light" && width === 1920) {      // two chats side by side: each has a header; the panel stays beside them, from the top
      await page.goto(fx.base + pages.chat); await page.locator(".panel-head .hd-usage").click(); await page.locator(".shell > .u-rail .u-provider").first().waitFor();   // every load starts with it closed
      const row = page.locator(".v-li").filter({ has: page.locator(`a[href="/ui/chat/${encodeURIComponent(roster[2]!.name)}"]`) }).first(); await row.hover(); await row.locator(".inst-workspace > button").click();
      await row.getByRole("menuitem", { name: "在旁邊開啟", exact: true }).click(); await page.locator(".ws-pane-head").nth(1).waitFor(); await page.waitForTimeout(400); await page.screenshot({ path: shotPath(SMOKE, c, `${width}-split-1-open`) });
      const split: any = await page.evaluate(`(() => { const r = document.querySelector(".u-rail").getBoundingClientRect(), m = document.querySelector(".main").getBoundingClientRect(); return { top: r.top, left: r.left, main: m.right, heads: [...document.querySelectorAll(".ws-pane-head")].map((h) => Math.round(h.getBoundingClientRect().right)) }; })()`);
      if (!before) check(split.top === 0 && near(split.main, split.left) && split.heads.length === 2 && split.heads.every((r: number) => r <= split.left + 1), `${caseName(c)}: with two chats side by side the panel is beside the page, from the top, as before`, split); else console.log("split", JSON.stringify(split));
    }
    const reports = await csp(); check(!errors.length && !reports.length, `${caseName(c)}-${width}: no page error, nothing refused by the content policy`, [...errors, ...reports]);
  } catch (e) { fail.push(`${caseName(c)}-${width}`); console.log("BROKE", caseName(c), width, String(e).split("\n").slice(0, 3).join(" | ")); await page.screenshot({ path: shotPath(SMOKE, c, `${width}-broke`) }).catch(() => {}); }
  await ctx.close();
}
console.log(fail.length ? `FAILED ${fail.length}: ${fail.join("; ")}` : `all ok, ${passed} checks`); await fx.close(); process.exit(fail.length ? 1 : 0);
