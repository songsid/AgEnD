import { publicRoster } from "../smoke-fixture/public-roster.mts";
// M-5121 (the user, 12-22): in the AI usage panel's one line per login (M-3241), the head was a fixed 32–34% of the row.
// In a ~334px panel the ⓘ, the ↻ (#5239) and the cached clock left the name one letter ("c…", "vict…"). Every login's
// name must now show whole or at least 6 characters, with its ↻, ⓘ and clock in view, the percent whole and nothing
// overlapping; the reset columns line up. A row too narrow for a 24px bar drops it (the leader's ruling A), at its own
// width: its percent, its tag (whole) and its reset stay; a bar that shows is at least 24px. Desk side rail at its own 320px and widened to the
// reported 334px, and the phone's usage window at 390px. Synthetic logins of the reported lengths (4–11 characters).
// The real app on the shared fixture (in-process FleetManager, scratch home, loopback only, fake agents); /api/ai-usage
// answered by a route. Headless. Run it on the base too (SMOKE_NAME=…-before): it FAILs there.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [MATRIX=…] [HP=…] npx tsx scripts/manual/smoke/smoke-usage-one-line-names-m5121.mts
// ui-gate: {"name": "Usage one-line names keep room (M-5121)", "hp": 19713}
import { bootFixture, caseName, freshPage, matrix, mounted, shotPath } from "../smoke-fixture/index.mts";
import { writeFileSync } from "node:fs";

const SMOKE = process.env.SMOKE_NAME ?? "smoke-usage-one-line-names-m5121";
const fx = await bootFixture({ roster: publicRoster(4), port: 0, oldPort: Number(process.env.HP ?? 49022), instances: 4, classic: false });
const H = 3_600_000, soon = (h: number) => new Date(Date.now() + h * H).toISOString(), ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const pct = (label: string, key: string, used: number, windowMs: number, resetH: number) =>
  ({ type: "percent", label, labelI18n: { key }, used, windowMs, resetsAt: soon(resetH) });
const claude = (id: string, s: number, w: number, extra: Record<string, unknown> = {}) => ({ id: `claude:${id}`, backend: "claude-code", name: `Claude (${id})`,
  profile: id, status: "ok", plan: "Max (20x)", metrics: [pct("Session", "usage.metric.session", s, 5 * H, 2), pct("Weekly", "usage.metric.weekly", w, 168 * H, 96)], ...extra });
// The reported shape: six Claude logins, 4–11 characters; the longest also stale (its clock shows).
const STALE = { stale: true, staleCause: "expired", cachedAt: ago(40), hint: "Sign in again" };
// "hollis" is bound by a model's window (its most used one is model-scoped: the row is .has-models; Prism r2).
const NAMES = ["vincentwong", "marisol", "quinlan", "cassidy", "rowan", "ada4", "hollis"];
const MODEL = { type: "percent", label: "Sonnet (weekly)", labelI18n: { key: "usage.metric.named_weekly", args: ["Sonnet"] }, scope: "model", used: 88, windowMs: 168 * H, resetsAt: soon(50) };
const PROVIDERS = NAMES.map((n, i) => {
  const p = claude(n, 10 + i * 9, 20 + i * 9, n === "vincentwong" ? STALE : {});
  return n === "hollis" ? { ...p, metrics: [...p.metrics, MODEL] } : p;
});
const results: Array<{ name: string; ok: boolean; failed: string[]; rows?: unknown }> = [];

