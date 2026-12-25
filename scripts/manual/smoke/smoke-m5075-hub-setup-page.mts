// M-5075, group 3, part 1, in a real headless Chrome: Settings → Hub of the shared Fleet fixture; zh-TW and English, desk and phone; loopback only.
// The page's marks and the Hub's own reads are answered here: no Hub is set up, and nothing is written.
//   setup   the card for joining a Hub leads; while the setup form is open it is one closed line, a press opens it, and what was typed stays; cancelled, the card is back
//   host    on a Hub's own computer "Run this Hub" leads, with a link to its sign-in page; joining another Hub is last, one closed line; a link to that card finds it open
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [ONLY=host] npx tsx scripts/manual/smoke/smoke-m5075-hub-setup-page.mts
import { mkdirSync } from "node:fs"; import { join } from "node:path";
const REPO = process.env.REPO!, OUT = process.env.OUT!, only = process.env.ONLY ?? "", bad: string[] = []; mkdirSync(OUT, { recursive: true });
const { bootFixture, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts"), fx: any = await bootFixture({ port: 0, instances: 1, classic: false });
for (const name of ["startInstance", "startInstanceUnattended", "restartInstance", "restartFleet", "stopInstance"]) fx.fm[name] = async () => { throw Error("Refused lifecycle " + name); };
const HUB = "https://hub.example.test:19443", FOLD = ".s-hub-connect-fold", LINE = `${FOLD} > summary`;
const run = async (key: string, fn: (say: (what: string) => void) => Promise<void>) => { const wrong: string[] = []; try { await fn((w) => wrong.push(w)); } catch (e) { wrong.push(`BROKE ${String(e).split("\n").slice(0, 2).join(" | ")}`); } console.log(wrong.length ? "FAIL" : "ok  ", key, wrong.join("; ").slice(0, 900)); if (wrong.length) bad.push(key); };
// What stands on the page: the section's parts from the top, whether the line shows and is open, and anything cut or sideways.
const LOOK = `(() => { const shown = (e) => !!e && e.checkVisibility() && e.getBoundingClientRect().height > 0, line = document.querySelector(${JSON.stringify(LINE)}), card = document.querySelector("#hub-connection, #hub-membership"), section = document.querySelector(".s-hub-section");
  const parts = [...section.querySelectorAll("#hub-connection, #hub-membership, #hub-setup, .hub-run-settings, ${LINE}")].filter(shown).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((e) => e.id || (e.tagName === "SUMMARY" ? "line" : "run"));
  const cards = [...section.querySelectorAll(".card, ${FOLD}.s-ui-disclosure")].filter(shown).map((e) => e.getBoundingClientRect()).sort((a, b) => a.top - b.top), gaps = cards.slice(1).map((r, i) => Math.round(r.top - cards[i].bottom)).filter((g) => g >= 0);
  // A card's frame, to compare: the joining card must look like the setup card, and inside the opened line it must have none of its own.
  const frame = (sel) => { const e = document.querySelector(sel); if (!shown(e)) return ""; const c = getComputedStyle(e); return [c.paddingLeft, c.paddingTop, c.borderLeftWidth, c.borderTopLeftRadius, c.marginBottom, Math.round(e.getBoundingClientRect().width)].join(" "); }, left = (sel) => { const e = document.querySelector(sel); return shown(e) ? Math.round(e.getBoundingClientRect().left) : null; };
  // The folded line's words stand on the edge that the headings of the cards stand on; its arrow is in the middle.
  const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().left); }, head = [...section.querySelectorAll("#hub-setup h3, .hub-run-settings h3")].find(shown), arrow = line && shown(line) ? (() => { const a = getComputedStyle(line, "::after"); return Math.round(parseFloat(a.top) + parseFloat(a.height) / 2 - line.getBoundingClientRect().height / 2); })() : 0;
  return { edge: shown(line) && head ? words(line) - words(head) : 0, arrow, frames: [frame("#hub-connection"), frame("#hub-setup")], lefts: [left(".hub-run-settings h3"), left(".hub-run-settings a")], parts, line: shown(line) ? line.textContent.trim() : "", open: !!line && line.parentElement.open, card: shown(card), gaps, wide: document.documentElement.scrollWidth - innerWidth,
    cut: [...section.querySelectorAll("summary, .btn, h3, .note")].filter((e) => shown(e) && (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline" || e.getBoundingClientRect().right > innerWidth + 0.5)).map((e) => e.textContent.trim().slice(0, 40)) }; })()`;
const open = async (c: any, host: boolean, hash = "") => {
  const { ctx, page } = await fx.page(c, { path: "/settings/hub" }), errors: string[] = [], wrote: string[] = []; page.setDefaultTimeout(10000); page.on("pageerror", (e: Error) => errors.push(e.message));
  await ctx.addInitScript("globalThis.__name = (f) => f;");
  await ctx.route("**/*", async (r: any) => {
    const q = r.request(), u = new URL(q.url()), json = (body: unknown) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (u.origin !== fx.base) return r.abort();
    if (q.method() !== "GET" && u.pathname.startsWith("/api/settings/")) { wrote.push(`${q.method()} ${u.pathname}`); return r.abort(); }
    if (u.pathname.endsWith("/company-join/probe")) return json({ ok: true, hubName: "Example Hub", webOrigin: "https://typed.example.test", companyJoin: true, identity: "new", separateHosts: true, suggestedLabel: "example-computer", features: [] });
    if (u.pathname === "/api/settings/hub/setup") return json({ v: 1, initialized: false, incomplete: false, existingFleet: false });
    if (host && u.pathname === "/api/settings/hub/run") return json({ ok: true, initialized: true, enabled: true });
    if (host && /^\/api\/settings\/fleet(\/raw)?$/.test(u.pathname)) { const res = await r.fetch(); return json({ ...(await res.json()), hub: { enabled: true, hubId: "11111111-2222-4333-8444-555555555555", webOrigin: HUB } }); }
    if (q.resourceType() === "document") { const res = await r.fetch(); return r.fulfill({ response: res, body: (await res.text()).replace("<body ", '<body data-hub-setup="1" ') }); }
    return r.continue();
  });
  if (hash) await page.goto(`${fx.base}/settings/hub${hash}`); await page.reload();
  await page.locator(host ? ".hub-run-settings a" : "#hub-setup button").first().waitFor(); await page.locator("#hub-connection, #hub-membership").first().waitFor({ state: "attached" }); await page.waitForTimeout(500);
  return { ctx, page, errors, wrote, look: () => page.evaluate(LOOK) as Promise<any>, // Settings scrolls inside its own pane: for the picture, the window is as tall as the section.
    shot: async (name: string) => { const size = page.viewportSize(), tall = await page.evaluate(`Math.ceil(document.querySelector(".s-hub-section").getBoundingClientRect().height) + 420`) as number; await page.setViewportSize({ width: size.width, height: Math.max(size.height, Math.min(tall, 3200)) }); await page.waitForTimeout(150); await page.screenshot({ path: join(OUT, `${caseName(c)}-${name}.png`) }); await page.setViewportSize(size); await page.waitForTimeout(100); } };
};
const tidy = (say: (w: string) => void, at: string, l: any) => { if (Math.abs(l.edge) > 1 || Math.abs(l.arrow) > 3) say(`${at}: the line is ${l.edge} px off the edge, its arrow ${l.arrow} px off the middle`); if (l.wide > 0 || l.cut.length) say(`${at}: sideways ${l.wide}, cut ${JSON.stringify(l.cut)}`); if (new Set(l.gaps).size > 1) say(`${at}: uneven gaps ${l.gaps}`); };
try {
  for (const c of matrix("desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
    const en = c.lang === "en", words = en ? "Connect this Fleet to a Hub" : "把這個 Fleet 連接到 Hub";
    if (!only || only === "setup") await run(`${caseName(c)} setup`, async (say) => {
      const p = await open(c, false), first = await p.look(); await p.shot("setup-before"); tidy(say, "before", first); if (first.frames[0] !== first.frames[1]) say(`the two cards differ: ${first.frames.join(" | ")}`); if (first.line || !first.card || first.parts.at(-1) !== "hub-setup") say(`before: ${JSON.stringify(first)}`);
      const box = p.page.locator("#hubCompanyAddress"), typed = await box.count() > 0; 
      // Leaving the box changes the text under it, which moves the button below: leave it first, then press.
      if (typed) { await box.fill("typed.example.test"); await box.blur(); await p.page.locator("#hubCompanyLine").filter({ hasText: "Example Hub" }).waitFor(); await p.page.waitForTimeout(200); }
      await p.page.getByRole("button", { name: en ? "Set up on this computer" : "在這台電腦設定" }).click(); await p.page.locator("#hub-setup form").waitFor(); await p.page.waitForTimeout(300); const during = await p.look(); await p.shot("setup-open"); tidy(say, "form open", during);
      if (during.line !== words || during.open || during.card) say(`form open: ${JSON.stringify(during)}`);
      await p.page.locator(LINE).click(); await p.page.waitForTimeout(200); const pressed = await p.look(); await p.shot("setup-line-open"); if (pressed.frames[0].split(" ")[2] !== "0px") say(`a card in a card: ${pressed.frames[0]}`); if (!pressed.open || !pressed.card) say(`pressed: ${JSON.stringify(pressed)}`); if (typed && await box.inputValue() !== "typed.example.test") say("what was typed is gone");
      await p.page.locator(LINE).click(); await p.page.getByRole("button", { name: en ? "Cancel setup" : "取消設定" }).click(); await p.page.waitForTimeout(400); const back = await p.look(); if (back.line || !back.card) say(`cancelled: ${JSON.stringify(back)}`); if (typed && await box.inputValue() !== "typed.example.test") say("what was typed is gone after cancelling");
      if (!typed) say("no address box: the fixture drew another card"); if (p.errors.length || p.wrote.length) say(`errors ${p.errors} writes ${p.wrote}`); await p.ctx.close();
    });
    if (!only || only === "host") await run(`${caseName(c)} host`, async (say) => {
      const p = await open(c, true), l = await p.look(); await p.shot("host"); tidy(say, "host", l); if (l.lefts[0] !== l.lefts[1]) say(`the link stands off the edge: ${l.lefts}`); if (l.parts[0] !== "run" || l.parts.at(-1) !== "line" || l.line !== words || l.open || l.card) say(`host: ${JSON.stringify(l)}`);
      const link = p.page.locator(".hub-run-settings a"), said = [(await link.textContent()).trim(), await link.getAttribute("href"), await link.getAttribute("rel")].join(" | "); if (said !== `${en ? "Open Hub sign-in" : "開啟 Hub 登入"} | ${HUB}/ui/hub | noopener noreferrer`) say(`the link: ${said}`);
      if (p.errors.length || p.wrote.length) say(`errors ${p.errors} writes ${p.wrote}`); await p.ctx.close();
      const q = await open(c, true, "#join=example"), o = await q.look(); if (!o.card || o.line) say(`from a link: ${JSON.stringify(o)}`); await q.ctx.close();
    });
  }
} finally { await fx.close(); }
console.log(bad.length ? `FAILED ${bad.length}` : "all ok"); process.exit(bad.length ? 1 : 0);
