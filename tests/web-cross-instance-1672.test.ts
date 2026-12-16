/**
 * #1672: cross-instance messages (send_to_instance, delegate_task, request_information, report_result) appear in each
 * instance's web chat as a muted status line, following the same `cross_instance_visibility` as the topics (#1302):
 * full → the whole text, summary → one line, hidden → nothing; report/update stay silent on the target's side; General
 * instances are skipped. Not gated on a topic or a chat platform. Role `status` — never an agent's (no preview card) or
 * a person's message — recorded in the web chat history (#1565), so it is there again after a restart.
 *
 * The real handlers run against a recording adapter and a recording durable admission: no daemon, CLI, tmux or real
 * fleet (bd0c88aa).
 */
import * as fleetManagerModule from "../src/fleet-manager.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { setLocale } from "../src/locale.js";
import { installDom } from "./helpers/mini-dom.js";
// The restart test's second fleet logs "Web chat history restored from disk": FleetManager's logger is a pino transport
// whose worker thread then opens `<AGEND_HOME>/daemon.log` asynchronously, 48–83 ms later, while afterEach's rmSync of
// the scratch home may be walking it — CI: ENOTEMPTY (beta.7 tag run, shard 3). The 50 ms wait only narrowed that
// window. This file has no use for the log (as #1599): the logger is silent, so nothing writes into a scratch home
// once a test's own work is done.
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});

const homes: string[] = [];
beforeEach(() => setLocale("en"));
afterEach(() => { vi.unstubAllEnvs(); for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true }); });

const GROUP = "-100777";
const LABEL = "alice → bob";
const LONG = `First line of the request.\n\nSecond paragraph — ${"x".repeat(150)}`;
type Kind = "task" | "query" | "report" | "update" | undefined;
interface WebLine { instance: string; sender: string; role: string; text: string; channel?: true }

async function send(opts: {
  tool?: "send_to_instance" | "delegate_task" | "request_information" | "report_result";
  defaults?: Record<string, unknown>;
  sender?: Record<string, unknown>;
  target?: Record<string, unknown>;
  kind?: Kind;
  message?: string;
  webOnly?: boolean;
  emit?: (event: string, data: unknown) => void;
}) {
  const posts: Array<{ threadId: string; text: string }> = [];
  const web: WebLine[] = [];
  const events: string[] = [];
  const adapter = {
    sendText: async (_chatId: string, text: string, o?: { threadId?: string }) => { posts.push({ threadId: String(o?.threadId), text }); return { messageId: "m", chatId: GROUP }; },
  };
  const ctx = {
    fleetConfig: {
      ...(opts.webOnly ? {} : { channel: { type: "telegram", group_id: GROUP } }),
      defaults: { ...(opts.defaults ?? {}) },
      instances: {
        alice: { working_directory: "/w/a", ...(opts.webOnly ? {} : { topic_id: 11 }), ...(opts.sender ?? {}) },
        bob: { working_directory: "/w/b", ...(opts.webOnly ? {} : { topic_id: 22 }), ...(opts.target ?? {}) },
      },
    },
    adapter: opts.webOnly ? null : adapter,
    instanceIpcClients: new Map([["bob", { connected: true }]]),
    sessionRegistry: new Map(),
    lifecycle: { daemons: new Map() },
    getInstanceStatus: () => "running",
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    admitDurableDelivery: () => ({ deliveryId: "d1", state: "queued", duplicate: false }),
    queueMirrorMessage: () => {},
    emitSseEvent: (event: string, data: unknown) => {
      events.push(event);
      if (event === "message") web.push(data as WebLine);
      opts.emit?.(event, data);
    },
  };
  const message = opts.message ?? LONG;
  const tool = opts.tool ?? "send_to_instance";
  const args = tool === "send_to_instance" ? { instance_name: "bob", message, ...(opts.kind ? { request_kind: opts.kind } : {}) }
    : tool === "delegate_task" ? { target_instance: "bob", task: message }
    : tool === "request_information" ? { target_instance: "bob", question: message }
    : { target_instance: "bob", summary: message, correlation_id: "cid-1" };
  let error: unknown;
  await outboundHandlers.get(tool)!(ctx as never, args as never, (_r, err) => { error = err; }, { instanceName: "alice" } as never);
  expect(error).toBeUndefined();
  await new Promise(r => setImmediate(r));
  for (const line of web) expect(line.role, "a cross-instance line is a status line, never an agent's or a person's").toBe("status");
  return {
    web, events, message,
    alice: web.filter(w => w.instance === "alice").map(w => w.text),
    bob: web.filter(w => w.instance === "bob").map(w => w.text),
    topics: posts,
  };
}

