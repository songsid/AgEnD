/**
 * M-5491 (the user's recording, an iPhone home-screen app): a second of black, the raw agent id, a flashing search icon, messages that jump, a theme that
 * changes. The page's first frame needs nothing but the page; the kept chat is the chat itself, drawn from the copy, and goes on when the agent is known.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { withEarlyReads, withFirstPaint } from "../src/web-api.js";

const ui = (f: string) => readFileSync(join(__dirname, "..", "src", "ui", f), "utf8"), html = ui("app.html");

describe("the page's first frame", () => {
  const out = withEarlyReads(withFirstPaint(html)), body = out.slice(out.indexOf("<body>")), head = out.slice(0, out.indexOf("<body>"));
  it("is drawn with nothing but the page: every style sheet and script that would hold it back comes after it", () => {
    expect(head).not.toMatch(/<link rel="stylesheet"|<script src=/); expect(head.match(/<link rel="preload" as="style"/g)).toHaveLength(6);
    const frame = body.indexOf('class="fp"'); expect(frame).toBeGreaterThan(0);
    for (const f of ["tokens.css", "app.css", "loading.css", "chat-work-bar.css", "chat-motion.css", "model-picker.css", "agend-auth.js"]) expect(body.indexOf(`/assets/${f}"`), f).toBeGreaterThan(frame);
    expect(out.match(/<script type="module" src="\/assets\/app\.js">/g)).toHaveLength(1); expect(out.match(/theme\.js|sk-boot|app-boot/g)).toBeNull();
    expect(body).toMatch(/<div id="app" class="app-root"><div class="fp"[\s\S]*<\/div><\/div>\n<link rel="stylesheet"/);
  });
  it("its script and styles are bare tags, which sendPanelHtml gives the page's nonce; the theme is chosen before the frame's script reads it", () => {
    expect(head.match(/<script>/g)).toHaveLength(3); expect(head.match(/<style>/g)).toHaveLength(1); expect(head.indexOf("window.AgendTheme")).toBeLessThan(head.indexOf("agend_first_look"));
    expect(head.indexOf("agend_first_look")).toBeGreaterThan(0); expect(out).not.toMatch(/ style="/);
  });
  it("has something WebKit counts as a picture: it holds back a page of coloured boxes until the style sheets are there", () => {
    expect(body).toMatch(/class="fp"[\s\S]*<canvas class="fp-seen" aria-hidden="true"><\/canvas><\/div><\/div>/); expect(ui("shared/first-paint.css")).not.toMatch(/\.fp-seen[^}]*(display: none|visibility)/);
  });
  it("brings the chat's own sheets with the marks its modules look for, under the page's own version", () => {
    const at = (v: string) => withFirstPaint(html.replaceAll('"/assets/', `"/assets/${v}`)), sheets = (s: string) => s.slice(s.indexOf("<body>")).match(/<link rel="stylesheet"[^>]*>/g)!;
    expect(sheets(at("v-0123456789ab/")).slice(3)).toEqual(['<link rel="stylesheet" href="/assets/v-0123456789ab/chat-work-bar.css" data-chat-work-bar-css="1">', '<link rel="stylesheet" href="/assets/v-0123456789ab/chat-motion.css" data-chat-motion-css="1">', '<link rel="stylesheet" href="/assets/v-0123456789ab/model-picker.css">']);
    for (const mark of ["chat-work-bar", "chat-motion"]) expect(ui("panel-chat.js")).toContain(`link[data-${mark}-css="1"]`); expect(ui("model-picker.js")).toContain('link[href="${assetUrl("/assets/model-picker.css")}"]');
  });
  /** The page's own script for its sheets, run on a head that already holds `linked` (what the app linked meanwhile). */
  const placing = (linked: string[] = []) => {
    const made: any[] = [], frames: Array<() => void> = [], timers: Array<[() => void, number]> = [], link = (href: string): any => ({ href, on: {} as Record<string, () => void>, removed: false, addEventListener(k: string, f: () => void) { this.on[k] = f; }, remove() { this.removed = true; }, cloneNode() { const c = link(href); made.push(c); return c; } });
    const inBody = ["tokens", "app", "work-bar"].map(link), title = { href: "title" }, inHead: any[] = [title, ...linked.map(link)];
    new Function("document", "requestAnimationFrame", "setTimeout", ui("shared/first-paint-sheets.js"))({ querySelector: (s: string) => (s === "title" ? title : null), querySelectorAll: (s: string) => (s === 'body > link[rel="stylesheet"]' ? inBody : []),
      head: { insertBefore: (e: any, at: any) => inHead.splice(inHead.indexOf(at), 0, e) } }, (f: () => void) => frames.push(f), (f: () => void, ms: number) => timers.push([f, ms]));
    return { made, inBody, order: () => inHead.map((l) => l.href), frame: () => { for (const f of frames.splice(0)) f(); }, later: (ms: number) => { for (const [f, at] of timers.splice(0)) if (at <= ms) f(); else timers.push([f, at]); } };
  };
  it("moves its sheets to the head only after the first frame, in order, before what the app has linked; one goes from the body only when its own is there", () => {
    const p = placing(["hub", "owner"]); expect(p.order()).toEqual(["title", "hub", "owner"]); p.later(0); expect(p.made).toHaveLength(0);       // no frame yet: nothing in the head for WebKit to wait for
    p.frame(); expect(p.made).toHaveLength(0); p.later(0); expect(p.order()).toEqual(["tokens", "app", "work-bar", "title", "hub", "owner"]); expect(p.inBody.some((l) => l.removed)).toBe(false);
    p.made[1].on.load(); p.made[2].on.error(); expect([p.inBody.map((l) => l.removed), p.made.map((l) => l.removed)]).toEqual([[false, true, false], [false, false, true]]);
    p.later(1000); expect(p.made).toHaveLength(3);                                                    // once
  });
  it("a page in the background, which draws no frame, moves them a second later", () => { const p = placing(); p.later(999); expect(p.made).toHaveLength(0); p.later(1000); expect(p.order()).toEqual(["tokens", "app", "work-bar", "title"]); });
  it("a page that isn't as expected is left as it is", () => {
    for (const broken of [html.replace("<!--app-boot-->", ""), html.replace('src="/assets/theme.js"', 'src="/assets/other.js"'), "<title>x</title>"]) expect(withFirstPaint(broken)).toBe(broken);
  });
  it("without a remembered look it has AgEnD's own colours, dark and light", () => {
    const tokens = ui("shared/tokens.css"), css = /<style>([\s\S]*?)<\/style>/.exec(out)![1]!;
    const first = (block: string, name: string) => new RegExp(`${name}: (#[0-9a-f]{6})`).exec(block)![1];
    const dark = tokens.slice(tokens.indexOf(":root")), light = tokens.slice(tokens.indexOf(':root[data-theme="light"] {'));
    for (const [block, from] of [[dark, css], [light, css.slice(css.indexOf(':root[data-theme="light"] {'))]] as const)
      expect([first(from, "--fp-main"), first(from, "--fp-head"), first(from, "--fp-box"), first(from, "--fp-text")]).toEqual([first(block, "--bg"), first(block, "--bg"), first(block, "--surface"), first(block, "--text")]);
  });
});

