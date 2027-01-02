// S-1898: pictures and measurements of the preview, headless. Started by look.sh; the server is already up. Never merged.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { REPO, CHROME, OUT, URL: TRY } = process.env as Record<string, string>;
const { chromium } = createRequire(REPO + "/package.json")("playwright-core");
mkdirSync(OUT, { recursive: true });
// Each width has a sample agent of its own: they run side by side and switch its model and account.
const AGENTS: Record<number, string> = { 920: "sample-05", 1024: "sample-09", 1150: "sample-13", 1200: "sample-17", 1280: "web-chat-dev", 1440: "sample-25", 1920: "sample-29" };
const WIDTHS = (process.env.WIDTHS?.split(",").map(Number)) ?? [920, 1024, 1150, 1280, 1440, 1200, 1920], rows: any[] = [], bad: string[] = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
async function width(w: number) {
  const under = w < 1120, CONTROL = under ? ".rt-chip" : ".rt-box", MODEL = under ? ".rt-chip b" : ".rt-part-model";   // choice A is under the message box below 1120
  const dark = w === 1280, ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: dark ? "dark" : "light", locale: "zh-TW" });
  await ctx.addInitScript("globalThis.__name = (f) => f;");
  const page = await ctx.newPage(), errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message)); page.setDefaultTimeout(8000);
  const origin = new URL(TRY).origin;
  await page.goto(TRY); await page.waitForURL(/\/ui\/chat\//); await page.goto(`${origin}/ui/chat/${AGENTS[w]}`); await page.waitForSelector(CONTROL);
  const snap = (name: string) => page.screenshot({ path: `${OUT}/${w}-${name}.png` });
  const pick = async (p: string, label: string) => { await page.locator(`.rt-pv input[name="rt-${p}"]`).nth({ a: 0, b: 1, now: 2 }[label]!).check(); await page.waitForTimeout(120); };
  const measure = async (name: string) => {
    const m = await page.evaluate(() => {
      const box = (q: string) => { const e = document.querySelector(q) as HTMLElement | null, r = e?.getBoundingClientRect(); return r && r.width ? { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) } : null; };
      const h1 = document.querySelector(".p-chat .panel-title h1") as HTMLElement, rt = document.querySelector(".rt-box");
      const title = document.querySelector(".p-chat .panel-title") as HTMLElement, next = title?.nextElementSibling as HTMLElement | null;
      const last = [...document.querySelectorAll(".p-chat p, .p-chat div, .p-chat span")].filter(e => e.textContent?.includes("已經開始。做完")).pop();
      return { name: h1?.textContent, model: document.querySelector(".rt-part-model")?.textContent ?? null, nameShown: h1?.clientWidth, nameFull: h1?.scrollWidth, give: rt?.getAttribute("data-give") ?? null, box: box(".rt-box"), chip: box(".rt-chip"), tag: box(".rt-tag"), title: box(".p-chat .panel-title"), nextLeft: next ? Math.round(next.getBoundingClientRect().left) : null,
        text: (rt ?? document.querySelector(".rt-chip"))?.textContent ?? null, listEnd: (() => { const s = document.querySelector("#sidebar"), p = document.querySelector(".rt-pv"); return s && p ? [...s.children].some(e => { const a = e.getBoundingClientRect(); return a.height > 0 && getComputedStyle(e).position !== "absolute" && a.bottom > p.getBoundingClientRect().top + 1; }) : false; })(), pop: box(".rt-pop"), palette: box(".cmd-palette"), composer: box(".p-chat .composer"), note: box(".rt-note"), last: last ? Math.round(last.getBoundingClientRect().top) : null, sideways: document.documentElement.scrollWidth > innerWidth,
        cut: [...document.querySelectorAll(".p-chat .panel-sub .sub-topic-hd, .p-chat .panel-sub .chat-exception, .rt-box .rt-part, .rt-slash .cmd-desc, .rt-tag")].filter(e => (e as HTMLElement).offsetWidth && (e.scrollWidth > e.clientWidth + 1 || Math.min(e.closest(".panel-sub")?.getBoundingClientRect().right ?? 1e9, e.closest(".panel-title")?.getBoundingClientRect().right ?? 1e9) + 1 < e.getBoundingClientRect().right)).map(e => e.textContent), modelWidth: (document.querySelector(".rt-part-model") as HTMLElement | null)?.clientWidth ?? null, hiddenRows: [...document.querySelectorAll(".rt-slash")].some(e => e.scrollHeight > e.clientHeight + 1), usage: box(".hd-usage"), panel: box(".rt-pv"), chat: box(".p-chat") };
    });
    rows.push({ w, case: name, ...m });
    if (m.box && m.nextLeft !== null && m.box.r > m.nextLeft) bad.push(`${w} ${name}: the box ends at ${m.box.r}, past ${m.nextLeft}`);
    if (m.box && m.title && m.box.r > m.title.r + 1) bad.push(`${w} ${name}: the box leaves the title area`);
    if (m.give === "tight") m.cut = m.cut.filter(x => x !== m.model);   // the last resort: the model ends in "…"
    if (m.give === "tight" && m.modelWidth! < 56) bad.push(`${w} ${name}: the model has ${m.modelWidth} px`);
    if (m.listEnd) bad.push(`${w} ${name}: the preview panel covers the sidebar`);
    if (m.chip && m.composer && Math.abs(m.composer.r - m.chip.r) > 24) bad.push(`${w} ${name}: the button ends at ${m.chip.r}, the message box at ${m.composer.r}`);
    if (m.hiddenRows) bad.push(`${w} ${name}: the slash list hides rows`);
    if (m.cut.length) bad.push(`${w} ${name}: cut: ${m.cut.join(", ")}`);
    if (m.tag && m.usage && (m.usage.l < m.tag.r - 1 || m.usage.l - m.tag.r > 20)) bad.push(`${w} ${name}: the account ends at ${m.tag.r}, Usage starts at ${m.usage.l}`);
    if (m.panel && m.chat && m.panel.r > m.chat.l) bad.push(`${w} ${name}: the preview panel covers the chat`);
    if (m.sideways) bad.push(`${w} ${name}: the page scrolls sideways`);
    return m;
  };
  const step = async (name: string, run: () => Promise<void>) => { try { await run(); } catch (e) { bad.push(`${w} ${name}: ${(e as Error).message.split("\n")[0]}`); await snap(`${name}-failed`).catch(() => {}); await page.keyboard.press("Escape").catch(() => {}); } };
  const over = (a: any, b: any) => a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

  await step("a", async () => { await page.waitForTimeout(400); await snap("a"); if ((await measure("a")).last === null) bad.push(`${w} a: no messages on the page`); });
  for (const kind of ["cli", "account", "model", "effort"]) await step(`a-menu-${kind}`, async () => {
    const part = page.locator(`.rt-part-${kind}`); if (!(await part.isVisible())) { rows.push({ w, case: `a-menu-${kind}`, hidden: true }); return; }
    await part.click(); await page.waitForSelector(".rt-pop button"); await page.waitForTimeout(260); await snap(`a-menu-${kind}`);
    const m = await measure(`a-menu-${kind}`), at = await part.boundingBox(); if (over(m.pop, at && { l: at.x, r: at.x + at.width, t: at.y, b: at.y + at.height })) bad.push(`${w} ${kind}: the menu covers its control`);
    await page.keyboard.press("Escape"); await page.waitForSelector(".rt-pop", { state: "detached" });
  });
  await step("switch", async () => {
    const before = await measure("switch-before"), to = (await page.locator(MODEL).textContent())?.includes("Sonnet") ? "Opus 5.6" : "Sonnet 5.6";   // the widths share one sample agent
    await page.locator(MODEL).click(); await page.locator(".rt-row", { hasText: to }).click();
    await page.waitForFunction((q) => document.querySelector(q)?.textContent === "切換中…", MODEL); await snap("switching"); await measure("switching");
    await page.waitForFunction(([q, v]) => document.querySelector(q!)?.textContent === v, [MODEL, to]); const after = await measure("switch-after");
    if (before.last !== after.last) bad.push(`${w} switch: the messages moved ${before.last} → ${after.last}`);
  });
  await step("refused", async () => { await page.locator(MODEL).click(); await page.locator(".rt-row", { hasText: "Fable 5.2" }).click(); await page.waitForSelector(".rt-error"); await page.waitForTimeout(220); await snap("refused"); await page.keyboard.press("Escape"); });
  await step("account", async () => { if (w < 1150) return; const before = await measure("account-before"); await page.locator(".rt-part-account").click(); await page.locator(".rt-row:not(.on)").first().click(); await page.waitForSelector(".rt-note"); if ((await page.locator(".rt-box").textContent())?.includes("切換中")) bad.push(`${w} account: the result line is there before the new value`); await page.waitForTimeout(220); await snap("account-note");
    const after = await measure("account-after"); if (before.last !== after.last) bad.push(`${w} account: the messages moved ${before.last} → ${after.last}`); await page.locator(".rt-note .icon-btn").click(); });
  await step("b", async () => { await pick("p1", "b"); await snap("b"); await measure("b"); await page.locator(".rt-chip").click(); await page.waitForSelector(".rt-pop .rt-row"); await page.waitForTimeout(260); await snap("b-menu"); await measure("b-menu"); await page.keyboard.press("Escape"); });
  await step("tag", async () => { await pick("p3", "b"); await snap("b-tag"); await measure("b-tag"); await pick("p1", "a"); await snap("a-tag"); await measure("a-tag"); await pick("p3", "a"); });
  for (const v of ["a", "b"]) await step(`slash-${v}`, async () => { await pick("p4", v); await page.locator("#msgIn").click(); await page.keyboard.type("/"); await page.waitForSelector(".rt-slash"); await page.waitForTimeout(180); await snap(`slash-${v}`); await measure(`slash-${v}`);
    await page.keyboard.type("模型"); await page.waitForTimeout(80); await snap(`slash-${v}-typed`); rows.push({ w, case: `slash-${v}-typed`, text: await page.locator(".rt-slash").innerText() }); await page.keyboard.press("Control+a"); await page.keyboard.press("Backspace"); });
  await step("now", async () => { await pick("p1", "now"); await pick("p4", "now"); await snap("now"); await measure("now");
    for (const agent of ["release-long-name", "paused-one"]) { await page.goto(`${origin}/ui/chat/${agent}`); await page.waitForSelector(".rt-pv"); await page.waitForTimeout(250); await snap(`now-${agent}`); await measure(`now-${agent}`); }
    await pick("p1", "a"); });
  for (const agent of ["release-long-name", "with-sub-topics", "always-busy", "paused-one", "kiro-two-accounts", "grok-one-account"]) await step(agent, async () => { await page.goto(`${origin}/ui/chat/${agent}`); await page.waitForSelector(CONTROL); await page.waitForTimeout(250); await snap(agent); await measure(agent); });
  await step("usage", async () => { await page.goto(`${origin}/ui/chat/release-long-name`); await page.waitForSelector(CONTROL); await page.locator(".hd-usage").first().click(); await page.waitForTimeout(500); await snap("usage-open"); await measure("usage-open"); });
  if (errors.length) bad.push(`${w}: page errors: ${[...new Set(errors)].join(" | ").slice(0, 400)}`);
  await ctx.close();
}
await Promise.all([0, 1, 2].map(async k => { for (let i = k; i < WIDTHS.length; i += 3) await width(WIDTHS[i]).catch(e => bad.push(`${WIDTHS[i]}: ${(e as Error).message.split("\n")[0]}`)); }));
await browser.close();
writeFileSync(`${OUT}/results.json`, JSON.stringify({ rows, bad }, null, 1));
for (const r of rows) if (r.nameFull) console.log(r.w, r.case, "| name", `${r.nameShown}/${r.nameFull}`, "| gives", r.give || "-", "|", r.text);
console.log(bad.length ? `TO LOOK AT ${bad.length}\n${bad.join("\n")}` : "NOTHING FOUND", `\ncases ${rows.length}`);
process.exit(bad.length ? 1 : 0);