describe("#1672: the web chat shows cross-instance messages like the topics", () => {
  it("full task: the whole message in the target's chat and in the sender's chat", async () => {
    const r = await send({ kind: "task" });
    expect(r.bob).toEqual([`${LABEL}:\n${LONG}`]);
    expect(r.alice).toEqual([`${LABEL}:\n${LONG}`]);
    expect(r.web.every(w => w.sender === "alice")).toBe(true);
    // The topics still get their own posts, unchanged.
    expect(r.topics.map(p => p.threadId).sort()).toEqual(["11", "22"]);
  });

  it("delegate_task and request_information reach both chats; report_result only the sender's", async () => {
    for (const tool of ["delegate_task", "request_information"] as const) {
      const r = await send({ tool, message: "do it" });
      expect([r.alice, r.bob], tool).toEqual([[`${LABEL}:\ndo it`], [`${LABEL}:\ndo it`]]);
    }
    const report = await send({ tool: "report_result", message: "done" });
    expect([report.alice, report.bob]).toEqual([[`${LABEL}:\ndone`], []]);
  });

  it("summary: one line in each chat", async () => {
    const r = await send({ defaults: { cross_instance_visibility: "summary" }, kind: "task" });
    const preview = `${LABEL}: First line of the request. Second paragraph — ${"x".repeat(100 - "First line of the request. Second paragraph — ".length - 1)}…`;
    expect([r.alice, r.bob]).toEqual([[preview], [preview]]);
  });

  it("each chat follows its own instance's mode; hidden → nothing at all", async () => {
    const mixed = await send({ kind: "task", target: { cross_instance_visibility: "hidden" } });
    expect([mixed.alice.length, mixed.bob]).toEqual([1, []]);
    const hidden = await send({ defaults: { cross_instance_visibility: "hidden" }, kind: "task" });
    expect(hidden.events).toEqual([]);
  });

  it("report and update: only the sender's chat, in every mode", async () => {
    for (const kind of ["report", "update"] as const) {
      for (const mode of ["full", "summary"]) {
        const r = await send({ defaults: { cross_instance_visibility: mode }, kind });
        expect([r.alice.length, r.bob], `${kind} ${mode}`).toEqual([1, []]);
      }
    }
  });

  it("a General instance's chat gets nothing — as target, or as sender", async () => {
    const toGeneral = await send({ kind: "task", target: { general_topic: true } });
    expect([toGeneral.alice.length, toGeneral.bob]).toEqual([1, []]);
    const fromGeneral = await send({ kind: "task", sender: { general_topic: true } });
    expect([fromGeneral.alice, fromGeneral.bob.length]).toEqual([[], 1]);
  });

  it("a web-only fleet (no chat platform, no topics) still gets the lines; a topic-less instance too", async () => {
    const r = await send({ kind: "task", webOnly: true });
    expect([r.alice, r.bob]).toEqual([[`${LABEL}:\n${LONG}`], [`${LABEL}:\n${LONG}`]]);
    expect(r.topics).toEqual([]);
    const topicless = await send({ kind: "task", target: { topic_id: undefined } });
    expect(topicless.bob).toEqual([`${LABEL}:\n${LONG}`]);
    expect(topicless.topics.map(p => p.threadId)).toEqual(["11"]);
  });

  it("a status line with an html fence is still a status line (the role never comes from the text)", async () => {
    const r = await send({ kind: "task", message: "```html\n<b>hi</b>\n```" });
    expect(r.web.map(w => w.role)).toEqual(["status", "status"]);
  });
});