describe("the look remembered from the last visit", () => {
  const paint = { palette: "", head: "rgb(33, 33, 33)", main: "rgb(24, 20, 12)", box: "rgb(40, 34, 24)", text: "rgb(236, 236, 236)" }, size = { width: 390, headH: 91, footH: 141, boxH: 60 };
  const run = (stored: unknown, { path = "/ui/chat/ann", last = "ann", theme = "dark", palette = "", width = 390 } = {}) => {
    const set: Record<string, string> = {}, items: Record<string, string> = { agend_last_instance: last, agend_first_look: typeof stored === "string" ? stored : JSON.stringify(stored) };
    const root = { getAttribute: (k: string) => (k === "data-theme" ? theme : palette) || null, style: { setProperty: (k: string, v: string) => { set[k] = v; } } };
    new Function("document", "location", "localStorage", "window", ui("shared/first-paint.js"))({ documentElement: root }, { pathname: path }, { getItem: (k: string) => items[k] ?? null },
      { innerWidth: width, innerHeight: 844, matchMedia: () => ({ matches: false }) });
    return set;
  };
  const look = { v: 1, name: "ann", paint: { dark: paint }, size };
  it("colours and sizes for the chat that opens, also from the app's start address", () => {
    const want = { "--look-head": paint.head, "--look-main": paint.main, "--look-box": paint.box, "--look-text": paint.text, "--look-head-h": "91px", "--look-foot-h": "141px", "--look-box-h": "60px" };
    expect(run(look)).toEqual(want); expect(run(look, { path: "/ui" })).toEqual(want); expect(run(look, { path: "/" })).toEqual(want);
  });
  it("the box stands where it stood: beside the sidebar, over the line below it", () => {
    const got = run({ ...look, size: { width: 1280, mainL: 248, headH: 52, footH: 102, boxH: 56, boxGap: 47, boxL: 136, boxW: 760 } }, { width: 1280 });
    expect([got["--look-main-l"], got["--look-box-gap"], got["--look-box-l"], got["--look-box-w"]]).toEqual(["248px", "47px", "136px", "760px"]);
    const odd = run({ ...look, size: { ...size, mainL: 0, boxL: -5, boxW: 5000, boxGap: "9px" } }); expect([odd["--look-main-l"], odd["--look-box-l"], odd["--look-box-w"], odd["--look-box-gap"]]).toEqual(["0px", undefined, undefined, undefined]);
  });
  it("nothing for another chat, mode, palette or page, or a damaged record; no sizes at another width", () => {
    for (const none of [run(look, { path: "/ui/chat/bob" }), run(look, { theme: "light" }), run(look, { palette: "mint" }), run(look, { path: "/settings" }), run("{oops"), run({ ...look, v: 2 }), run(null)]) expect(none).toEqual({});
    expect(Object.keys(run(look, { width: 844 })).filter((k) => k.endsWith("-h"))).toEqual([]);
    const odd = run({ ...look, paint: { dark: { ...paint, main: "red; } body { display:none", head: 7 } }, size: { ...size, footH: 9999, headH: "1px" } });
    expect([odd["--look-main"], odd["--look-head"], odd["--look-foot-h"], odd["--look-head-h"], odd["--look-box-h"]]).toEqual([undefined, undefined, undefined, undefined, "60px"]);
  });
});

