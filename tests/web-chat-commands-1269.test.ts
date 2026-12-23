/**
 * #1269 (3)+(4): the web chat's commands and quick actions — the page side.
 * - "/" opens the palette (filtered as typed; ↑/↓, Tab completes, Esc closes); Enter on a command line runs it through
 *   POST /ui/command, anything else starting with "/" is sent as a message, as before.
 * - The answer shows above the composer (text, refusal, or a list to choose from — the /model and /effort picks).
 * - /clear asks in the app's dialog; only a yes, while the chat that asked is still on screen, confirms it.
 * - One command at a time per instance. Quick actions: model/effort chips in the header, Compact / Clear… at 70%.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";
// @ts-expect-error — a page module: plain JS, no declarations (as the other ../src/ui imports)
import { CHAT_COMMANDS, needsArgument, paletteFor, parseCommandLine } from "../src/ui/chat-commands.js";
// M-3770: an update launch proves the machine's pre-flight first (#4480 §4); here the machine is one that may update
// itself, and no probe (npm, systemctl) runs.
vi.mock("../src/update-readiness.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-readiness.js")>();
  return { ...real, runUpdatePreflight: vi.fn(async () => real.summarize([{ id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true }], Date.now())) };
});

describe("the palette's rules (pure)", () => {
  it("opens on a leading '/' and only while the command's name is typed; filters by prefix", () => {
    expect(paletteFor("/")!.map((c: { name: string }) => c.name)).toEqual(CHAT_COMMANDS.map((c: { name: string }) => c.name));
    expect(paletteFor("/co")!.map((c: { name: string }) => c.name)).toEqual(["compact"]);
    expect(paletteFor("/zz")).toEqual([]);
    for (const d of ["", "hi", "/compact ", "/compact x", " /co", "/Co", "a/co"]) expect(paletteFor(d), JSON.stringify(d)).toBeNull();
  });
  it("a command line: known name + optional arguments; unknown names and non-commands are messages", () => {
    expect(parseCommandLine("/compact keep the notes")).toEqual({ command: "compact", args: "keep the notes" });
    expect(parseCommandLine("  /ctx  ")).toEqual({ command: "ctx", args: "" });
    expect(parseCommandLine("/steer line one\nline two")).toEqual({ command: "steer", args: "line one\nline two" });
    for (const d of ["/raw ls", "/foo", "hello /ctx", "/ctxx", "/compact-x", "/"]) expect(parseCommandLine(d), d).toBeNull();
    expect([needsArgument("btw"), needsArgument("steer"), needsArgument("save"), needsArgument("compact"), needsArgument("ctx")]).toEqual([true, true, true, false, false]);
  });
});

// ── the page ──
function fakeStream() {
  const subs = new Map<string, Array<(d: any) => void>>();
  return { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
}
function fetchMock() {
  const calls: Array<{ path: string; method: string; body?: any }> = [];
  const mock = {
    calls, respond: (_p: string, _b?: any): unknown => ({}),
    fn: async (path: string, o: { method?: string; body?: unknown } = {}) => {
      const body = typeof o.body === "string" ? JSON.parse(o.body) : o.body;          // an upload's body is the File
      calls.push({ path, method: o.method ?? "GET", body });
      const value = await mock.respond(path, body);
      return { ok: true, status: 200, json: async () => value };
    },
  };
  return mock;
}
const inst = (name: string, over: Record<string, unknown> = {}) => ({ name, status: "running", state: "idle", backend: "claude-code", ...over });

describe("the chat's commands (the real page modules)", () => {
  const pages: AppPage[] = [];
  afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } delete (globalThis as any).confirm; });

  async function chatPage(instOver: Record<string, unknown> = {}, withToasts = false) {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ storage: { agend_tour_done: "1" } });       // no first-visit tour (its Esc comes first)
    pages.push(p);
    const app = await import("/assets/app-store.js" as string);
    const panel = await import("/ui/js/panel-chat.js" as string);
    const fx = fetchMock();
    fx.respond = (path: string) => (path.startsWith("/ui/history") ? { messages: [] } : {});
    const stream = fakeStream();
    stream.on("status", app.applyStatus);
    const timers: Array<{ fn: () => void; ms: number }> = [];
    panel.boot({ stream, boot: null, deps: { fetch: fx.fn, toast() {}, setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; } } });
    stream.emit("status", { uptime: 1, instances: [inst("w", instOver)] });
    await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "w" }, navKey: "chat|w" }),
      withToasts ? harness.h((await import("/assets/ui-toast.js" as string)).Toasts) : null));
    await settle();
    const box = () => p.root.querySelector("#msgIn");
    const type = async (text: string) => { box().value = text; fire(box(), "input"); await settle(); };
    const key = async (k: string, init: Record<string, unknown> = {}) => { const e = fire(box(), "keydown", { key: k, ...init }); await settle(); return e; };
    const commands = () => fx.calls.filter((c) => c.path === "/ui/command");
    const sends = () => fx.calls.filter((c) => c.path === "/ui/send");
    /** Run the timers set for `ms` so far (each once). */
    const elapse = async (ms: number) => { for (const t of timers.splice(0).filter((x) => { const due = x.ms === ms; if (!due) timers.push(x); return due; })) t.fn(); await settle(); };
    return { p, fx, box, type, key, commands, sends, panel, stream, timers, elapse, card: () => p.root.querySelector(".cmd-card"), options: () => p.root.querySelectorAll(".cmd-palette li[role=option]"),
      menu: () => p.root.querySelector(".model-menu") };   // M-3166 PR 3: /model's list is a menu
  }

  it("M-2731: title Refresh and separate More are typed actions; failed refresh retains selected model chips", async () => {
    const c = await chatPage({ model: "sonnet" });
    c.fx.respond = (_path: string, body: any) => body?.action ? { error: "offline" } : { choices: { current: "sonnet", options: [{ id: "sonnet", label: "Sonnet" }], actions: ["refresh", "more"] } };
    await c.type("/model"); await c.key("Enter");
    expect(c.menu().querySelector('.model-menu-row.on')!.getAttribute("aria-checked")).toBe("true");
    const refresh = c.menu().querySelector('.model-menu-head [data-model-action="refresh"]'); expect(refresh).not.toBeNull();
    expect(c.menu().querySelector('.model-menu-row[data-model-action]')).toBeNull();
    expect(c.menu().querySelector('[data-model-action="more"]')).not.toBeNull();   // More: its own action, apart from the rows
    fire(refresh, "click"); await settle(8);
    expect(c.commands().at(-1)!.body).toEqual({ instance: "w", command: "model", action: "refresh" });
    expect(c.menu().textContent).toContain("offline"); expect(c.menu().querySelector('.model-menu-row.on')).not.toBeNull();
  });

  it("M-3425 offers system commands and renders report values as safe text", async () => {
    const c = await chatPage();
    await c.type("/sysinfo");
    expect(c.options().map((o: any) => o.id)).toContain("cmd-sysinfo");
    c.fx.respond = () => ({ report: { title: "System information", columns: ["Metric", "Value"], rows: [["Example", "<img src=x onerror=alert(1)>"]], notes: ["No live processes"] } });
    await c.key("Enter");
    expect(c.commands().at(-1)?.body).toEqual({ instance: "w", command: "sysinfo" });
    expect(c.card().querySelector(".cmd-report")?.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(c.card().querySelector("img")).toBeNull();
    expect(c.sends()).toEqual([]);
  });

  it.each(["close", "escape"])("M-3425 scale: filters 80 entries and restores trigger focus after %s without rerunning", async dismiss => {
    const c = await chatPage();
    c.fx.respond = () => ({ report: { title: "Fleet status", columns: ["Instance", "Backend", "Model", "Ctx", "Effort", "State"],
      rows: Array.from({ length: 80 }, (_, i) => ["example-worker-" + i, "codex", "example-model", "-", "medium", i % 2 ? "paused" : "idle"]),
      notes: ["Paused instances: 40"],
    } });
    await c.type("/status"); await c.key("Enter");
    expect(c.card().querySelector(".cmd-report-count")?.textContent).toContain("80");
    const search = c.card().querySelector('.cmd-report input[type="search"]');
    expect(search).not.toBeNull();
    search.value = "worker-79"; fire(search, "input"); await settle();
    expect(c.card().querySelectorAll("tbody tr")).toHaveLength(1);
    expect(c.card().querySelector("tbody").textContent).toContain("example-worker-79");
    const trigger = c.card().querySelector("[data-report-expand]");
    trigger.focus();
    fire(trigger, "click"); await settle();
    expect(c.card().querySelector("dialog")).not.toBeNull();
    expect(c.card().querySelectorAll("tbody tr")).toHaveLength(1);
    if (dismiss === "close") fire(c.card().querySelector(".dlg-x"), "click");
    else fire(c.card().querySelector("dialog"), "cancel");
    await settle();
    expect(c.card().querySelector("dialog")).toBeNull();
    expect(c.p.root.ownerDocument.activeElement).toBe(c.card().querySelector("[data-report-expand]"));
    const again = c.card().querySelector('.cmd-report input[type="search"]');
    expect(again.value).toBe("worker-79");
    again.value = "no such entry"; fire(again, "input"); await settle();
    expect(c.card().querySelectorAll("tbody tr")).toHaveLength(0);
    expect(c.card().textContent).toContain("No matching entries");
    again.value = ""; fire(again, "input"); await settle();
    expect(c.card().querySelectorAll("tbody tr")).toHaveLength(80);
    expect(c.commands()).toHaveLength(1);
    expect(c.sends()).toEqual([]);
  });

  it("M-2738 (D3): /update + Enter opens AgEnD's Update dialog — never a message or an agent command", async () => {
    const asked: string[] = [];
    const realFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = async (url: string, init: any = {}) => {
      asked.push(`${init.method ?? "GET"} ${url}`);
      const body = url === "/ui/update" ? { admin: true, current: "2.3.5-beta.2", offer: { version: "2.3.5-beta.3", channel: "beta", installable: true }, progress: null, now: Date.now() }
        : url === "/ui/update/start" ? { started: true } : {};
      return { ok: true, status: url === "/ui/update/start" ? 202 : 200, json: async () => body };
    };
    try {
      const c = await chatPage();
      let question = "";
      (globalThis as any).confirm = (q: string) => { question = q; return true; };
      await c.type("/update"); await c.key("Enter");
      await vi.waitFor(() => expect(asked).toContain("POST /ui/update/start"));
      expect([c.sends(), c.commands(), c.box().value]).toEqual([[], [], ""]);
      expect(question).toContain("v2.3.5-beta.3");
    } finally { (globalThis as any).fetch = realFetch; }
  });

  it("'/' opens the palette; typing filters; ↑/↓ moves; Tab completes; Esc closes it (and is not a Stop)", async () => {
    const c = await chatPage();
    await c.type("/");
    // M-2738 (D3): /update is offered last — AgEnD's own Update dialog, never sent to the agent.
    expect(c.options().map((o: any) => o.querySelector(".cmd-name").textContent.split(" ")[0])).toEqual([...CHAT_COMMANDS.map((x: { name: string }) => `/${x.name}`), "/update"]);
    expect(c.box().getAttribute("aria-expanded")).toBe("true");
    await c.type("/c");
    expect(c.options().map((o: any) => o.id)).toEqual(["cmd-ctx", "cmd-compact", "cmd-clear", "cmd-cancel"]);
    expect(c.box().getAttribute("aria-activedescendant")).toBe("cmd-ctx");
    await c.key("ArrowDown");
    expect(c.box().getAttribute("aria-activedescendant")).toBe("cmd-compact");
    await c.key("ArrowUp"); await c.key("ArrowUp");
    expect(c.box().getAttribute("aria-activedescendant")).toBe("cmd-cancel");          // wraps
    await c.key("Tab");
    expect(c.box().value).toBe("/cancel");
    await c.type("/zz");
    expect(c.p.root.querySelector(".cmd-none").textContent).toContain("sends it as a message");
    await c.type("/co");
    expect(!!c.p.root.querySelector(".cmd-palette")).toBe(true);
    const esc = await c.key("Escape");
    expect(esc.defaultPrevented, "Esc is the palette's, not the reply's Stop").toBe(true);
    expect(!!c.p.root.querySelector(".cmd-palette"), "closed by Esc").toBe(false);
    await c.type("/c");
    expect(!!c.p.root.querySelector(".cmd-palette"), "opens again as the draft changes").toBe(true);
  });

  it("Enter runs a command line through /ui/command and clears the draft; the answer shows above the composer", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string, body: any) => (path === "/ui/command" ? { text: `ran ${body.command} ${body.args ?? ""}` } : {});
    await c.type("/compact keep the API notes");
    await c.key("Enter");
    expect(c.commands().map((x) => x.body)).toEqual([{ instance: "w", command: "compact", args: "keep the API notes" }]);
    expect(c.box().value).toBe("");
    expect(c.card().querySelector(".cmd-text").textContent).toBe("ran compact keep the API notes");
    expect(c.sends()).toEqual([]);
    fire(c.card().querySelector(".icon-btn"), "click"); await settle();
    expect(!!c.card()).toBe(false);
    await c.type("/ctx"); await c.key("Enter");                                        // the palette's own pick, exactly typed
    expect(c.commands().at(-1)!.body).toEqual({ instance: "w", command: "ctx" });
  });

  it.each([
    ["an agent that runs once per message", {}, /runs once per message, so there is no open CLI/],
    ["a persistent agent that takes no commands", { native_adapter: "pane", capabilities: { commands: false } }, /does not support this CLI command yet/],
  ])("S-482: %s on Windows says why a command does not work; the draft stays and nothing is sent", async (_which, over, why) => {
    const c = await chatPage({ runtime: "windows", context_pct: null, ...over }, true);
    const said = () => [...c.p.root.querySelectorAll(".toasts .toast")].map((one: any) => one.textContent as string);
    for (const [at, line] of ["/ctx", "/compact keep the notes", "/clear"].entries()) {
      await c.type(line); await c.key("Enter");
      expect(c.box().value).toBe(line);
      expect(said()).toHaveLength(at + 1);
      expect(said()[at]).toMatch(why);
    }
    expect(c.commands()).toEqual([]); expect(c.sends()).toEqual([]);
  });

  it("not a command: '/foo', '/raw …' and a command beside a file go as messages; '/btw' alone completes, it does not run", async () => {
    const c = await chatPage();
    await c.type("/foo bar"); await c.key("Enter");
    await c.type("/raw ls"); await c.key("Enter");
    expect(c.sends().map((x) => x.body.message)).toEqual(["/foo bar", "/raw ls"]);
    expect(c.commands()).toEqual([]);
    // A file waiting beside it: the message (and its file) is what goes, not a command.
    c.fx.respond = (path: string) => (path.startsWith("/ui/upload") ? { id: "e".repeat(32) } : {});
    c.panel.store.addFiles("w", [new File(["x"], "a.txt", { type: "text/plain" })]);
    await settle();
    expect(c.panel.store.state.pendingFiles.w.map((f: File) => f.name)).toEqual(["a.txt"]);
    await c.type("/ctx"); await c.key("Enter"); await settle(8);
    expect(!!c.p.root.querySelector(".cmd-palette"), "no palette beside a file").toBe(false);
    expect(c.commands()).toEqual([]);
    expect(c.sends().at(-1)!.body).toMatchObject({ message: "/ctx", attachments: ["e".repeat(32)] });
    await c.type("/btw"); await c.key("Enter");
    expect(c.box().value).toBe("/btw ");
    expect(c.commands()).toEqual([]);
    await c.type("/steer   "); await c.key("Enter");                              // past the palette: still nothing to steer with
    expect(c.box().value).toBe("/steer ");
    expect(c.commands()).toEqual([]);
  });

  for (const yes of [true, false]) {
    it(`/clear: asked in the app's dialog; ${yes ? "a yes confirms with the server's token" : "a no sends nothing more"}`, async () => {
      const c = await chatPage();
      c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {} : body.confirm ? { text: "Clear sent" } : { confirm: { token: "f".repeat(32), message: "Clear w's conversation?" } });
      const asked: string[] = [];
      (globalThis as any).confirm = (m: string) => { asked.push(m); return yes; };
      await c.type("/clear"); await c.key("Enter"); await settle(8);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain("Clear w's conversation?");
      expect(c.commands().map((x) => x.body.confirm ?? null)).toEqual(yes ? [null, "f".repeat(32)] : [null]);
      if (yes) expect(c.card().querySelector(".cmd-text").textContent).toBe("Clear sent");
      else expect(!!c.card()).toBe(false);
    });
  }

  it.each(["command", "header"])("/backend (#1806, #5552) via %s opens the same choices and confirmation", async entry => {
    const c = await chatPage();
    const ui = await import("/assets/ui-confirm.js" as string);
    (globalThis as any).confirm = undefined;                                   // drive the app's own dialog
    c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {}
      : body.confirm ? { text: "w now runs codex" }
      : !body.args ? { choices: { prompt: "Now: claude-code\nSelect a backend:", current: "claude-code", options: [{ id: "claude-code", label: "✓ claude-code" }, { id: "codex", label: "codex" }] } }
      : body.args === "codex" ? { choices: { prompt: "Model for codex:", current: null, options: [{ id: "codex default", label: "default" }, { id: "codex gpt-5.5", label: "GPT-5.5" }] } }
      : { confirm: { token: "f".repeat(32), message: "Switch w to codex?" } });
    const pick = async (label: string) => {
      fire([...c.card().querySelectorAll(".cmd-choices button")].find((b: any) => b.textContent === label), "click");
      await settle(8);
    };
    if (entry === "command") { await c.type("/backend"); await c.key("Enter"); }
    else {
      const button = c.p.root.querySelector(".chat-cli button");
      expect(button?.getAttribute("aria-label")).toContain("Claude Code");
      fire(button, "click"); await settle(8);
    }
    expect(c.card().querySelector("pre.cmd-text").textContent).toBe("Now: claude-code\nSelect a backend:");
    await pick("codex");
    expect(c.card().querySelector("pre.cmd-text").textContent).toBe("Model for codex:");
    await pick("GPT-5.5");
    const asked = ui.confirmStore.get().queue;
    expect(asked.map((q: any) => [q.title, q.message, q.confirmLabel])).toEqual([["/backend", "Switch w to codex?", "Switch and restart"]]);
    ui.answerConfirm(asked[0].id, true); await settle(8);
    expect(c.commands().map((x) => [x.body.args ?? null, x.body.confirm ?? null]))
      .toEqual([[null, null], ["codex", null], ["codex gpt-5.5", null], ["codex gpt-5.5", "f".repeat(32)]]);
    expect(c.card().querySelector(".cmd-text").textContent).toBe("w now runs codex");
  });

  it("/clear: a yes given after the chat went does nothing", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {} : body.confirm ? { text: "Clear sent" } : { confirm: { token: "f".repeat(32), message: "Clear?" } });
    let gone: Promise<void> | null = null;
    (globalThis as any).confirm = () => { gone = c.p.unmount(); return true; };
    await c.type("/clear"); await c.key("Enter"); await settle(8);
    await gone;
    expect(c.commands().map((x) => x.body.confirm ?? null)).toEqual([null]);
  });

  it("/model with nothing after it: the list to choose from; a choice runs /model <id>; a refusal shows as one", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {} : body.args ? { text: `Model set to ${body.args}` }
      : { choices: { current: "a", options: [{ id: "a", label: "✓ Alpha" }, { id: "b", label: "Beta" }] } });
    await c.type("/model"); await c.key("Enter");
    expect(c.card(), "the list is a menu, not the card").toBeNull();
    const opts = c.menu().querySelectorAll(".model-menu-row");
    expect(opts.map((b: any) => [b.querySelector("b").textContent, b.getAttribute("aria-checked")])).toEqual([["Alpha", "true"], ["Beta", "false"]]);
    fire(opts[1], "click"); await settle();
    expect(c.commands().at(-1)!.body).toEqual({ instance: "w", command: "model", args: "b" });
    expect(c.card().querySelector(".cmd-text").textContent).toBe("Model set to b");
    c.fx.respond = () => ({ error: "/save is not available over the public link." });
    await c.type("/save notes.md"); await c.key("Enter");
    expect(c.card().getAttribute("role")).toBe("alert");
    expect(c.card().className).toContain("bad");
  });

  // A discovery that outlasts the menu's wait ends behind the open menu; the `models` event is the menu's cue to read again.
  describe("the open /model menu and a late `models` event", () => {
    const rows = (c: any) => c.menu().querySelectorAll(".model-menu-row").map((b: any) => b.querySelector("b").textContent);
    async function open(c: any, first: unknown) {
      let list: any = first; const reads: any[] = [];
      c.fx.respond = (path: string, body: any) => { if (path === "/ui/command") reads.push(body); return path !== "/ui/command" ? {} : body.args ? { text: `Model set to ${body.args}` } : { choices: list }; };
      await c.type("/model"); await c.key("Enter");
      return { reads, later(next: unknown) { list = next; } };
    }
    it("an empty menu fills when discovery ends — without closing it or pressing Refresh", async () => {
      const c = await chatPage();
      const m = await open(c, { current: "a", options: [], actions: ["refresh"] });
      expect(rows(c)).toEqual([]);
      m.later({ current: "a", options: [{ id: "a", label: "✓ Alpha" }, { id: "b", label: "Beta" }], actions: ["refresh"] });
      c.stream.emit("models", { backend: "claude-code" }); await settle(8);
      expect(rows(c)).toEqual(["Alpha", "Beta"]);
      expect(c.p.root.querySelector(".model-menu")).not.toBeNull();
      expect(m.reads.every((b: any) => !b.action && !b.args)).toBe(true);           // the plain read: no Refresh, nothing applied
    });
    it("a stale list is replaced; another backend's event reads nothing", async () => {
      const c = await chatPage();
      const m = await open(c, { current: "a", options: [{ id: "a", label: "✓ Alpha" }], actions: ["refresh"] });
      c.stream.emit("status", { uptime: 1, instances: [inst("w")] });
      m.later({ current: "a", options: [{ id: "a", label: "✓ Alpha" }, { id: "c", label: "Gamma" }], actions: ["refresh"] });
      c.stream.emit("models", { backend: "codex" }); await settle(8);
      expect(rows(c)).toEqual(["Alpha"]); expect(m.reads).toHaveLength(1);
      c.stream.emit("models", { backend: "claude-code" }); await settle(8);
      expect(rows(c)).toEqual(["Alpha", "Gamma"]);
    });
    it("a read that comes back after the person picked a model, or closed the menu, changes nothing", async () => {
      const c = await chatPage();
      let release: (v: unknown) => void = () => {}; let held = false;
      c.fx.respond = (path: string, body: any) => path !== "/ui/command" ? {} : body.args ? { text: `Model set to ${body.args}` }
        : held ? new Promise((r) => { release = r; }) : { choices: { current: "a", options: [{ id: "a", label: "✓ Alpha" }, { id: "b", label: "Beta" }], actions: ["refresh"] } };
      await c.type("/model"); await c.key("Enter");
      held = true; c.stream.emit("models", { backend: "claude-code" }); await settle(8);
      held = false; fire(c.menu().querySelectorAll(".model-menu-row")[1], "click"); await settle(8);
      release({ choices: { current: "a", options: [{ id: "x", label: "Stale" }], actions: ["refresh"] } }); await settle(8);
      expect(c.p.root.querySelector(".model-menu"), "the pick's card is not replaced by the late list").toBeNull();
      expect(c.card().querySelector(".cmd-text").textContent).toBe("Model set to b");
      // …and a menu dismissed while its read is out stays dismissed
      await c.type("/model"); await c.key("Enter");
      held = true; c.stream.emit("models", { backend: "claude-code" }); await settle(8);
      fire(c.p.root.querySelector(".model-menu-scrim"), "click"); await settle(8);
      release({ choices: { current: "a", options: [{ id: "x", label: "Stale" }] } }); await settle(8);
      expect(c.p.root.querySelector(".model-menu")).toBeNull();
    });
    it("the 'more' view and /backend's steps are not read again", async () => {
      const c = await chatPage();
      const m = await open(c, { current: "a", options: [{ id: "a", label: "✓ Alpha" }], actions: ["refreshAll"] });
      c.stream.emit("models", { backend: "claude-code" }); await settle(8);
      expect(m.reads).toHaveLength(1);
    });
  });

  // #4003 review: the menu is /model's list. A model being switched to — a pick from the menu, or a typed "/model <id>" — is
  // the card while it runs, never an empty "Loading models…" menu placed by the last control clicked.
  it("a pick in flight, or a typed /model <id>: the card while it runs, not the menu", async () => {
    const c = await chatPage();
    let release: (v: unknown) => void = () => {};
    c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {} : body.args ? new Promise((r) => { release = r; })
      : { choices: { current: "a", options: [{ id: "a", label: "✓ Alpha" }, { id: "b", label: "Beta" }] } });
    await c.type("/model"); await c.key("Enter");
    fire(c.menu().querySelectorAll(".model-menu-row")[1], "click"); await settle();
    expect([!!c.p.root.querySelector(".model-menu"), !!c.card()], "picked: switching shows as the card").toEqual([false, true]);
    release({ text: "Model set to b" }); await settle();
    expect(c.card().querySelector(".cmd-text").textContent).toBe("Model set to b");
    await c.type("/model a"); await c.key("Enter");
    expect([!!c.p.root.querySelector(".model-menu"), !!c.card()], "typed with an id: the card").toEqual([false, true]);
    release({ text: "Model set to a" }); await settle();
  });

  // M-3166 PR 3 (the user's OK of round 2): the model in use's effort is one segmented row in the menu (it replaced the
  // phone's per-model "›" list): /effort <level> alone. Another model's effort is chosen after switching to it.
  describe("the menu's effort (AGEND-176, M-3166)", () => {
    const options = [
      { id: "a", label: "✓ Alpha", effort: { levels: ["low", "medium", "high", "xhigh"], current: "medium" } },
      { id: "b", label: "Beta", effort: { levels: ["low", "high"], current: null } },
      { id: "c", label: "Gamma" },
    ];
    const open = async (current = "a") => {
      const c = await chatPage();
      c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {} : body.args ? { text: `ok ${body.command} ${body.args}` } : { choices: { current, options } });
      await c.type("/model"); await c.key("Enter");
      return c;
    };
    const levels = (c: any) => c.menu().querySelectorAll(".model-menu-seg button");

    it("one row per model; the model in use's efforts, the set one pressed; a model button applies it", async () => {
      const c = await open();
      expect(c.menu().querySelectorAll(".model-menu-row").map((r: any) => r.querySelector("b").textContent)).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(levels(c).map((b: any) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Low", "false"], ["Medium", "true"], ["High", "false"], ["XHigh", "false"]]);
      fire(c.menu().querySelectorAll(".model-menu-row")[1], "click"); await settle();
      expect(c.commands().at(-1)!.body).toEqual({ instance: "w", command: "model", args: "b" });
    });

    it("an effort is /effort <level> alone, for the model in use", async () => {
      const c = await open();
      fire(levels(c)[3], "click"); await settle();
      expect(c.commands().map((x) => x.body)).toEqual([{ instance: "w", command: "model" }, { instance: "w", command: "effort", args: "xhigh" }]);
      expect(c.card().querySelector(".cmd-text").textContent).toBe("ok effort xhigh");
    });

    it("a model in use without efforts: no effort row", async () => {
      const c = await open("c");
      expect(c.menu().querySelector(".model-menu-seg")).toBeNull();
    });
  });

  it("#1476 review: a command line typed while one is still out stays in the composer (nothing sent, nothing lost)", async () => {
    const c = await chatPage();
    let release!: () => void;
    c.fx.respond = (path: string) => (path === "/ui/command" ? new Promise((r) => { release = () => r({ text: "ok" }); }) : {});
    await c.type("/ctx"); await c.key("Enter");
    expect(c.box().value, "an admitted command consumes its line").toBe("");
    await c.type("/steer please preserve this complete directive"); await c.key("Enter");
    expect(c.commands()).toHaveLength(1);
    expect(c.box().value).toBe("/steer please preserve this complete directive");
    release(); await settle();
    await c.key("Enter");                                                      // now free: it runs, and is consumed
    expect(c.commands().map((x) => x.body.command)).toEqual(["ctx", "steer"]);
    expect(c.box().value).toBe("");
  });

  it("one command at a time: a second Enter while one is out sends nothing", async () => {
    const c = await chatPage();
    let release!: () => void;
    c.fx.respond = (path: string) => (path === "/ui/command" ? new Promise((r) => { release = () => r({ text: "ok" }); }) : {});
    await c.type("/ctx"); await c.key("Enter");
    await c.type("/ctx"); await c.key("Enter");
    expect(c.commands()).toHaveLength(1);
    expect(c.card().querySelector(".wait").textContent).toBe("Running /ctx…");
    release(); await settle();
    expect(c.card().querySelector(".cmd-text").textContent).toBe("ok");
  });

  // M-3192: a desk's menu takes the keyboard, and gives focus back where it came from; the control that opened it is that
  // opening's only (#4003 review: a later typed /model is placed by the box, not by a control clicked earlier).
  describe("the desk menu's keyboard and its anchor (M-3192)", () => {
    const LIST = { choices: { current: "b", options: [{ id: "a", label: "Alpha" }, { id: "b", label: "✓ Beta" }, { id: "c", label: "Gamma" }], actions: ["more"] } };
    const focused = (c: any) => { const a = c.p.window.document.activeElement as any; return a?.classList?.contains("model-menu-row") ? a.querySelector("b").textContent : a?.className || a?.id || null; };
    const press = async (c: any, k: string) => { fire(c.p.window.document.activeElement, "keydown", { key: k, bubbles: true }); await settle(); };
    it("opened from the header's chip: focus on the model in use; ↓ ↑ Home End move (wrapping); Escape closes and focus goes back to the chip", async () => {
      const c = await chatPage({ model: "claude-opus-5-5" });
      c.fx.respond = (path: string, body: any) => (path === "/ui/command" && !body.args ? LIST : {});
      const chip = c.p.root.querySelectorAll(".hd-chip")[1];
      fire(chip, "click"); await settle(); await settle();
      expect(c.menu(), "the menu").toBeTruthy();
      expect(focused(c), "the model in use").toBe("Beta");
      await press(c, "ArrowDown"); expect(focused(c)).toBe("Gamma");
      await press(c, "ArrowDown"); expect(focused(c), "then More").toBe("model-menu-more");
      await press(c, "ArrowDown"); expect(focused(c), "wraps to the top").toBe("Alpha");
      await press(c, "ArrowUp"); expect(focused(c), "and back").toBe("model-menu-more");
      await press(c, "Home"); expect(focused(c)).toBe("Alpha");
      await press(c, "End"); expect(focused(c)).toBe("model-menu-more");
      fire(c.p.window.document.activeElement, "keydown", { key: "Escape", bubbles: true }); await settle();
      expect(c.menu(), "Escape closed it").toBeNull();
      expect(c.p.window.document.activeElement, "focus is back on the chip").toBe(chip);
    });
    // M-3202 (Fable on #4024): focus goes back to the opener only from inside the menu. One the person already moved (a click
    // in the box, another field) is theirs: closing the menu leaves it there.
    it("closed after the person moved focus elsewhere (the box): focus stays there, not pulled back to the chip", async () => {
      const c = await chatPage({ model: "claude-opus-5-5" });
      c.fx.respond = (path: string, body: any) => (path === "/ui/command" && !body.args ? LIST : {});
      const chip = c.p.root.querySelectorAll(".hd-chip")[1];
      fire(chip, "click"); await settle(); await settle();
      expect(focused(c), "the menu took focus").toBe("Beta");
      const box = c.p.root.querySelector("#msgIn") as any;
      box.focus(); fire(box, "focusin"); await settle();
      expect(c.p.window.document.activeElement).toBe(box);
      fire(c.p.root.querySelector(".model-menu-scrim"), "click"); await settle();
      expect(c.menu(), "closed").toBeNull();
      expect(c.p.window.document.activeElement, "focus left where the person put it").toBe(box);
    });
    it("a later typed /model is placed by the box, not by the chip clicked before (the anchor goes with the menu)", async () => {
      const c = await chatPage({ model: "claude-opus-5-5" });
      c.fx.respond = (path: string, body: any) => (path === "/ui/command" && !body.args ? LIST : {});
      fire(c.p.root.querySelectorAll(".hd-chip")[1], "click"); await settle(); await settle();
      const byChip = (c.p.root.querySelector(".model-menu-pop") as any).style.left;
      fire(c.p.root.querySelector(".model-menu-scrim"), "click"); await settle();
      expect(c.menu()).toBeNull();
      await c.type("/model"); await c.key("Enter"); await settle();
      const byBox = (c.p.root.querySelector(".model-menu-pop") as any).style.left;
      // In this DOM every rect is 0: by a control the menu keeps 8 px from the edge; by the box it takes the box's left (0).
      expect([byChip, byBox]).toEqual(["8px", "0px"]);
    });
    it("M-3304: by the header's model button the menu opens under it, at its left, its height capped to the room below (a long list scrolls in it)", async () => {
      const c = await chatPage({ model: "claude-opus-5-5" });
      c.fx.respond = (path: string, body: any) => (path === "/ui/command" && !body.args ? LIST : {});
      const chip = c.p.root.querySelectorAll(".hd-chip")[1] as any, g = globalThis as any, was = [g.innerWidth, g.innerHeight];
      chip.getBoundingClientRect = () => ({ left: 762, right: 950, top: 12, bottom: 38, width: 188, height: 26, x: 762, y: 12 });
      g.innerWidth = 1920; g.innerHeight = 1080;
      try {
        fire(chip, "click"); await settle(); await settle();
        const pop = c.p.root.querySelector(".model-menu-pop") as any;
        expect([pop.style.left, pop.style.top, pop.style["max-height"] ?? pop.style.maxHeight]).toEqual(["762px", "44px", "1028px"]);
      } finally { g.innerWidth = was[0]; g.innerHeight = was[1]; }
    });
  });

  it("shows the inherited CLI and model alongside a sub-topic’s parent link", async () => {
    const child = inst("w", { backend: "codex", model: "gpt-6.3", parent: "atlas", sub_topic: { title: "Layout", state: "open" } });
    const c = await chatPage(child);
    c.stream.emit("status", { uptime: 2, instances: [inst("atlas", { backend: "codex", model: "gpt-6.3" }), child] });
    await settle();
    const head = c.p.root.querySelector(".panel-head");
    expect(head.querySelector(".chat-cli .cli-product-mark").getAttribute("data-cli")).toBe("codex");
    expect(head.querySelector(".chat-cli").textContent.replace(/\s/g, "")).toBe("Codex·gpt-6.3");
    expect(head.querySelector(".sub-topic-of a").getAttribute("href")).toBe("/ui/chat/atlas");
  });

  it("keeps the full model ID isolated and accessible when the header clips its prefix", async () => {
    const model = "provider/extended-context-model-gpt-6.3";
    const c = await chatPage({ model });
    const button = c.p.root.querySelectorAll(".hd-chip")[1];
    expect(button.querySelector("bdi").textContent).toBe(model);
    expect(button.getAttribute("aria-label")).toContain(model);
  });

  it("the header shows the model and effort it runs; each opens its list (/model, /effort)", async () => {
    const c = await chatPage({ context_pct: 69.4, model: "claude-opus-5-5", effort: "high" });
    expect(!!c.p.root.querySelector(".quick-actions"), "69% is under the line").toBe(false);
    const chips = c.p.root.querySelectorAll(".hd-chip");
    expect(chips.map((b: any) => b.textContent)).toEqual(["Claude Code", "claude-opus-5-5", "high ▾"]);
    fire(chips[0], "click"); await settle();
    fire(chips[1], "click"); await settle();
    fire(chips[2], "click"); await settle();
    expect(c.commands().map((x) => x.body)).toEqual([{ instance: "w", command: "backend" }, { instance: "w", command: "model" }, { instance: "w", command: "effort" }]);
  });

  it("the effort chip is always there for a backend that takes an effort, 'auto' while none is set (AGEND-176)", async () => {
    const c = await chatPage({ model: "claude-opus-5-5", effort: null, effort_supported: true });
    const chips = c.p.root.querySelectorAll(".hd-chip");
    expect(chips.map((b: any) => b.textContent)).toEqual(["Claude Code", "claude-opus-5-5", "auto ▾"]);
    expect(chips[2].getAttribute("aria-label")).toContain("auto");
    fire(chips[2], "click"); await settle();
    expect(c.commands().map((x) => x.body)).toEqual([{ instance: "w", command: "effort" }]);
  });

  for (const [why, over, expected] of [
    ["the backend has no effort setting", { effort: null, effort_supported: false }, []],
    ["an older daemon does not say", { effort: null }, []],
    ["an older daemon, an effort set: as before", { effort: "high" }, ["high ▾"]],
    ["a set effort beyond the old three", { effort: "xhigh", effort_supported: true }, ["xhigh ▾"]],
    ["M-4466: none set, the CLI reports its level", { effort: null, effort_supported: true, effort_observed: "high" }, ["high (default) ▾"]],
    ["M-4466: a set effort wins over the CLI's report", { effort: "low", effort_supported: true, effort_observed: "high" }, ["low ▾"]],
  ] as Array<[string, Record<string, unknown>, string[]]>) {
    it(`effort chip: ${why}`, async () => {
      const c = await chatPage({ model: "m", ...over });
      expect(c.p.root.querySelectorAll(".hd-chip").map((b: any) => b.textContent)).toEqual(["Claude Code", "m", ...expected]);
    });
  }

  it("the store's single flight covers the buttons too: a quick action while a command is out sends nothing", async () => {
    const c = await chatPage({ context_pct: 82 });
    let release!: () => void;
    c.fx.respond = (path: string) => (path === "/ui/command" ? new Promise((r) => { release = () => r({ text: "ok" }); }) : {});
    await c.type("/ctx"); await c.key("Enter");
    c.panel.store.runCommand("w", "compact", "");                         // a chip's click, straight to the store
    await settle();
    expect(c.commands().map((x) => x.body.command)).toEqual(["ctx"]);
    release(); await settle();
  });

  it("quick actions: Compact and Clear… once context is 70% used", async () => {
    const c = await chatPage({ context_pct: 82 });
    const qa = c.p.root.querySelector(".quick-actions");
    expect(qa.querySelector(".qa-ctx").textContent).toBe("Context 82% used");
    fire(qa.querySelectorAll(".btn")[0], "click"); await settle();
    expect(c.commands().map((x) => x.body)).toEqual([{ instance: "w", command: "compact" }]);
  });

  // ── Board 003648ac: a sent /compact is followed to its end; an answer that only says "sent" leaves by itself ──
  const phase = (c: { card: () => any }) => c.card()?.querySelector(".cmd-phase")?.textContent ?? null;
  const frame = (compact?: unknown) => ({ uptime: 2, instances: [inst("w", compact ? { compact } : {}), inst("v", { compact: { id: "a".repeat(16), state: "done" } })] });

  it("/compact followed: Compacting…, then compacted when the status frame says so (its own watch only), then it leaves", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "🗜️ Compact command sent (`/compact`).", follow: { kind: "compact", id: "a".repeat(16) } } : {});
    await c.type("/compact"); await c.key("Enter"); await settle();
    expect(c.card().querySelector("pre.cmd-text").textContent).toBe("🗜️ Compact command sent (`/compact`).");
    expect(phase(c)).toBe("Compacting…");
    c.stream.emit("status", frame({ id: "b".repeat(16), state: "done" })); await settle();
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "running" })); await settle();
    await c.elapse(8000); await c.elapse(12000);
    expect(phase(c)).toBe("Compacting…");
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "done" })); await settle();
    expect(phase(c)).toBe("✅ Conversation compacted");
    await c.elapse(6000);
    expect(c.card()).toBeNull();
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "done" })); await settle();
    expect(c.card()).toBeNull();
  });

  it("/compact that never ends: the fleet's timeout is said, and the card stays until dismissed", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "sent", follow: { kind: "compact", id: "a".repeat(16) } } : {});
    await c.type("/compact"); await c.key("Enter"); await settle();
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "timeout" })); await settle();
    expect(phase(c)).toBe("No sign that compaction finished within 10 minutes — check the agent's own chat.");
    for (const ms of [6000, 8000, 12000, 11 * 60_000]) await c.elapse(ms);
    expect(phase(c)).toContain("No sign");
    fire(c.card().querySelector(".icon-btn"), "click"); await settle();
    expect(c.card()).toBeNull();
  });

  it("/compact the fleet can no longer follow (lost): said, and the card stays", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "sent", follow: { kind: "compact", id: "a".repeat(16) } } : {});
    await c.type("/compact"); await c.key("Enter"); await settle();
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "lost" })); await settle();
    expect(phase(c)).toBe("Can't follow this compaction: the command did not reach the agent, or the agent stopped or changed backend.");
    for (const ms of [6000, 8000, 12000, 11 * 60_000]) await c.elapse(ms);
    expect(phase(c)).toContain("Can't follow");
  });

  it("board 907c7899: kiro said it did not compact (too short, or stopped): said, and the card stays", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "sent", follow: { kind: "compact", id: "a".repeat(16) } } : {});
    await c.type("/compact"); await c.key("Enter"); await settle();
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "not_compacted" })); await settle();
    expect(phase(c)).toBe("kiro did not compact the conversation: it was too short, or the compaction was stopped.");
    for (const ms of [6000, 8000, 12000, 11 * 60_000]) await c.elapse(ms);
    expect(phase(c)).toContain("did not compact");
  });

  it("/compact with no word from the fleet at all: the page's own limit says so, and the card stays", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "sent", follow: { kind: "compact", id: "a".repeat(16) } } : {});
    await c.type("/compact"); await c.key("Enter"); await settle();
    const armed = c.timers.length;
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "running" })); await settle();     // no new deadline per frame
    expect(c.timers.length).toBe(armed);
    await c.elapse(11 * 60_000 - 1);
    expect(phase(c)).toBe("Compacting…");
    await c.elapse(11 * 60_000);
    expect(phase(c)).toContain("No sign");
    await c.elapse(6000);
    expect(phase(c)).toContain("No sign");
  });

  it("/compact on a backend whose end can't be seen: never called done — said so, and the card leaves", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "sent", follow: { kind: "compact", id: null } } : {});
    await c.type("/compact"); await c.key("Enter"); await settle();
    expect(phase(c)).toBe("This backend does not report when compaction ends.");
    c.stream.emit("status", frame({ id: "a".repeat(16), state: "done" })); await settle();
    expect(phase(c)).toBe("This backend does not report when compaction ends.");
    await c.elapse(8000);
    expect(!!c.card()).toBe(true);
    await c.elapse(12000);
    expect(c.card()).toBeNull();
  });

  it("an answer the server marks sent (/cancel that stopped a reply) leaves by itself", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "🛑 Sent cancel to w.", sent: true } : {});
    await c.type("/cancel"); await c.key("Enter"); await settle();
    expect(!!c.card()).toBe(true);
    await c.elapse(6000);
    expect(!!c.card()).toBe(true);
    await c.elapse(8000);
    expect(c.card()).toBeNull();
  });

  it("review P2-6: the server's own refusal worded as text (/cancel with nothing running) stays", async () => {
    // The body exactly as runWebCommand answers it.
    const { runWebCommand } = await import("../src/web-commands.js");
    const answer = (await runWebCommand({ scope: () => "fleet", cancel: () => false, t: (k: string) => k } as any, { instance: "w", command: "cancel" }, { publicLink: false })).body;
    expect(answer).toEqual({ text: "cancel.not_running" });
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? answer : {});
    await c.type("/cancel"); await c.key("Enter"); await settle();
    for (const ms of [6000, 8000, 12000, 11 * 60_000]) await c.elapse(ms);
    expect(c.card().querySelector(".cmd-text").textContent).toBe("cancel.not_running");
  });

  it.each(["steer x", "btw x", "pause", "wake", "save notes.md"])("an answer not marked sent (/%s) stays until dismissed", async (command) => {
    const c = await chatPage();
    c.fx.respond = (path: string) => (path === "/ui/command" ? { text: "sent" } : {});
    await c.type(`/${command}`); await c.key("Enter"); await settle();
    for (const ms of [6000, 8000, 12000]) await c.elapse(ms);
    expect(!!c.card()).toBe(true);
  });

  it("a card's own timer never takes the next card: /cancel, then /ctx before it would have left", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string, body: any) => (path === "/ui/command" ? (body.command === "ctx" ? { text: "Context: 40%" } : { text: "sent", sent: true }) : {});
    await c.type("/cancel"); await c.key("Enter"); await settle();
    await c.type("/ctx"); await c.key("Enter"); await settle();
    await c.elapse(8000);
    expect(c.card().querySelector(".cmd-text").textContent).toBe("Context: 40%");
  });

  it("/clear's 'sent' leaves by itself too", async () => {
    const c = await chatPage();
    c.fx.respond = (path: string, body: any) => (path !== "/ui/command" ? {} : body.confirm ? { text: "Clear sent", sent: true } : { confirm: { token: "f".repeat(32), message: "Clear?" } });
    (globalThis as any).confirm = () => true;
    await c.type("/clear"); await c.key("Enter"); await settle(8);
    expect(c.card().querySelector(".cmd-text").textContent).toBe("Clear sent");
    await c.elapse(8000);
    expect(c.card()).toBeNull();
  });

  it.each([["ctx", { text: "Context: 40%" }], ["compact", { error: "Instance not connected" }], ["model", { choices: { current: "a", options: [{ id: "a", label: "A" }] } }], ["model opus", { text: "Model set" }], ["cancel", { error: "Not running" }]] as const)(
    "an answer to read, a refusal or a list stays (/%s)", async (command, answer) => {
      const c = await chatPage();
      c.fx.respond = (path: string) => (path === "/ui/command" ? answer : {});
      await c.type(`/${command}`); await c.key("Enter"); await settle();
      for (const ms of [6000, 8000, 12000, 11 * 60_000]) await c.elapse(ms);
      expect(!!(c.card() || c.menu())).toBe(true);   // M-3166 PR 3: /model's list stays as its menu
      expect(phase(c)).toBeNull();
    });
});