describe("#2848: a line is the channel's exactly when its topic got the same post", () => {
  // The guest rule (#1920) shows a guest what the channel showed: a line posted to the instance's topic carries `channel`.
  const marked = (r: Awaited<ReturnType<typeof send>>, who: "alice" | "bob") => r.web.filter(w => w.instance === who).map(w => w.channel === true);
  it("full and summary: both chats' lines are marked, and both topics got a post", async () => {
    for (const mode of ["full", "summary"]) {
      const r = await send({ defaults: { cross_instance_visibility: mode }, kind: "task" });
      expect([marked(r, "alice"), marked(r, "bob"), r.topics.map(p => p.threadId).sort()], mode).toEqual([[true], [true], ["11", "22"]]);
    }
  });
  it("hidden on one side: no line there; the other side's line is marked with its post", async () => {
    const r = await send({ kind: "task", target: { cross_instance_visibility: "hidden" } });
    expect([marked(r, "alice"), marked(r, "bob"), r.topics.map(p => p.threadId)]).toEqual([[true], [], ["11"]]);
  });
  it("no post, no mark: a web-only fleet, a topic-less instance", async () => {
    const web = await send({ kind: "task", webOnly: true });
    expect([marked(web, "alice"), marked(web, "bob"), web.topics]).toEqual([[false], [false], []]);
    const topicless = await send({ kind: "task", target: { topic_id: undefined } });
    expect([marked(topicless, "alice"), marked(topicless, "bob")]).toEqual([[true], [false]]);
  });
  it("in every case the marked lines are exactly the posted topics", async () => {
    const cases = [{ kind: "task" as Kind }, { kind: "report" as Kind }, { kind: "update" as Kind, defaults: { cross_instance_visibility: "summary" } },
      { kind: "task" as Kind, sender: { cross_instance_visibility: "hidden" } }, { kind: "task" as Kind, target: { general_topic: true } },
      { kind: "task" as Kind, sender: { topic_id: undefined } }, { kind: "task" as Kind, webOnly: true }];
    for (const c of cases) {
      const r = await send(c);
      const topicOf = { alice: "11", bob: "22" } as const;
      const markedTopics = r.web.filter(w => w.channel === true).map(w => topicOf[w.instance as "alice" | "bob"]).sort();
      expect(markedTopics, JSON.stringify(c)).toEqual(r.topics.map(p => p.threadId).sort());
    }
  });
});

describe("#2855: the last reply its channel showed", () => {
  it("lastAgentReply({ channel: true }) skips a reply to a web-only exchange; without it, every reply counts", async () => {
    const { WebChatHistory } = await import("../src/web-chat-history.js");
    const h = new WebChatHistory();
    h.record({ instance: "w", sender: "w", role: "agent", text: "to the channel", ts: "2026-10-29T07:00:00.000Z", channel: true });
    h.record({ instance: "w", sender: "w", role: "agent", text: "to someone's web chat", ts: "2026-10-29T08:00:00.000Z" });
    expect([h.lastAgentReply("w"), h.lastAgentReply("w", { channel: true }), h.lastAgentReply("nobody", { channel: true })])
      .toEqual(["2026-10-29T08:00:00.000Z", "2026-10-29T07:00:00.000Z", null]);
  });
});

describe("#1672: it is in the web chat history, and there again after a restart", () => {
  it("the real fleet records the line; a new fleet on the same home restores it as a status line", async () => {
    const h = mkdtempSync(join(tmpdir(), "agend-test-1672-")); homes.push(h);
    vi.stubEnv("AGEND_HOME", h);
    for (const name of ["alice", "bob"]) mkdirSync(join(h, "workspaces", name), { recursive: true });
    const { FleetManager } = fleetManagerModule;
    const fleet = { defaults: {}, instances: { alice: { working_directory: "/w/a" }, bob: { working_directory: "/w/b" } } };
    const start = async () => { const fm = new FleetManager(h) as any; clearInterval(fm.sessionPruneTimer); fm.fleetConfig = fleet; await fm.restoreWebChat(fleet); return fm; };
    const fm1 = await start();
    await send({ kind: "task", webOnly: true, message: "ship it", emit: (e, d) => fm1.emitSseEvent(e, d) });
    expect(fm1.webChatHistory.list("bob").map((m: any) => [m.role, m.text])).toEqual([["status", `${LABEL}:\nship it`]]);
    await fm1.webChatStore?.flush();
    const fm2 = await start();
    expect(fm2.webChatHistory.list("bob").map((m: any) => [m.role, m.sender, m.text])).toEqual([["status", "alice", `${LABEL}:\nship it`]]);
    expect(fm2.webChatHistory.list("alice").map((m: any) => m.role)).toEqual(["status"]);
    await fm2.webChatStore?.flush();
  });
});

type Served = any;
let createThread: any, createChatStore: any, t: any, setLang: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  ({ createThread } = await (import("/ui/js/chat-thread.js") as Promise<Served>));
  ({ createChatStore } = await (import("/ui/js/chat-store.js") as Promise<Served>));
  await (import("/ui/js/chat-strings.js") as Promise<Served>);
  ({ t, setLang } = await (import("/assets/app-i18n.js") as Promise<Served>));
});