describe("the chat drawn from the copy", () => {
  const NOW = "2026-12-24T08:00:00.000Z"; let p: AppPage, app: any, chat: any, i18n: any, store: any, copies: Record<string, any> = {}, waiting: Array<{ path: string; body?: string; reply: (r: any) => void }> = [];
  const fetchFake = (url: string, init?: any) => new Promise<any>((resolve) => { waiting.push({ path: String(url).replace("http://127.0.0.1:19280", ""), body: init?.body, reply: (r) => resolve({ ok: true, status: 200, json: async () => r.body ?? {} }) }); });
  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } }); (globalThis as any).fetch = fetchFake;
    i18n = await import("/assets/app-i18n.js" as string); app = await import("/assets/app-store.js" as string); chat = await import("/ui/js/panel-chat.js" as string);
    chat.boot({ stream: { on: () => () => {} }, boot: null, deps: { fetch: fetchFake, chatCopy: { read: async (n: string) => copies[n] ?? null } } }); store = chat.store;
  });
  beforeEach(() => { waiting = []; copies = {}; app.appStore.set({ ready: false, instances: [] }); }); afterEach(async () => { await p.unmount(); }); afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  /** Set as a property in a browser, as an attribute in this page model. */
  const inert = (e: any) => e?.inert === true || (e?.getAttribute?.("inert") ?? null) !== null;
  const q = (s: string) => p.root.querySelector(s) as any, title = () => q(".p-chat .panel-head h1")?.textContent ?? "";
  const row = (id: number, text: string) => ({ boot: "b0", id, role: id % 2 ? "user" : "agent", sender: id % 2 ? "Han" : "x", text, ts: NOW });
  const head = (name: string, more = {}) => ({ name, display_name: "Report Writer", backend: "claude-code", model: "claude-opus-5-6", ...more });
  const panel = (name: string) => h(chat.ChatPanel, { route: { panel: "chat", instance: name }, navKey: `chat:${name}|1|${i18n.lang()}` });
  const status = (name: string, more = {}) => app.applyStatus({ uptime: 1, connections: 0, instances: [{ ...head(name), status: "running", state: "idle", execution_state: "idle", ...more }] });

  it("opens with the agent's name, its box and its controls in place; what can't work yet can't be pressed, and nothing says what the agent is doing", async () => {
    copies["writer-t123456"] = { saved: Date.parse(NOW), head: head("writer-t123456"), messages: [row(1, "question"), row(2, "answer")] }; await p.mount(panel("writer-t123456")); await settle(10);
    expect(title()).toBe("Report Writer"); expect(p.root.textContent).toContain("answer"); expect(q(".p-chat textarea")).not.toBeNull(); expect(q(".kept-line")).not.toBeNull();
    for (const s of [".panel-head .panel-actions", ".panel-head .panel-sub", ".work-line"]) expect(inert(q(s)), s).toBe(true);
    expect([q(".btn-send").disabled, q(".panel-sub .status"), waiting.some((w) => w.path.startsWith("/ui/history"))]).toEqual([true, null, false]);
  });
  it("goes on as the same chat when the agent is known: the header, the box and what was typed in it stay", async () => {
    copies["w-t2"] = { saved: Date.parse(NOW), head: head("w-t2"), messages: [row(1, "question"), row(2, "answer")] }; await p.mount(panel("w-t2")); await settle(10);
    const was = [q(".p-chat"), q(".p-chat .panel-head"), q(".p-chat textarea"), q(".p-chat .thread")]; store.setDraft("w-t2", "typed early"); status("w-t2"); await settle(10);
    expect([q(".p-chat"), q(".p-chat .panel-head"), q(".p-chat textarea"), q(".p-chat .thread")].map((e, i) => e === was[i])).toEqual([true, true, true, true]);
    expect([title(), store.state.drafts["w-t2"], inert(q(".panel-head .panel-actions")), q(".btn-send").disabled]).toEqual(["Report Writer", "typed early", false, false]); expect(waiting.filter((w) => w.path.startsWith("/ui/history"))).toHaveLength(1);
  });
  it("a sub-topic's parent has its name, open sub-topics are counted, and a computer is not called offline before that is known", async () => {
    const keep = await import("/ui/js/chat-copy-keep.js" as string), parent = head("boss-t70"), sub = { title: "Invoices", state: "open" }, child = { ...head("kid-t71"), parent: "boss-t70", sub_topic: sub }, all = [parent, child];
    expect([keep.headOf(child, all).kept_parent, keep.headOf(child, all).kept_subs, keep.headOf(parent, all).kept_subs, "kept_parent" in keep.headOf(parent, all)]).toEqual(["Report Writer", undefined, 1, false]);
    const open = async (name: string, inst: any) => { app.appStore.set({ ready: false, instances: [] }); copies[name] = { saved: Date.parse(NOW), head: keep.headOf(inst, all), messages: [row(2, "answer")] }; await p.mount(panel(name)); await settle(10); };
    await open("kid-t71", child); const of = q(".sub-topic-of a").textContent; expect(of).toContain("Report Writer"); expect(of).not.toContain("boss-t70"); await p.unmount();
    await open("boss-t70", parent); const chip = q(".sub-topic-chip").textContent; expect(q(".sub-topic-new")).toBeNull();
    app.applyStatus({ uptime: 1, connections: 0, instances: all.map((i) => ({ ...i, status: "running", state: "idle" })) }); await settle(10); expect(q(".sub-topic-chip").textContent).toBe(chip); await p.unmount();
    const notice = () => q(".runtime-machine-unavailable");
    const far = { ...head("far-t72"), machine_id: "m-1", machine_name: "Studio" }; await open("far-t72", far); expect([q(".runtime-machine-tag").textContent, q(".runtime-machine-offline"), notice()]).toEqual(["Studio", null, null]);
    const known = async (machine_status: string) => { app.applyStatus({ uptime: 1, connections: 0, instances: [{ ...far, machine_status, status: "running", state: "idle" }] }); await settle(10); };
    await known("online"); expect([q(".runtime-machine-offline"), notice()]).toEqual([null, null]);          // Prism: the note over the box came and went, and moved the messages
    await known("offline"); expect(q(".runtime-machine-offline")).not.toBeNull(); expect(notice()).not.toBeNull();
  });
  /** A window `width` px wide whose queries tell their listeners when it changes. */
  const windowOf = (width: number) => {
    const all = new Map<string, { matches: boolean; tell: Set<() => void> }>(), now = (s: string) => { const max = /max-width:\s*(\d+)px/.exec(s), min = /min-width:\s*(\d+)px/.exec(s); return !!(max || min) && (!max || width <= +max[1]!) && (!min || width >= +min[1]!); };
    const mm = (s: string) => { const e = all.get(s) ?? { matches: now(s), tell: new Set<() => void>() }; all.set(s, e); return { get matches() { return e.matches; }, addEventListener: (_: string, f: () => void) => e.tell.add(f), removeEventListener: (_: string, f: () => void) => e.tell.delete(f) }; };
    return { mm, to(w: number) { width = w; for (const [s, e] of all) if (e.matches !== now(s)) { e.matches = now(s); for (const f of [...e.tell]) f(); } } };
  };
  it.each([["wide from the start", [1200]], ["narrow, then wide", [390, 1200]], ["wide, then narrow", [1200, 390]]] as const)("until the agent is known no control works, whenever it appeared: %s", async (_name, widths) => {
    const was = (globalThis as any).matchMedia, win = windowOf(widths[0]), name = `ctl-t8${widths.length}${widths[0]}`, posts = () => waiting.filter((w) => w.path.startsWith("/ui/command")).length; (globalThis as any).matchMedia = win.mm;
    try {
      copies[name] = { saved: Date.parse(NOW), head: head(name, { context_pct: 82, effort: "high" }), messages: [row(1, "question"), row(2, "answer")] }; await p.mount(panel(name)); await settle(10); for (const w of widths.slice(1)) { win.to(w); await settle(10); }
      const wide = widths.at(-1) === 1200, controls = () => ["button", "a", "select"].flatMap((tag) => [".panel-head", ".dock"].flatMap((part) => [...p.root.querySelectorAll(`.p-chat ${part} ${tag}`)])) as any[];
      const works = (e: any) => { if (e.disabled) return false; for (let x = e; x && x !== p.root; x = x.parentElement) if (inert(x)) return false; return true; };
      if (wide) for (const s of [".composer-tools .ctx-ring", ".composer-tools .composer-pick", "#attachBtn"]) expect(q(s), s).not.toBeNull();
      expect(controls().length).toBeGreaterThan(3); if (wide) for (const c of ["ctx-ring", "composer-pick"]) expect(controls().some((e) => String(e.className).includes(c)), `${c} is looked at`).toBe(true); expect(controls().filter((e) => works(e) && !/sb-open/.test(e.className)).map((e) => e.className || e.id)).toEqual([]);         // but the way back to the list
      for (const b of p.root.querySelectorAll(".p-chat .dock button") as any) b.click(); store.setDraft(name, "/ctx"); await settle(5); fire(q(".p-chat textarea"), "keydown", { key: "Enter" }); await settle(5);
      expect([posts(), store.state.drafts[name], !!q(".p-chat textarea").readOnly || inert(q(".p-chat textarea"))]).toEqual([0, "/ctx", false]);
      status(name, { context_pct: 82, effort: "high" }); await settle(10);
      expect(controls().some((e) => works(e) && !/sb-open/.test(e.className))).toBe(true); expect(works(q("#attachBtn"))).toBe(true);
      if (wide) { expect([".composer-tools .ctx-ring", ".composer-tools .composer-pick"].map((s) => works(q(s)))).toEqual([true, true]); q(".composer-tools .ctx-ring").click(); await settle(5); expect(posts()).toBe(1); }
    } finally { (globalThis as any).matchMedia = was; }
  });
  it.each([["Ctrl+Enter", "look here", { key: "Enter", ctrlKey: true }], ["/steer", "/steer look here", { key: "Enter" }]] as const)("an interjection (#3731) waits for the server as well: %s sends nothing before the agent is known, and goes into the turn after", async (how, typed, key) => {
    const name = `steer-t9${typed.length}`, sent = () => waiting.filter((w) => w.path === "/ui/send").map((w) => JSON.parse(w.body ?? "{}")), press = async () => { fire(q(".p-chat textarea"), "keydown", key); await settle(5); };
    copies[name] = { saved: Date.parse(NOW), head: head(name), messages: [row(1, "question"), row(2, "answer")] }; await p.mount(panel(name)); await settle(10); store.setDraft(name, typed); await settle(5);
    await press(); expect([sent().length, store.state.drafts[name], q(".send-now")], how).toEqual([0, typed, null]);
    status(name, { state: "working", execution_state: "working", steer_supported: true, send_now_supported: true }); await settle(10); expect([sent().length, store.state.drafts[name]], "nothing goes out by itself").toEqual([0, typed]);
    await press(); expect(sent().map((b) => [b.instance, b.message, b.steer])).toEqual([[name, "look here", true]]);
  });
  it("M-5573: a message that waited, one that was interjected and one that still waits stand where the server's answer has them, with the same marks; nothing on them works before that", async () => {
    const name = "place-t5573", at = (s: number) => new Date(Date.parse(NOW) + s * 1000).toISOString(), { toKeep } = await import("../src/ui/shared/chat-copy.js" as string);
    const mine = (id: number, text: string, s: number, more: any) => ({ ...row(id, text), role: "user", sender: "Han", ts: at(s), messageId: `web-m5573${id}`, ...more }), said = (id: number, text: string, s: number) => ({ ...row(id, text), role: "agent", sender: "x", ts: at(s) });
    const live = [mine(1, "first task", 0, { delivery: "delivered" }), mine(2, "typed while it worked", 10, { delivery: "delivered", sentAt: at(40) }), mine(3, "interjected", 20, { delivery: "processing", steer: "added" }), said(4, "first answer", 30), mine(5, "still waits", 45, { delivery: "queued" }), said(6, "second answer", 50)];
    const shown = () => [...p.root.querySelectorAll(".p-chat .msg")].map((e: any) => [e.querySelector(".md")?.textContent.trim(), e.querySelector(".steer-mark")?.textContent ?? "", e.querySelector(".queue-mark")?.textContent ?? "", !!e.querySelector(".send-now")]);
    copies[name] = { saved: Date.parse(NOW), head: head(name, { cli_adapter: "acp" }), messages: toKeep(live, Date.parse(at(60))) }; await p.mount(panel(name)); await settle(10);
    const kept = shown(); expect(kept.map((r) => r[0])).toEqual(["first task", "interjected", "first answer", "typed while it worked", "second answer", "still waits"]);
    expect(kept.map((r) => [!!r[1], !!r[2], r[3]])).toEqual([[false, false, false], [true, false, false], [false, false, false], [false, false, false], [false, false, false], [false, true, true]]);
    const room = q(".p-chat .send-now"); expect([room.tagName.toLowerCase(), room.getAttribute("aria-hidden"), room.getAttribute("data-act"), p.root.querySelectorAll(".p-chat .msg button").length]).toEqual(["span", "true", null, 0]);
    const works = { cli_adapter: "acp", state: "working", execution_state: "working", steer_supported: true, send_now_supported: true }; status(name, works); store.applyStatus({ instances: [{ name, status: "running", ...works }] }); await settle(10); expect(shown()).toEqual(kept); expect(q(".p-chat .msg button")).toBeNull();      // known, not answered yet
    waiting.find((w) => w.path.startsWith("/ui/history"))!.reply({ body: { messages: live.map((m) => ({ ...m, instance: name })) } }); await settle(20); expect(q(".kept-line")).toBeNull(); expect(shown()).toEqual(kept); expect(q(".p-chat .send-now").tagName.toLowerCase()).toBe("button");
    await p.unmount(); app.appStore.set({ ready: false, instances: [] }); const tmux = "place-t5574"; copies[tmux] = { ...copies[name], head: head(tmux) }; await p.mount(panel(tmux)); await settle(10); expect([shown().at(-1)![2] !== "", q(".p-chat .send-now")]).toEqual([true, null]);     // no "Send now" there, so no room for it
  });
  it("without a copy, or with one from before this: never the raw id, and no search icon that the real header doesn't have", async () => {
    for (const [name, copy] of [["raw-t99", null], ["old-t98", { saved: Date.parse(NOW), messages: [row(2, "answer")] }]] as const) {
      app.appStore.set({ ready: false, instances: [] }); if (copy) copies[name] = copy; await p.mount(panel(name)); await settle(10);
      expect(title(), name).not.toContain(name); expect(q(".panel-head .name-to-come"), name).not.toBeNull(); expect(q(".panel-head .sb-search"), name).toBeNull(); status(name); await settle(10); expect(title(), name).toBe("Report Writer"); await p.unmount();
    }
  });
  it("a head that names another agent is not used", async () => {
    copies["c-t3"] = { saved: Date.parse(NOW), head: head("someone-else"), messages: [row(2, "answer")] }; await p.mount(panel("c-t3")); await settle(10); expect([title().includes("Report Writer"), q(".p-chat textarea")]).toEqual([false, null]);
  });
  it("an answer keeps the room of its copy button, with nothing to press in it", async () => {
    copies["d-t4"] = { saved: Date.parse(NOW), head: head("d-t4"), messages: [row(1, "question"), row(2, "answer")] }; await p.mount(panel("d-t4")); await settle(10);
    expect([p.root.querySelectorAll(".p-chat .msg.agent .msg-tools").length, p.root.querySelectorAll(".p-chat .msg.user .msg-tools").length, p.root.querySelectorAll(".p-chat .msg-tools button").length]).toEqual([1, 0, 0]);
  });
  it("the copy's head says who the agent is, never what it was doing", async () => {
    const keep = await import("/ui/js/chat-copy-keep.js" as string), got = keep.headOf({ ...head("e"), status: "running", state: "working", execution_state: "working", interaction_summary: "secret question", card_v: 4, effort: null });
    expect(got).toEqual(head("e"));
  });
});