describe("#2855: a guest's commands — the table's \"anyone\" cells, nothing else", () => {
  it("guestWebCommands: the web commands anyone may run, by the agent's kind of channel and platform", async () => {
    const { guestWebCommands, WEB_COMMANDS } = await import("../src/web-commands.js");
    const { commandSpec, decideCommand } = await import("../src/command-table.js");
    const anyone = (scope: any, platform: any) => WEB_COMMANDS.filter((c) => decideCommand(commandSpec(c)!, scope, { fleetAdmin: () => "denied", channelAdmin: () => false, classicAdmin: () => false }, platform).allow);
    for (const scope of ["fleet", "general", "classic"] as const) for (const platform of ["discord", "telegram"] as const) {
      expect(guestWebCommands(scope, platform), `${scope} ${platform}`).toEqual(anyone(scope, platform));
      for (const c of ["clear", "compact", "model", "backend", "effort", "pause", "wake", "save"]) expect(guestWebCommands(scope, platform), `${scope} ${platform} ${c}`).not.toContain(c);
    }
    expect(guestWebCommands("fleet", "discord")).toEqual(["sysinfo", "ctx", "cancel", "btw", "steer"]);
  });
  it("runWebCommand for a guest: an \"anyone\" command runs; any other is refused (403) before it does anything", async () => {
    const { runWebCommand } = await import("../src/web-commands.js");
    const ran: string[] = [];
    const deps = { scope: () => "fleet", platform: () => "discord", t: (k: string, ...a: string[]) => `${k}:${a.join(",")}`,
      ctx: async () => { ran.push("ctx"); return "ctx text"; }, clearAsk: () => { ran.push("clear"); return { token: "t", message: "m" }; },
      applyModel: async () => { ran.push("model"); return "x"; }, pauseWake: async () => { ran.push("pause"); return "x"; } } as any;
    expect(await runWebCommand(deps, { instance: "w", command: "ctx" }, { publicLink: false, guest: true })).toEqual({ status: 200, body: { text: "ctx text" } });
    for (const command of ["clear", "model", "pause"]) {
      expect(await runWebCommand(deps, { instance: "w", command, args: command === "model" ? "x" : undefined }, { publicLink: false, guest: true }), command)
        .toEqual({ status: 403, body: { error: `web.command_guest_refused:/${command}` } });
    }
    expect(ran).toEqual(["ctx"]);
    expect((await runWebCommand(deps, { instance: "w", command: "clear" }, { publicLink: false })).status, "an admin, as before").toBe(200);
  });
});