const MEASURE = `(() => {
  var out = [], starts = [];
  [].forEach.call(document.querySelectorAll('.u-cgroup[data-group="Claude"] .u-crow.is-one'), function (row) {
    var R = row.getBoundingClientRect(), bad = [];
    var shown = function (e) { var s = getComputedStyle(e); var r = e.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.left >= R.left - 0.5 && r.right <= R.right + 0.5; };
    var name = row.querySelector(".u-crow-name"), text = name ? name.textContent : "";
    // Characters showing: the whole name, or the longest prefix that fits beside the ellipsis.
    var cs = getComputedStyle(name), cv = document.createElement("canvas").getContext("2d");
    cv.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    var room = name.clientWidth, chars = text.length;
    if (name.scrollWidth > name.clientWidth + 0.5) { chars = 0; while (chars < text.length && cv.measureText(text.slice(0, chars + 1) + "…").width <= room + 0.5) chars++; }
    if (chars < Math.min(6, text.length)) bad.push("name shows " + chars + " of " + text.length + " characters (" + room + "px)");
    if (!row.querySelector(".u-account-refresh") || !shown(row.querySelector(".u-account-refresh"))) bad.push("↻ not in view");
    var tip = row.querySelector(".u-agents-tip .info-tip-btn"); if (!tip || !shown(tip)) bad.push("ⓘ not in view");
    if (row.classList.contains("is-stale")) { var st = row.querySelector(".u-crow-stale"); if (!st || !shown(st)) bad.push("clock not in view"); }
    var pctEl = row.querySelector(".u-cm-pct");
    // Text checked as text (not by width: an empty grid cell still has one); no regex here, as a template literal would
    // eat its backslashes (Prism r3).
    if (!pctEl || !shown(pctEl) || !/^[0-9]+%$/.test((pctEl.textContent || "").trim()) || pctEl.scrollWidth > pctEl.clientWidth + 0.5) bad.push("percent missing or clipped (" + (pctEl ? pctEl.textContent : "none") + ")");
    var reset = row.querySelector(".u-cm-reset");
    if (!reset || !shown(reset) || !(reset.textContent || "").trim() || reset.scrollWidth > reset.clientWidth + 0.5) bad.push("reset missing or cut");
    // The reset sits at the row's end and the percent just before it (no empty column between: Prism r2).
    if (pctEl && reset) { var gapPx = reset.getBoundingClientRect().left - pctEl.getBoundingClientRect().right; if (gapPx > 6) bad.push("percent and reset " + Math.round(gapPx) + "px apart"); }
    // The leader's ruling A: a row too narrow for a bar drops it (the percent, tag and reset stay); a bar that shows is >= 24px.
    // The bar is hidden exactly where the row's content is at most its own threshold in em of its text size (EN 22.4, model-bound 23.8; zh-TW 24.1 / 25.1) — the container query's
    // own measure — and a bar that shows is at least 24px (Prism r2).
    var rs = getComputedStyle(row), content = R.width - parseFloat(rs.paddingLeft) - parseFloat(rs.paddingRight);
    var zh = /^zh/.test(document.documentElement.lang || ""), em = parseFloat(rs.fontSize), models = row.classList.contains("has-models");
    var narrow = content <= em * (zh ? (models ? 25.1 : 24.1) : (models ? 23.8 : 22.4)) + 0.5;
    var bar = row.querySelector(".u-cm-bar"), barShown = !!bar && getComputedStyle(bar).display !== "none";
    if (narrow && barShown) bad.push("bar shown in a " + Math.round(content) + "px row");
    if (!narrow && !barShown) bad.push("bar hidden in a " + Math.round(content) + "px row");
    if (barShown && bar.getBoundingClientRect().width < 24) bad.push("bar under 24px (" + Math.round(bar.getBoundingClientRect().width) + ")");
    // The window's tag whole; a model's name may end in "…" when longer, whole in the meter's tooltip.
    // The tag whole where the bar has gone (its room is the tag's to use; the leader's look pass); with a bar, a model's
    // name may end in "…", whole in the meter's tooltip.
    var tag = row.querySelector(".u-cm-tag");
    if (!tag || !shown(tag) || !(tag.textContent || "").trim()) bad.push("tag missing");
    else if (tag.scrollWidth > tag.clientWidth + 0.5 && (narrow || !(models && (row.querySelector(".u-cm").getAttribute("title") || "").indexOf(tag.textContent) >= 0))) bad.push("tag cut (" + tag.textContent + ")");
    if (text === "hollis" && !models) bad.push("the model-bound row is not .has-models");
    var parts = [].slice.call(row.querySelectorAll(".u-crow-name, .u-agents-tip, .u-account-refresh, .u-crow-stale, .u-cm-tag, .u-cm-bar, .u-cm-pct, .u-cm-reset")).filter(shown);
    for (var i = 0; i < parts.length; i++) for (var j = i + 1; j < parts.length; j++) {
      var a = parts[i].getBoundingClientRect(), b = parts[j].getBoundingClientRect(), ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 0.5 && oy > 0.5 && !parts[i].contains(parts[j]) && !parts[j].contains(parts[i])) bad.push(parts[i].className.split(" ")[0] + " overlaps " + parts[j].className.split(" ")[0]);
    }
    // Rows switch at their own widths and size their tags: what lines up is the reset column at the row's end.
    if (reset) starts.push(Math.round(reset.getBoundingClientRect().left));
    out.push({ name: text, chars: chars, room: room, row: Math.round(R.width), content: Math.round(content), narrow: narrow, bar: barShown ? Math.round(bar.getBoundingClientRect().width) : 0, bad: bad });
  });
  var aligned = starts.every(function (x) { return Math.abs(x - starts[0]) <= 1; });
  return { rows: out, aligned: aligned, starts: starts, wide: document.documentElement.scrollWidth > document.documentElement.clientWidth };
})()`;

