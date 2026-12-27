/**
 * The page gate: a set of dashboard pages opened in a real Chrome on the shared fixture and measured, each on its own part
 * of the screen (not the sidebar beside it). Used by the Core pages' gate and the Fleet pages' gate; each brings its pages,
 * its content and its own list of known gaps.
 *
 * Per page and case:
 *   :ready      the page got to its content (a selector of its own), in the case's language;
 *   :overflow   nothing reaches past the window, and nothing scrolls sideways but code and tables;
 *   :contrast   text, and an empty field's placeholder, is at least 4.5:1 against what is painted behind it (3:1 when large);
 *   :tap        phone only: every control is at least --tap (44px) in both directions;
 *   :focus      every control the Tab key reaches shows that it has focus;
 *   :expected404  a page that names one address it expects a 404 from did get it (that line alone is no error);
 *   :measured   there was text to judge and something to Tab to, and the walk reached the last Tab stop;
 *   :no-errors  no page error, no CSP report from any document of the case, the sign-in page included (per case);
 *   :csp-watch  that watch works: a control document's own violation is reported, in both contexts (per case);
 *   :answers    every fixed answer was asked for in this case (per case, all pages).
 * Before it judges a page, the gate measures boxes with known answers in a real page (gate:self-test).
 *
 * What fails today is in the list (a JSON file), by kind and place with a count; every run prints the totals. The list only
 * shrinks: a new place or a higher count fails. A place is "<device or theme> <page> <up to three elements>".
 *   GATE=ci (default)   desktop and phone, each in English and zh-TW (light and dark once each per device);
 *   GATE=full           the 8-case matrix; also fails on a listed gap that is gone;
 *   PAGES=a,b           only those pages, each named once (never writes the list or calls a listed gap gone);
 *   ALLOW_UPDATE=1      with GATE=full and every page: lowers the list to this run, refuses if a count would rise;
 *   ALLOW_UPDATE=reset  adopts this run as a new baseline: a branch's first list only, reviewed as such.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { caseName, freshPage, matrix, shotPath, VIEWPORTS, type Fixture, type MatrixCase } from "./index.mts";
import { contrastMeasure, focusEnd, focusStart, focusStep, pageMeasure } from "./ui-gate-page.mts";
import { beyond, isComplete, lower, pickPages, sorted, stale, total, widen, type Counts, type Known } from "./ui-gate-ratchet.mts";
import { CSP_CONTROL, cspControl, fixAnswers, takeExpected404, watchCsp, type FixedAnswer } from "./page-gate-watch.mts";
import { GATE_KINDS } from "./gate-pages.mts";

export interface GatePage {
  /** The page's own part of the screen: only what is inside it is measured. */
  root: string;
  /** One visible match once the page has its content (not its loading state). */
  ready: string;
  path: string;
  /** Boxes on this page that scroll sideways on purpose, and a surface that is dragged to look around (pageMeasure). */
  scrolls?: string;
  pans?: string;
  /** One address (a path) this page asks and expects a 404 from. That is no page error here; a case without it fails. */
  expected404?: string;
  /** Only on this device: the other one has no such page. */
  only?: MatrixCase["device"];
  /** Opened without a session (the sign-in page). */
  signedOut?: true;
  /** After the page opened: what a person does to get to what is measured (open a dialog, type a search). */
  act?: (page: any, c: MatrixCase) => Promise<void>;
}
export interface PageGateOptions<P extends string> {
  /** The smoke's file name without .mts: its folder under OUT. */
  smoke: string;
  /** For the log lines, e.g. "Core". */
  title: string;
  /** The list of known gaps, from the checkout's root. */
  list: string;
  fx: Fixture;
  pages: Record<P, GatePage>;
  /** Fixed answers to some GET requests, for what the fixture can't provide. Each must be asked for in every case. */
  answers?: FixedAnswer[];
  /** Before each case: content that depends on the case (its language). */
  beforeCase?: (c: MatrixCase) => void | Promise<void>;
  /** After each case: the smoke's own checks. */
  afterCase?: (c: MatrixCase, check: (name: string, ok: boolean, detail?: unknown) => void) => void | Promise<void>;
}
const MAX_TABS = 200;
/** An overflow line of pageMeasure without its numbers: the place. */
const placeOf = (line: string) => line.replace(/ (right=\d+|scrolls sideways .*)$/, "");
/** Click, or tap on a phone, the first visible match. */
export const press = (page: any, c: MatrixCase, selector: string): Promise<void> => {
  const el = page.locator(selector).locator("visible=true").first();
  return c.device === "phone" ? el.tap({ timeout: 10_000 }) : el.click({ timeout: 10_000 });
};

