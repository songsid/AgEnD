// M-5731 PR 2 (the user, 12-27): arrange the agent list by hand, with real drags in a real browser. The real app on the shared
// fixture (in-process FleetManager, scratch home, loopback only, made-up agents). Headless Chromium, a desk of 1366×900. Per case:
//   1 the list as it comes; 2 an agent held over another group: the line shows where it lands; dropped, it is there, with Undo;
//   3 a folded group opens under a held agent; 4 Alt + ↓ moves the focused row over a group's edge and keeps the focus;
//   5 in Edit a group of one's own is added, and an agent dragged into it; a reload has the same list, and so has the page a
//     second admin (an account of their own) has had open since the start,
//     and a phone, where nothing can be dragged: it leaves the empty group out;
//   6 "Reset to automatic…" asks, says it is for everyone, and brings the first list back.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [CASES=light-en,dark-zh-TW] npx tsx scripts/manual/smoke/smoke-arrange-list-m5731.mts
// ui-gate: {"name": "Arrange the agent list by hand (drag, keyboard, own groups, reset)", "hp": 19775}
import { bootFixture, freshPage, mounted, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = "smoke-arrange-list-m5731";
const A = (name: string, displayName: string, backend: string, team: string) => ({ name, displayName, backend, team });
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 19775), classic: false, roster: [
  { name: "general", displayName: "General", backend: "claude-code", general: true },
  A("api-gateway", "API gateway", "codex", "Platform"), A("billing", "Billing", "claude-code", "Platform"), A("data-pipeline", "Data pipeline", "kiro-cli", "Platform"),
  A("docs-site", "Docs site", "claude-code", "Product"), A("mobile-app", "Mobile app", "grok", "Product"), A("web-dev", "Web dev", "claude-code", "Product"),
] as any });
// A small roster gets no teams from the fixture: the agents' groups are their tags.
const TAG: Record<string, string> = { "api-gateway": "Platform", billing: "Platform", "data-pipeline": "Platform", "docs-site": "Product", "mobile-app": "Product", "web-dev": "Product" };
for (const [n, tag] of Object.entries(TAG)) (fx as any).fm.fleetConfig.instances[n].tags = [tag];
(fx as any).fm.saveFleetConfig();
const KEYS = ["nav.order", "nav.groups", "nav.collapsed", "nav.density", "nav.sort", "nav.filter"];
const clear = () => (fx as any).fm.webPrefs.writeForViewer("operator", new Map<string, unknown>(KEYS.map((k) => [k, null])));
const results: Array<{ name: string; ok: boolean; failed: string[] }> = [];
const START = { Platform: ["api-gateway", "billing", "data-pipeline"], Product: ["docs-site", "mobile-app", "web-dev"] };
/** Each group's agents as drawn, by its heading; the General's own head and Favorites left out. */
const groupsOf = (page: any): Promise<Record<string, string[]>> => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#instanceList .v-group")].filter((g) => g.querySelector("[data-group]"))
  .map((g) => [(g.querySelector(".v-group-head .grow") as HTMLElement).textContent!.trim(), [...g.querySelectorAll("[data-agent-row]")].map((r) => r.getAttribute("data-agent-row")!)])));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