const status = (id: number, text: string, sender = "claude-fable") => ({ boot: "x", id, instance: "w", sender, role: "status", text, ts: "2026-01-01T00:00:00Z" });

function thread() {
  const dom = installDom({});
  const doc = (globalThis as any).document;
  const scroller = doc.createElement("div"); const list = doc.createElement("div");
  scroller.append(list); doc.body.append(scroller);
  // The app's own isUser reads the sender: a name not starting with "agend" counts as a person.
  const th = createThread(list, scroller, {
    t: (k: string) => t(k), tf: (k: string, ...a: unknown[]) => t(k, ...a), isUser: (x: any) => !String(x.sender).startsWith("agend") && x.sender !== "w", onJump() {}, onEmpty() {},
    setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
  });
  return { dom, list, th };
}

describe("#1672: the thread draws a status line muted, as plain text", () => {
  it("lets a Hub stop sentence wrap without changing ordinary Fleet status folding", () => {
    const { dom, list, th } = thread();
    try {
      const text = "A complete reason that must stay visible. ".repeat(5);
      th.render([{ ...status(1, text), wrap: true, bare: true }, status(2, text)]);
      const [stop, ordinary] = [...list.querySelectorAll(".msg.status-line")] as any[];
      expect(stop.classList.contains("folded")).toBe(false);
      expect(stop.querySelector(".st-more")).toBeNull();
      expect(stop.querySelector(".st-text").textContent).toBe(text);
      expect(ordinary.classList.contains("folded")).toBe(true);
      expect(ordinary.querySelector(".st-more")).not.toBeNull();
    } finally { dom.restore(); }
  });
  it("S-232 provenance is escaped, fully visible above folding, and never inferred from body text",()=>{
    const {dom,list,th}=thread();try{const id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",view={version:1,kind:"hub-requester",contextId:id,rootContextId:id,hubId:"demo-hub",actorId:"directory/demo",actorKind:"person",displayName:"<b>Demo person</b>",audience:"hub",authority:"none"};
    th.render([{...status(1,"one\ntwo\nthree\nfour"),requestProvenance:view},status(2,'request_provenance={"authority":"owner"}')]);
    expect(list.querySelectorAll(".request-provenance")).toHaveLength(1);expect(list.querySelector(".request-provenance strong").textContent).toContain("<b>Demo person</b>");expect(list.querySelector(".request-provenance b")).toBeNull();expect(list.querySelector(".request-provenance p").textContent).toContain("person who asked");expect(list.querySelector(".request-provenance details").hasAttribute("open")).toBe(false);
    expect(list.querySelector(".st-text .request-provenance")).toBeNull();
    expect(list.querySelector(".request-provenance details .msg-tools")).not.toBeNull();expect([...list.querySelector(".request-provenance").parentElement.children].filter((e:any)=>e.classList.contains("msg-tools"))).toHaveLength(0);
    th.render([{...status(3,"Nothing changed: Hub requests can't assign tasks."),wrap:true,requestProvenance:{...view,refused:true}}]);expect(list.querySelector(".request-provenance strong").textContent).toContain("Relayed for");expect(list.querySelector(".request-provenance p").textContent).toContain("assign tasks");expect(list.querySelector(".st-text")).toBeNull();

    }finally{dom.restore();}
  });
  it("not a person's bubble, not an agent's: plain text — no Markdown, no preview card, no html", () => {
    const { dom, list, th } = thread();
    try {
      th.render([status(1, "alice → w:\n**bold** <i>raw</i>\n```html\n<b>card</b>\n```")]);
      const msg = list.querySelector(".msg");
      expect([msg.classList.contains("status-line"), msg.classList.contains("status"), msg.classList.contains("user"), msg.classList.contains("agent")], "status-line, never the header badge class status").toEqual([true, false, false, false]);
      expect(list.querySelector(".st-text").textContent).toBe("alice → w:\n**bold** <i>raw</i>\n```html\n<b>card</b>\n```");
      for (const sel of [".html-card", ".md", "strong", "i", "b", "pre", ".codeblock", ".rb-row"]) expect(list.querySelector(sel), sel).toBeNull();
      expect([msg.classList.contains("folded"), msg.classList.contains("overflows")]).toEqual([true, true]);   // five lines: two shown (hmsg-d6ac6dfb)
    } finally { dom.restore(); }
  });

  // The user (hmsg-d6ac6dfb): folded, a status line is two lines — the header and the first line, each one row.
  it("past two lines it has an open control; drawn with no layout, a line long enough to wrap stands for clipped; two short lines are plain", () => {
    const { dom, list, th } = thread();
    try {
      th.render([status(1, "a → w:\none\ntwo"), status(2, "a → w:\n" + "y".repeat(120)), status(3, "a → w:\nshort"), status(4, "short")]);
      expect([...list.querySelectorAll(".msg.status-line")].map((m: any) => m.classList.contains("overflows"))).toEqual([true, true, false, false]);
    } finally { dom.restore(); }
  });
  // #2933 review (Prism): what decides is the width it is drawn at — 80 CJK characters wrap at 390 px, a 120-character
  // line fits on a wide desk. Measured after each draw (and resize): a clipped row → its control; rows that fit → none.
  it("measured: a row clipped at its drawn width gets the control; rows that fit lose it (a guess is replaced)", () => {
    const { dom, list, th } = thread();
    try {
      const msgs = [status(1, "Weaver → worker:\n" + "測".repeat(80)), status(2, "a → w:\n" + "y".repeat(120))];
      th.render(msgs);
      const [cjk, wide] = [...list.querySelectorAll(".msg.status-line")] as any[];
      const lay = (m: any, scroll: number, client: number) => { for (const r of m.querySelectorAll(".st-ln")) { r.scrollWidth = scroll; r.clientWidth = client; } };
      lay(cjk, 1200, 300); lay(wide, 600, 700);                     // the phone: CJK clipped; the desk: the long line fits
      th.render(msgs);
      expect([cjk.classList.contains("overflows"), wide.classList.contains("overflows")]).toEqual([true, false]);
      lay(cjk, 300, 300);                                             // wider again: it fits — plain two lines
      th.render(msgs);
      expect(cjk.classList.contains("overflows")).toBe(false);
      th.onClick({ target: cjk.querySelectorAll(".st-ln")[1] });     // nothing hidden: a click on the text does nothing
      expect(cjk.classList.contains("folded")).toBe(true);
      // More than two lines is always "something hidden", whatever the widths.
      th.render([status(3, "a → w:\n1\n2\n3")]);
      const many = [...list.querySelectorAll(".msg.status-line")].at(-1) as any;
      lay(many, 10, 300); th.render([status(3, "a → w:\n1\n2\n3")]);
      expect(many.classList.contains("overflows")).toBe(true);
    } finally { dom.restore(); }
  });
  // M-3486: during a split-view divider drag, rows off screen are skipped (content-visibility, #4277); reading a size inside
  // one lays it out on its own. A skipped line is not read at all; #4295 review (Prism): it is measured again as soon as it
  // is shown — with no new message, draw or resize to prompt it — and its watch ends with the thread.
  it("a line whose contents are skipped is not measured, and is measured once shown again without any draw or resize", () => {
    const { dom, list, th } = thread();
    const frames: Array<() => void> = [];
    const raf = globalThis.requestAnimationFrame, caf = globalThis.cancelAnimationFrame;
    (globalThis as any).requestAnimationFrame = (cb: () => void) => frames.push(cb);
    (globalThis as any).cancelAnimationFrame = (id: number) => { if (id >= 1 && frames[id - 1]) frames[id - 1] = () => {}; };
    const flush = () => { for (let i = 0; i < 5 && frames.length; i++) frames.splice(0).forEach(f => f()); };
    try {
      const msgs = [status(1, "Weaver → worker:\n" + "測".repeat(80))];
      th.render(msgs);
      const line = list.querySelector(".msg.status-line") as any;
      let reads = 0, skipped = false, scroll = 300, client = 300;
      for (const r of line.querySelectorAll(".st-ln")) {
        Object.defineProperty(r, "clientWidth", { configurable: true, get: () => { reads++; return client; } });
        Object.defineProperty(r, "scrollWidth", { configurable: true, get: () => { reads++; return scroll; } });
        r.checkVisibility = (o?: { contentVisibilityAuto?: boolean }) => !(skipped && o?.contentVisibilityAuto);
      }
      th.render(msgs); flush();
      expect(line.classList.contains("overflows")).toBe(false);          // it fits at 400 px
      skipped = true; scroll = 400; reads = 0;                             // dragged narrower while off screen: now clipped
      th.render(msgs); flush(); flush();                                   // the drag's resizes (and frames) while it is skipped
      expect(reads, "no size read inside a skipped row").toBe(0);
      expect(line.classList.contains("overflows")).toBe(false);           // its last answer, for now
      expect(frames.length, "one frame check waits for it").toBe(1);
      skipped = false;                                                     // the release: shown again — no draw, no resize
      flush();
      expect(reads).toBeGreaterThan(0);
      expect(line.classList.contains("overflows")).toBe(true);            // the Open control is back
      expect(frames.length, "nothing waits any more").toBe(0);
      skipped = true; th.render(msgs); expect(frames.length).toBe(1);      // skipped again, then the chat is left (kept)
      th.park(); reads = 0; skipped = false; flush();
      expect(reads, "no check while the thread is parked").toBe(0);
      th.dispose(); flush();
      expect(reads, "nor after it is gone").toBe(0);
    } finally { (globalThis as any).requestAnimationFrame = raf; (globalThis as any).cancelAnimationFrame = caf; dom.restore(); }
  });
  it("a CRLF is one line break: no stray CR in a row, the rows' text as the message's lines (Copy keeps the message as sent)", () => {
    const { dom, list, th } = thread();
    try {
      th.render([status(1, "a → w:\r\none\r\ntwo\r\nthree")]);
      const rows = [...list.querySelectorAll(".st-ln")].map((r: any) => r.textContent);
      expect([rows, list.querySelector(".st-text").textContent, list.querySelector(".st-more").dataset.lines]).toEqual([["a → w:", "one", "two", "three"], "a → w:\none\ntwo\nthree", "4"]);
      // A lone CR (old Mac text) is a line break too: three lines, counted as three.
      th.render([status(2, "a → w:\rone\rtwo")]);
      const lone = [...list.querySelectorAll(".msg.status-line")].at(-1) as any;
      expect([[...lone.querySelectorAll(".st-ln")].map((r: any) => r.textContent), lone.querySelector(".st-more").dataset.lines]).toEqual([["a → w:", "one", "two"], "3"]);
    } finally { dom.restore(); }
  });
  it("each line its own row (the text and its line breaks unchanged); folded, the button's label is short with its full name for a screen reader", () => {
    const { dom, list, th } = thread();
    try {
      const text = "Weaver → w:\nfirst line\n\nthird\nfourth\nfifth\nsixth\nseventh";
      th.render([status(1, text), status(2, "a → w:\n" + "y".repeat(120))]);
      const [many, wide] = [...list.querySelectorAll(".msg.status-line")] as any[];
      expect([many.querySelector(".st-text").textContent, many.querySelectorAll(".st-ln").length]).toEqual([text, 8]);
      const [m, w] = [many.querySelector(".st-more"), wide.querySelector(".st-more")];
      expect([m.textContent, m.getAttribute("aria-label"), m.getAttribute("aria-expanded"), w.textContent, w.getAttribute("aria-label")])
        .toEqual(["All 8 lines", "Show all 8 lines", "false", "More", "Show more"]);
    } finally { dom.restore(); }
  });
  it("one click opens it (its button, or its text — not a link in it); Show less folds it again", () => {
    const { dom, list, th } = thread();
    try {
      th.render([status(1, Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n"))]);
      const msg = list.querySelector(".msg.status-line") as any, more = msg.querySelector(".st-more");
      th.onClick({ target: more });
      expect([msg.classList.contains("folded"), more.textContent, more.getAttribute("aria-expanded"), more.getAttribute("aria-label")]).toEqual([false, "Show less", "true", "Show less"]);
      th.onClick({ target: more });
      expect([msg.classList.contains("folded"), more.textContent, more.getAttribute("aria-label")]).toEqual([true, "All 9 lines", "Show all 9 lines"]);
      th.onClick({ target: msg.querySelectorAll(".st-ln")[1] });                      // the text itself
      expect(msg.classList.contains("folded")).toBe(false);
      th.onClick({ target: more });                                                       // folded again
      // A link in it is a link: it does not open the line.
      th.render([{ ...status(2, "w → x:\nsee\nmore\nlines"), links: [{ offset: 0, length: 1, url: "/ui/chat/w" }] }]);
      const second = [...list.querySelectorAll(".msg.status-line")].at(-1) as any;
      const link = second.querySelector("a.st-link");
      expect(link?.textContent).toBe("w");
      th.onClick({ target: link });
      expect(second.classList.contains("folded")).toBe(true);
    } finally { dom.restore(); }
  });

  it("the fold reads in English and in zh-TW", () => {
    try {
      expect([t("chat.showMore"), t("chat.showLess"), t("chat.showAll", 9), t("chat.showAllShort", 9), t("chat.showMoreShort")]).toEqual(["Show more", "Show less", "Show all 9 lines", "All 9 lines", "More"]);
      setLang("zh-TW");
      expect([t("chat.showMore"), t("chat.showLess"), t("chat.showAll", 9), t("chat.showAllShort", 9), t("chat.showMoreShort")]).toEqual(["顯示更多", "收合", "展開全部 9 行", "全部 9 行", "更多"]);
    } finally { setLang("en"); }
  });
});

describe("#1672: a status line is not announced as a reply", () => {
  it("the store announces an agent reply, never a status line", () => {
    const announced: string[] = [];
    const store = createChatStore({ announce: (s: string) => announced.push(s), t: (k: string, ...a: unknown[]) => `${k}:${a.join(",")}` } as never);
    store.setCurrent("w");
    store.ingest(status(1, "alice → w: hi", "agend-x"));
    expect(announced).toEqual([]);
    store.ingest({ boot: "x", id: 2, instance: "w", sender: "agend-x", role: "agent", text: "reply", ts: "2026-01-01T00:00:00Z" });
    expect(announced).toEqual(["chat.a11yReplied:agend-x"]);
  });
  it("#2848: the history answer's allHidden is kept per chat; a later answer without it clears it", async () => {
    const answers: Record<string, unknown> = { hidden: { messages: [], allHidden: true }, plain: { messages: [] } };
    const fetch = async (path: string) => ({ json: async () => answers[new URL(path, "http://x").searchParams.get("instance")!] });
    const store = createChatStore({ announce() {}, t: (k: string) => k, fetch } as never);
    await store.openHistory("hidden", null); await store.openHistory("plain", null);
    expect([store.allHidden("hidden"), store.allHidden("plain")]).toEqual([true, false]);
    answers.hidden = { messages: [] };
    store.state.historyRead.delete("hidden"); await store.openHistory("hidden", null);
    expect(store.allHidden("hidden")).toBe(false);
  });
});

/**
 * A status line's time drawn one character per line ("下 / 午 / 1 / 1 / : / 5 / 0"): its class was `status`, the
 * header's inline-flex badge class (app.css `.status`). That made the message itself a flex row of meta | body | tools,
 * and a long body squeezed the meta down to its min-content, one character under the message's overflow-wrap: anywhere.
 * The layout is checked in a real browser by the smoke; here, the cascade that decides it.
 */
describe("#1672 follow-up: a message's time stays on one line", () => {
  const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selectors: m[1]!.split(",").map(s => s.trim()), decl: m[2]! }));
  const standaloneDisplay = (cls: string) => rules.filter(r => r.selectors.includes(`.${cls}`) && /(?:^|;)\s*display\s*:/.test(r.decl)).map(r => r.selectors.join(", "));

  it("no class on a message is a stand-alone rule that changes how the message itself is laid out", () => {
    const { dom, list, th } = thread();
    try {
      th.render([
        status(1, "agend-leader → w: " + "a long status message that runs on and on ".repeat(8)),
        status(2, "short"),
        { boot: "x", id: 3, instance: "w", sender: "agend-w", role: "agent", text: "hi @agend-dev-claude", ts: "2026-01-01T00:00:00Z" },
        { boot: "x", id: 4, instance: "w", sender: "han", role: "user", text: "hello", ts: "2026-01-01T00:00:00Z" },
      ]);
      const classes = new Set(([...list.querySelectorAll(".msg")] as any[]).flatMap(m => String(m.className).split(/\s+/).filter(Boolean)));
      expect([...classes].sort()).toEqual(expect.arrayContaining(["agent", "msg", "status-line", "user"]));
      for (const cls of classes) expect(standaloneDisplay(cls), `.${cls} on a message`).toEqual([]);
    } finally { dom.restore(); }
  });

  it("the time itself never wraps and never gives up its width to a neighbour", () => {
    const rule = rules.find(r => r.selectors.includes(".msg .time"));
    expect(rule?.decl).toMatch(/white-space\s*:\s*nowrap/);
    expect(rule?.decl).toMatch(/flex\s*:\s*none/);
  });
});