/** Before the first page: the first visit's tour and card are off (they cover the pages). */
const quiet = (ctx: any) => ctx.addInitScript({ content: `globalThis.__name = (f) => f; try { localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1"); localStorage.setItem("agend_usage_rail", "0"); } catch {}` });

/** Tab through one page's own controls; the places whose focus cannot be seen, with a count. */
async function focusWalk(page: any, root: string): Promise<{ hidden: Counts; reached: number }> {
  const hidden: Counts = {}; let reached = 0;
  if (!(await page.evaluate(focusStart(root)))) return { hidden, reached };
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(focusStep(root)) as { out: boolean; path?: string; seen?: boolean };
    if (at.out) break;
    reached++;
    if (!at.seen) hidden[at.path!] = (hidden[at.path!] ?? 0) + 1;
  }
  await page.evaluate(focusEnd);
  return { hidden, reached };
}

/**
 * The measures, on boxes with known answers drawn into a real page (styles through the CSSOM: the page's CSP refuses
 * inline ones). Flagged: a box cut off at the edge, a shape cut off by its own drawing, and a box that scrolls sideways without being named for it; 3:1 text, and dark text faded by opacity; a 30px button; a button whose
 * focus outline is taken away, a drawn (SVG) node without a ring, and a link that appears during the walk without one.
 * Not flagged: their two counterparts, whose ring is on the node's shape or on the new link itself; a box named as scrolling on purpose, an icon further along in it, and what lies on a panning surface; text that is readable, large 3.5:1 text, disabled text; a 44px button; a
 * button with the normal ring, and one that only changes its border.
 */