try {
  for (const look of (process.env.CASES ?? "light-en,dark-zh-TW").split(",")) {
    const [theme, ...l] = look.split("-"), lang = l.join("-") as "en" | "zh-TW", zh = lang === "zh-TW", failed: string[] = [], errs: string[] = [];
    const need = (ok: unknown, what: string) => { if (!ok) failed.push(what); };
    clear();
    const open = async (account?: "operator", device: "desk" | "phone" = "desk") => {
      const p = await freshPage(fx, { device, theme: theme as "light" | "dark", lang }, { account, path: "/ui/chat/general", beforeNavigate: async (ctx: any) => { await ctx.addInitScript({ content: "window.__name = (f) => f" }); } });
      p.page.on("pageerror", (e: any) => errs.push(String(e).slice(0, 200)));
      need(await mounted(p.page, 30000), "the app mounted"); await p.page.waitForSelector('#instanceList [data-agent-row="web-dev"]', { state: "attached" }); await p.page.waitForTimeout(500);
      return p;
    };
    const { page, ctx } = await open("operator"), other = await open(), phone = await open(undefined, "phone");   // all before anything is arranged: freshPage takes no other state
    const shot = (n: string) => page.screenshot({ path: shotPath(SMOKE, look, n), clip: { x: 0, y: 0, width: 420, height: 820 } });
    const row = (n: string) => page.locator(`#instanceList [data-agent-row="${n}"] a.inst`), head = (n: string) => page.locator("#instanceList .v-group-head[data-group]", { hasText: n });
    const shows = async (want: Record<string, string[]>, what: string, on = page, ms = 2000) => { let got = {}; for (let i = 0; i < ms / 100; i++) { got = await groupsOf(on); if (same(got, want)) return; await on.waitForTimeout(100); } need(false, `${what}: ${JSON.stringify(got)}`); };
    /** Hold `from` with the mouse over `to`: its upper (0.2) or lower (0.8) part. */
    const hold = async (from: any, to: any, part: number) => {
      const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
      await page.mouse.move(a.x + 60, a.y + a.height / 2); await page.mouse.down(); await page.mouse.move(a.x + 66, a.y + a.height / 2 + 6, { steps: 3 });
      await page.mouse.move(b.x + 60, b.y + b.height * part, { steps: 8 });
      // A real mouse reports "over" all the time; here only when it moves, and the move that enters a row reports only "entered".
      await page.mouse.move(b.x + 62, b.y + b.height * part, { steps: 2 }); await page.waitForTimeout(150);
    };
    const drop = async () => { await page.mouse.up(); await page.mouse.move(900, 700); await page.waitForTimeout(250); };
    try {
      await shows(START, "1. the list as it comes"); await shot("1-automatic");

      await hold(row("billing"), row("mobile-app"), 0.2);
      need(await row("mobile-app").evaluate((e: Element) => e.classList.contains("drop-before") && getComputedStyle(e).backgroundImage !== "none"), "2. a line shows where it lands");
      await shot("2-held"); await drop();
      await shows({ Platform: ["api-gateway", "data-pipeline"], Product: ["docs-site", "billing", "mobile-app", "web-dev"] }, "2. dropped between two agents of another group");
      need(new URL(page.url()).pathname === "/ui/chat/general", "2. a drag opens no chat");
      const said = page.locator(".toast", { hasText: zh ? "已將 Billing 移到「Product」" : "Billing moved to Product" });
      need(await said.isVisible(), "2. it says so"); await page.screenshot({ path: shotPath(SMOKE, look, "3-moved") });
      await said.getByRole("button", { name: zh ? "復原" : "Undo" }).click(); await shows(START, "2. Undo");

      await head("Product").click(); await page.waitForTimeout(250);
      await hold(row("api-gateway"), head("Product"), 0.5); await page.waitForTimeout(800);
      need(await row("web-dev").isVisible(), "3. a folded group opens under a held agent");
      const last = (await row("web-dev").boundingBox())!; await page.mouse.move(last.x + 60, last.y + last.height * 0.8, { steps: 5 }); await page.mouse.move(last.x + 62, last.y + last.height * 0.8, { steps: 2 }); await page.waitForTimeout(150); await drop();
      await shows({ Platform: ["billing", "data-pipeline"], Product: ["docs-site", "mobile-app", "web-dev", "api-gateway"] }, "3. dropped at its end");

      await page.keyboard.press("Tab"); await row("data-pipeline").focus(); await page.keyboard.press("Alt+ArrowDown");
      await shows({ Platform: ["billing"], Product: ["data-pipeline", "docs-site", "mobile-app", "web-dev", "api-gateway"] }, "4. Alt + ↓ over the edge");
      need(await page.evaluate(() => document.activeElement?.closest("[data-agent-row]")?.getAttribute("data-agent-row")) === "data-pipeline", "4. the focus stays on the row");
      need(/1/.test(await page.locator("#instanceList > [aria-live]").textContent() ?? ""), "4. a screen reader hears its place");

      await page.locator("#instanceList .fav-edit").click(); await page.locator("#instanceList .v-group-new").click();
      const mine = zh ? "夜間值班" : "Night shift";
      await page.locator(".v-group-name input").fill(mine); await page.keyboard.press("Enter"); await page.waitForSelector(".v-group-empty"); await shot("4-own-group-empty");
      // Another page reads the preferences again when a status frame says they changed. The fleet sends one every few seconds; here by hand.
      const tell = async () => { await page.waitForTimeout(700); (fx as any).fm.emitSseEvent("status", (fx as any).fm.getUiStatus()); };
      await phone.page.locator("#sbOpen").tap(); await phone.page.waitForTimeout(600); await tell();
      await phone.page.waitForSelector(".v-group-empty", { state: "attached", timeout: 12000 });
      need(!(await phone.page.locator(".v-group-empty").isVisible()) && !(await phone.page.locator("#instanceList .v-group-head[data-group]", { hasText: mine }).isVisible()), "5. a phone shows no empty group");
      await hold(row("web-dev"), page.locator(".v-group-empty"), 0.5); await drop();
      const arranged = { Platform: ["billing"], Product: ["data-pipeline", "docs-site", "mobile-app", "api-gateway"], [mine]: ["web-dev"] };
      await shows(arranged, "5. an agent dragged into a group of one's own"); await shot("5-own-group");
      await page.waitForTimeout(700); await page.reload(); await page.waitForSelector('#instanceList [data-agent-row="web-dev"]'); await shows(arranged, "5. the same after a reload");
      await tell();
      await shows(arranged, "5. a second admin's open page follows", other.page, 12000);
      await shows(arranged, "5. so does the phone", phone.page, 12000);
      const onPhone = phone.page.locator("#instanceList .v-group-head[data-group]", { hasText: mine }); await onPhone.scrollIntoViewIfNeeded();
      need(await onPhone.isVisible(), "5. the phone shows the group once it has an agent"); await phone.page.screenshot({ path: shotPath(SMOKE, look, "5-phone") });

      await page.locator("#instanceList .nav-sort-btn").click(); await page.locator("#instanceList .nav-reset").scrollIntoViewIfNeeded(); await shot("6-menu"); await page.locator("#instanceList .nav-reset").click();
      const ask = page.locator("dialog[open]"); await ask.waitFor();
      need((await ask.textContent())?.includes(zh ? "要為所有人恢復自動排列嗎" : "Reset the list for everyone"), "6. it asks, and says for whom");
      await page.screenshot({ path: shotPath(SMOKE, look, "7-reset-question") });
      await ask.getByRole("button", { name: zh ? "恢復" : "Reset", exact: true }).click(); await shows(START, "6. the first list again");
      await page.waitForTimeout(700);
      const kept = (fx as any).fm.webPrefs.readForViewer("operator").values; need(!("nav.order" in kept) && !("nav.groups" in kept), "6. nothing is kept");
      need(errs.length === 0, `page errors: ${errs.join(" | ")}`);
    } catch (err) {
      failed.push(`threw: ${String(err).slice(0, 300)}`); await page.screenshot({ path: shotPath(SMOKE, look, "error") }).catch(() => {});
    }
    results.push({ name: look, ok: failed.length === 0, failed }); await ctx.close(); await other.ctx.close(); await phone.ctx.close();
  }
} finally {
  clear();
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.failed.length ? " — " + r.failed.join("; ") : ""}`);
  await fx.close();
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