try {
  for (const c of matrix(process.env.MATRIX ?? "desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
    const failed: string[] = [], log: unknown[] = [];
    const need = (ok: unknown, what: string) => { if (!ok) failed.push(what); };
    const phone = c.device !== "desk";
    const p = await freshPage(fx, c, { account: "operator", path: "/ui/fleet/org", beforeNavigate: async (ctx: any) => {
      await ctx.addInitScript({ content: "window.__name = (f) => f" });
      await ctx.route(/\/api\/ai-usage(\?.*)?$/, (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ fetchedAt: new Date().toISOString(), providers: PROVIDERS }) }));
    } });
    const page = p.page;
    const errs: string[] = []; page.on("pageerror", (e: any) => errs.push(String(e).slice(0, 200)));
    const rail = `Promise.all([import("/assets/usage-dialog.js"), import("/assets/header-tools.js")]).then(function (m) { m[0].usageViewStore.set({ compact: true }); m[1].setUsageRail(true); })`;
    const dialog = `Promise.all([import("/assets/usage-dialog.js"), import("/assets/app-shell.js")]).then(function (m) { m[0].usageViewStore.set({ compact: true }); m[1].showDialog(m[0].UsageDialog, {}); })`;
    const toOneLine = () => page.evaluate(`document.querySelector('.u-cgroup[data-group="Claude"] .u-cg-toggle').click()`).then(() => page.waitForTimeout(500));
    const check = async (where: string, shot: string) => {
      const m = await page.evaluate(MEASURE) as any;
      need(m.rows.length === NAMES.length, `${where}: one line per login (${m.rows.length} of ${NAMES.length})`);
      for (const r of m.rows) need(!r.bad.length, `${where} — ${r.name}: ${r.bad.join(", ")}`);
      need(m.aligned, `${where}: the reset columns line up (${m.starts.join(",")})`);
      need(!m.wide, `${where}: the page does not scroll sideways`);
      log.push({ where, rows: m.rows.map((r: any) => ({ name: r.name, chars: r.chars, room: r.room, bar: r.bar })) });
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), shot) });
    };
    try {
      need(await mounted(page, 30000), "the app mounted");
      if (phone) {
        await page.evaluate(dialog); await page.waitForTimeout(1500);
        await toOneLine();
        await check("usage window 390px", "window-390");
      } else {
        await page.evaluate(rail); await page.waitForTimeout(1500);
        await toOneLine();
        await check("side rail 320px", "rail-320");
        await page.evaluate(`document.querySelector(".u-rail").style.width = "334px"`); await page.waitForTimeout(300);
        await check("side rail 334px", "rail-334");
      }
      need(errs.length === 0, `page errors: ${errs.join(" | ")}`);
    } catch (err) {
      failed.push(`threw: ${String(err).slice(0, 300)}`);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "error") }).catch(() => {});
    }
    results.push({ name: caseName(c), ok: failed.length === 0, failed, rows: log });
    await p.ctx.close();
  }
} finally {
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.failed.length ? " — " + r.failed.join("; ") : ""}`);
  if (process.env.OUT) writeFileSync(`${process.env.OUT}/${SMOKE}.results.json`, JSON.stringify(results, null, 2));
  await fx.close();
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