async function selfTest(page: any, check: (name: string, ok: boolean, detail?: unknown) => void): Promise<void> {
  await page.evaluate(`(() => {
    const box = document.createElement("div"); box.id = "ui-gate-core";
    const add = (tag, cls, css, text) => { const el = document.createElement(tag); el.className = "gate-" + cls; if (text) el.textContent = text; for (const [k, v] of Object.entries(css)) el.style.setProperty(k, v, "important"); box.appendChild(el); return el; };
    const ink = { background: "rgb(255,255,255)", "font-size": "14px", "font-weight": "400", width: "200px", height: "20px" }, btn = { width: "60px", height: "44px", "min-height": "0", "min-width": "0", padding: "0", color: "rgb(0,0,0)", background: "rgb(255,255,255)", transition: "none" };
    for (const [k, v] of [["position", "fixed"], ["left", "0"], ["top", "0"], ["z-index", "99"], ["background", "rgb(255,255,255)"]]) box.style.setProperty(k, v);
    add("div", "wide", { width: "3000px", height: "10px" });
    for (const [cls, flow] of [["slides", "auto"], ["named", "auto"], ["pan", "hidden"]]) { const b = add("div", cls, { width: "200px", height: "16px", "overflow-x": flow, "overflow-y": "hidden" }), inner = document.createElement("div"); inner.className = "gate-in" + cls; inner.style.setProperty("width", "3000px"); inner.style.setProperty("height", "4px"); b.appendChild(inner); }
    add("p", "pale", { ...ink, color: "rgb(148,148,148)" }, "pale"); add("p", "faded", { ...ink, color: "rgb(0,0,0)", opacity: "0.4" }, "faded"); add("p", "dark", { ...ink, color: "rgb(90,90,90)" }, "dark");
    add("p", "large", { ...ink, color: "rgb(135,135,135)", "font-size": "26px" }, "large"); add("button", "off", { ...btn, color: "rgb(200,200,200)" }, "off").disabled = true;
    add("button", "small", { ...btn, height: "30px" }, "a"); add("button", "ring", btn, "b"); add("button", "ringless", { ...btn, outline: "none" }, "c");
    const edge = add("button", "edge", { ...btn, outline: "none" }, "d"); edge.style.setProperty("border", "2px solid rgb(120,120,120)");
    edge.addEventListener("focus", () => edge.style.setProperty("border-color", "rgb(0,0,200)")); edge.addEventListener("blur", () => edge.style.setProperty("border-color", "rgb(120,120,120)"));
    // Two drawn nodes: the first shows focus on the shape inside it, the second not at all.
    const svg = (tag, attrs, parent) => { const el = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); parent.appendChild(el); return el; };
    const art = svg("svg", { width: "120", height: "44" }, box);
    for (const [cls, ringed] of [["drawn", true], ["undrawn", false]]) {
      const node = svg("g", { class: "gate-" + cls, tabindex: "0" }, art), shape = svg("rect", { width: "50", height: "40", x: ringed ? "2" : "60", y: "2", fill: "none", stroke: "rgb(120,120,120)" }, node);
      node.style.setProperty("outline", "none", "important");
      if (ringed) { node.addEventListener("focus", () => shape.setAttribute("stroke", "rgb(0,0,200)")); node.addEventListener("blur", () => shape.setAttribute("stroke", "rgb(120,120,120)")); }
    }
    // Two drawings far along in the box that scrolls on purpose: a shape inside its drawing, and one its drawing cuts off.
    for (const [cls, width] of [["icon", "4"], ["cut", "900"]]) {
      const icon = svg("svg", { width: "4", height: "4" }, box.querySelector(".gate-innamed"));
      icon.style.setProperty("display", "block", "important"); icon.style.setProperty("margin-left", "2000px", "important");
      svg("rect", { class: "gate-" + cls, width, height: "4" }, icon);
    }
    // Two links that are only there once the button before them has focus.
    const opener = add("button", "opener", btn, "e");
    opener.addEventListener("focus", () => { for (const [cls, css] of [["late", {}], ["latebare", { outline: "none" }]]) { const link = add("a", cls, { ...btn, display: "inline-block", ...css }, "f"); link.href = "#"; } }, { once: true });
    document.body.appendChild(box);
  })()`);
  const root = "#ui-gate-core", m = await page.evaluate(pageMeasure(root, { scrolls: ".gate-named", pans: ".gate-pan" })) as any, k = await page.evaluate(contrastMeasure(root)) as any, f = await focusWalk(page, root);
  await page.evaluate(`document.getElementById("ui-gate-core")?.remove()`);
  const names = (places: string[]) => [...new Set(places.map((p) => /gate-([a-z]+)(?=[^>]*$)/.exec(p)?.[1]).filter(Boolean))].sort();
  const got = { overflow: names((m.overAll as string[]).map(placeOf)), contrast: names(Object.keys(k.low)), tap: names(Object.keys(m.small)), focus: names(Object.keys(f.hidden)), reached: f.reached >= 9 };   // five buttons, two drawn nodes, two late links; a scrolling box may be a stop too
  const want = { overflow: ["cut", "slides", "wide"], contrast: ["faded", "pale"], tap: ["small"], focus: ["latebare", "ringless", "undrawn"], reached: true };
  check("gate:self-test", JSON.stringify(got) === JSON.stringify(want), { got, want });
}