describe("the theme of the last chat", () => {
  it("is what a page starts with, checked like the host's; words an agent chose are not kept outside the encrypted copy", async () => {
    const kept = { v: 1, name: "ann", theme: { accent: "#d9a13b", colors: { dark: { bg: "#18140c", text: "javascript:1" } } }, paint: {} };
    const p = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_first_look: JSON.stringify(kept) } });
    try {
      vi.resetModules(); const { themeFor } = await import("/assets/app-themes.js" as string), look = await import("/assets/first-look.js" as string);
      expect(look.lastThemes()).toEqual({ ann: { accent: "#d9a13b", colors: { dark: { bg: "#18140c" } } } }); expect(themeFor("ann")).toEqual({ accent: "#d9a13b", colors: { light: {}, dark: { bg: "#18140c" } } }); expect(themeFor("bob")).toBeNull(); look.forgetLook(); expect(look.lastThemes()).toEqual({});
    } finally { p.restore(); }
  });
  it("keeps a theme's look and none of its words in the browser: no motto, no bio, no working label, nothing a theme may gain later (Fable, #5917)", async () => {
    const p = page({ url: "http://127.0.0.1:19280/ui" }), asset = "0123456789abcdef".repeat(2), was = (globalThis as any).getComputedStyle;
    const LOOK = { colors: { light: { bg: "#fffaf0" }, dark: { bg: "#18140c", agentBubble: "#221c12" } }, accent: "#d9a13b", font: "mono", bubble: { radius: 12, border: "thin" }, background: { image: asset, fit: "cover", opacity: 0.4 }, page: { on: true, sidebar: { dark: "#101010" } } };
    const WORDS = { v: 1, workingLabel: "SECRET label", avatar: asset, card: { portrait: asset, tagline: "SECRET motto", bio: "SECRET bio" }, identity: { color: "preset:SECRET", show: ["SECRET"] }, later: "SECRET field" };
    try {
      vi.resetModules(); const first = await import("/assets/first-look.js" as string), el = (): any => ({ parentElement: null, getBoundingClientRect: () => ({ left: 0, bottom: 10, width: 10, height: 10 }), querySelector: () => el() }), stored = () => String((globalThis as any).localStorage.getItem("agend_first_look"));
      (globalThis as any).getComputedStyle = () => ({ backgroundColor: "rgb(1, 2, 3)", color: "rgb(4, 5, 6)" });
      // Only where the page may keep a chat copy: not before that is known, and not after it has ended.
      first.keepLook("ann", el(), LOOK, "dark"); expect(stored()).toBe("null"); first.keepsLook(true); first.keepLook("ann", el(), LOOK, "dark"); expect(stored()).toContain("d9a13b"); first.keepsLook(false); expect(stored()).toBe("null");
      first.keepLook("ann", el(), LOOK, "dark"); expect(stored()).toBe("null"); first.keepsLook(true);
      first.keepLook("ann", el(), { ...WORDS, ...LOOK }, "dark"); expect(JSON.parse(stored()).theme).toEqual(LOOK); expect(stored()).not.toContain("SECRET"); expect(first.lastThemes()).toEqual({ ann: LOOK });
      // Words in the place of a look are no look.
      first.keepLook("ann", el(), { accent: "SECRET", font: "SECRET", colors: { dark: { bg: "SECRET" }, SECRET: {} }, bubble: { radius: "SECRET", border: "SECRET" }, background: { image: "SECRET", fit: "SECRET", opacity: "SECRET" }, page: { on: "SECRET", sidebar: "SECRET" } }, "dark");
      expect(JSON.parse(stored()).theme).toBeNull(); expect(stored()).not.toContain("SECRET");
      // And a record that has them all the same is not given back to the page.
      (globalThis as any).localStorage.setItem("agend_first_look", JSON.stringify({ v: 1, name: "ann", theme: { ...WORDS, accent: "#d9a13b" }, paint: {} })); expect(first.lastThemes()).toEqual({ ann: { accent: "#d9a13b" } });
    } finally { (globalThis as any).getComputedStyle = was; p.restore(); }
  });
});