/** Open and measure every page in every case, print the outcome, write result.json, close the fixture and exit. */
export async function runPageGate<P extends string>(o: PageGateOptions<P>): Promise<never> {
  const { smoke, fx } = o, fm = fx.fm, started = Date.now();
  const GATE = process.env.GATE === "full" ? "full" : "ci";
  const OUT = join(process.env.OUT ?? "/tmp/smoke-out", smoke);
  mkdirSync(OUT, { recursive: true });
  const all = Object.keys(o.pages) as P[];
  const LIST = join(process.env.REPO!, o.list), allowed: Known = JSON.parse(readFileSync(LIST, "utf8"));
  const seen: Known = Object.fromEntries(GATE_KINDS.map((k) => [k, {}]));
  const r: Record<string, unknown> = { gate: GATE }, fail: string[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => { r[name] = ok ? "PASS" : { FAIL: detail ?? true }; if (!ok) fail.push(name); };
  let selfTested = false, filtered = true;
  try {
    const picked = pickPages(all, process.env.PAGES), pages = picked.pages;
    filtered = picked.filtered;
    const answers = fixAnswers(fm.healthServer, o.answers ?? []);
    fixAnswers(fm.healthServer, [{ name: "the CSP control", is: (p) => p === CSP_CONTROL.path, type: "text/html", body: CSP_CONTROL.html, headers: { "Content-Security-Policy": CSP_CONTROL.policy } }]);
    for (const c of GATE === "full" ? matrix("full") : matrix("desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
      const cn = caseName(c);
      answers.reset();
      await o.beforeCase?.(c);
      const out = await fx.browser.newContext({ viewport: VIEWPORTS[c.device], colorScheme: c.theme, locale: c.lang === "zh-TW" ? "zh-TW" : "en-US", isMobile: c.device === "phone", hasTouch: c.device === "phone" });
      await out.addInitScript({ content: `try { localStorage.setItem("agend_lang", ${JSON.stringify(c.lang)}); localStorage.setItem("agend_theme", ${JSON.stringify(c.theme)}); } catch {}` });
      const outCsp = await watchCsp(out), outWatched = await cspControl(out, fx.base, outCsp);
      const signedOut = await out.newPage(), outErrors: string[] = [];
      signedOut.on("pageerror", (e: any) => outErrors.push(String(e).slice(0, 200)));
      // Theme and language are the host's preferences once somebody is signed in (#1665): the last case's go first.
      fm.webPrefs.write("operator", new Map<string, unknown>(Object.keys(fm.webPrefs.read("operator").values ?? {}).map((k) => [k, null])));
      let inCsp: string[] = [], inWatched = false;
      const signedIn = await freshPage(fx, c, { account: "operator", beforeNavigate: async (ctx: any) => { await quiet(ctx); inCsp = await watchCsp(ctx); inWatched = await cspControl(ctx, fx.base, inCsp); } });
      check(`${cn}:csp-watch`, outWatched && inWatched, { signedOut: outWatched, signedIn: inWatched });
      fm.webPrefs.write("operator", new Map<string, unknown>([["theme", c.theme], ["lang", c.lang]]));
      for (const name of pages) {
        if (o.pages[name].only && o.pages[name].only !== c.device) continue;
        const s = o.pages[name], tag = `${cn}:${name}`, page = s.signedOut ? signedOut : signedIn.page, errorsBefore = signedIn.errors.length;
        try {
          await page.goto(fx.base + s.path);
          await s.act?.(page, c);
          await page.locator(s.ready).locator("visible=true").first().waitFor({ timeout: 15_000 });
        } catch (e) {
          await page.screenshot({ path: shotPath(smoke, cn, `${name}-not-ready`) }).catch(() => {});
          check(`${tag}:ready`, false, String(e).slice(0, 300)); continue;
        }
        await page.waitForTimeout(700);
        await page.evaluate(`document.activeElement?.blur?.()`);
        await page.screenshot({ path: shotPath(smoke, cn, name) });
        if (!selfTested) { await selfTest(page, check); selfTested = true; }
        const lang = await page.evaluate(`document.documentElement.lang`) as string;
        check(`${tag}:ready`, lang.toLowerCase().startsWith(c.lang === "zh-TW" ? "zh" : "en"), { lang });
        const m = await page.evaluate(pageMeasure(s.root, s)) as any, k = await page.evaluate(contrastMeasure(s.root)) as any;
        if (m.missing || k.missing) { check(`${tag}:ready`, false, `no ${s.root}`); continue; }
        const f = await focusWalk(page, s.root);
        const places = (counts: Counts, prefix: string): Counts => Object.fromEntries(Object.entries(counts).map(([p, n]) => [`${prefix} ${name} ${p}`, n]));
        const overflow: Counts = {};
        for (const x of m.overAll as string[]) { const p = placeOf(x); overflow[p] = (overflow[p] ?? 0) + 1; }
        if (m.pageX > 0) overflow["the page scrolls sideways"] = 1;
        const found: Known = { overflow: places(overflow, c.device), contrast: places(k.low, c.theme), tap: c.device === "phone" ? places(m.small, c.device) : {}, focus: places(f.hidden, c.device) };
        const detail: Record<string, unknown> = { overflow: m.over, contrast: k.detail };
        for (const kind of GATE_KINDS) {
          widen(seen[kind]!, found[kind]!);
          if (kind === "tap" && c.device !== "phone") continue;
          const over = beyond(found[kind]!, allowed[kind]);
          check(`${tag}:${kind}`, over.length === 0, detail[kind] ? { over, detail: detail[kind] } : over);
        }
        // Nothing measured is not a pass: a page with no text or nothing to Tab to means the measure looked at the wrong
        // thing, and one with more Tab stops than the walk takes was measured in part.
        check(`${tag}:measured`, k.judged > 0 && f.reached > 0 && f.reached < MAX_TABS, { text: k.judged, unknown: k.unknown, reached: f.reached });
        if (s.expected404) check(`${tag}:expected404`, takeExpected404(signedIn.errors, errorsBefore, fx.base + s.expected404), `no 404 from ${s.expected404}`);
        r[`${tag}:numbers`] = { text: k.judged, overPicture: k.unknown, tabStops: f.reached };
      }
      await o.afterCase?.(c, check);
      if (!filtered) check(`${cn}:answers`, answers.missing().length === 0, answers.missing());
      const errors = [...outErrors, ...signedIn.errors, ...outCsp, ...inCsp];
      check(`${cn}:no-errors`, errors.length === 0, errors.slice(0, 6));
      await out.close(); await signedIn.ctx.close();
    }
  } catch (e) {
    fail.push("error"); r.error = String((e as Error).stack ?? e).slice(0, 1500);
  } finally {
    r.seconds = Math.round((Date.now() - started) / 1000);
    const complete = isComplete({ full: GATE === "full", filtered, error: !!r.error, failed: fail });
    if (complete && !process.env.ALLOW_UPDATE) { const gone = stale(seen, allowed); check("gate:list-stale", gone.length === 0, gone); }
    r.seen = sorted(seen, GATE_KINDS);
    const totals = (list: Known) => GATE_KINDS.map((k) => `${k} ${total(list[k])}`).join(", ");
    if (process.env.ALLOW_UPDATE) {
      const write = (list: Known, how: string) => { writeFileSync(LIST, JSON.stringify(list, null, 1) + "\n"); console.log(`ALLOW_UPDATE: ${how}: ${totals(list)}`); };
      const next = lower(seen, allowed, GATE_KINDS);
      if (!complete) console.log("ALLOW_UPDATE: needs GATE=full over every page, each one measured; the list is unchanged");
      else if (process.env.ALLOW_UPDATE === "reset") write(sorted(seen, GATE_KINDS), "new baseline");
      else if ("rises" in next) console.log(`ALLOW_UPDATE: refused, ${next.rises.length} count(s) would rise; the list is unchanged`);
      else write(next.list, "lowered");
    }
    writeFileSync(join(OUT, "result.json"), JSON.stringify(r, null, 1));
    for (const f of fail.slice(0, 40)) console.log(`FAIL ${f}: ${JSON.stringify((r[f] as any)?.FAIL ?? r.error ?? "").slice(0, 900)}`);
    console.log(`Known gaps on the ${o.title} pages (${o.list}): ${totals(allowed)}`);
    console.log(fail.length ? `${o.title} UI gate FAILED (${fail.length}) in ${r.seconds}s; pictures and result.json in ${OUT}` : `${o.title} UI gate passed in ${r.seconds}s`);
    await fx.close();
    process.exit(fail.length ? 1 : 0);
  }
}
