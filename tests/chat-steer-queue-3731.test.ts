/**
 * #3731 PR E UI: queued placement (`splitQueued`), `Ctrl+Enter`/`⌘+Enter` composer shortcut,
 * busy composer hints (EN + zh-TW), "Send now" button visibility & interaction (hidden for guests,
 * public link, non-author non-admins, idle or tmux agents), and interjection marks on bubbles.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { installDom } from "./helpers/mini-dom.js";
// @ts-expect-error — a JS module of the app, with no types
import { composeRows, groupSteps, splitQueued } from "../src/ui/chat-activity-groups.js";

let render: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/shared/chat-render.js");
  render = (globalThis as any).AgendChatRender;
});

const read = (...p: string[]) => readFileSync(join(process.cwd(), "src", "ui", ...p), "utf8");
const T = (s: string) => new Date(`2026-12-24T01:${s}Z`).toISOString();
const row = (id: number, role: string, text: string, at: string, extra: Record<string, unknown> = {}) => ({
  boot: "b", id, role, text, ts: T(at), sender: role === "user" ? "member" : "agent-acp", anchor: `a${id}`, ...extra,
});
const ids = (rows: Array<{ id: number }>) => rows.map((r) => r.id);

describe("splitQueued: queued messages sit below the running turn, then move to sentAt once handed over", () => {
  const waiting = row(2, "user", "follow-up", "06:50", { delivery: "queued", messageId: "web-2" });
  const rows = [row(1, "user", "first task", "06:00", { delivery: "delivered" }), waiting, row(3, "agent", "done", "07:10")];

  it("puts waiting queued messages in tail below the live activity block", () => {
    const steps = [
      { id: "u", turn: "t1", ts: Date.parse(T("06:00")), kind: "user", anchor: { messageId: "a1" } },
      { id: "c", turn: "t1", ts: Date.parse(T("06:05")), kind: "tool", tool: "Bash", cat: "run", status: "running", subject: "check status" },
    ];
    const { main, tail } = splitQueued([rows[0], waiting]);
    const composed = composeRows(main, groupSteps(main, steps, { now: Date.parse(T("06:55")), complete: true, busy: true })).concat(tail);
    expect(composed.map((r: any) => r.role === "activity" ? "activity" : r.text)).toEqual(["first task", "activity", "follow-up"]);
  });

  it("preserves FIFO order of multiple waiting messages and keeps pending outgoing bubbles after them", () => {
    const more = row(4, "user", "second waiting", "06:55", { delivery: "queued" });
    const pending = { boot: "out", id: 9, role: "user", text: "typing", ts: T("06:58"), outgoing: { state: "sending" } };
    const { main, tail } = splitQueued([rows[0], waiting, more, row(5, "agent", "reply", "07:10"), pending]);
    expect([ids(main), ids(tail)]).toEqual([[1, 5], [2, 4, 9]]);
  });

  it("moves a previously queued message to its sentAt position (after previous turn reply) once handed over", () => {
    const handed = row(2, "user", "follow-up", "06:50", { delivery: "delivered", sentAt: T("07:15") });
    const { main, tail } = splitQueued([rows[0], handed, rows[2], row(4, "agent", "second reply", "07:20")]);
    expect([ids(main), ids(tail)]).toEqual([[1, 3, 2, 4], []]);
  });

  it("keeps an interjection that was taken (`added`, `interrupted`, `sent`) in its turn even if delivery is still queued; `held` stays in tail", () => {
    const taken = row(2, "user", "S", "06:50", { delivery: "queued", steer: "added" });
    const held = row(3, "user", "H", "06:51", { delivery: "queued", steer: "held" });
    const { main, tail } = splitQueued([rows[0], taken, held, row(4, "agent", "r", "07:10")]);
    expect([ids(main), ids(tail)]).toEqual([[1, 2, 4], [3]]);
  });
});

describe("chat-render.js applyDelivery preserves sentAt and steer", () => {
  it("applies sentAt and steer patches without dropping existing fields", () => {
    const list = [{ boot: "b", id: 1, role: "user", messageId: "web-1", delivery: "queued" }];
    const u1 = render.applyDelivery(list, "web-1", "processing", { sentAt: T("07:15"), steer: "added" });
    expect(u1[0]).toMatchObject({ delivery: "processing", sentAt: T("07:15"), steer: "added" });
    // Repeating the same report returns the same reference (no unnecessary redraw).
    expect(render.applyDelivery(u1, "web-1", "processing", { sentAt: T("07:15"), steer: "added" })).toBe(u1);
  });
});

describe("chat-thread.js marks, Send now button, and hover strip suppression on waiting messages", () => {
  async function draw(rows: any[], opts: Record<string, unknown> = {}, afterRender?: (list: any) => void) {
    const dom = installDom();
    try {
      // @ts-expect-error — JS module without types
      const { createThread } = await import("../src/ui/shared/chat-thread.js");
      const list = dom.document.createElement("div");
      const scroller = dom.document.createElement("div");
      dom.document.body.appendChild(scroller);
      scroller.appendChild(list);
      const sentNow: string[] = [];
      const tMap: Record<string, string> = {
        "chat.handedMark": "Handed to the CLI",
        "chat.consumedMark": "Received by the CLI",
        "chat.queuedMark": "Waiting in AgEnD · sends after this turn ends",
        "chat.sendNow": "Send now",
        "chat.sendNowTitle": "Stop waiting and put this into the turn that is running",
        "chat.steerMark": "Interjection",
        "chat.steer_added": "added to this turn",
        "chat.steer_held": "could not interject: the running turn is someone else's, queued",
        "chat.reply": "Reply",
      };
      const thread = createThread(list, scroller, {
        isUser: (x: any) => x.role === "user",
        t: (k: string) => tMap[k] ?? k,
        tf: (k: string, ...a: unknown[]) => (tMap[k] ?? k).replace(/\{(\d+)\}/g, (_, i) => String(a[Number(i)] ?? "")),
        onEmpty: () => {},
        onGap: () => {},
        onJump: () => {},
        canSendNow: () => true,
        sendNow: (id: string) => sentNow.push(id),
        ...opts,
      });
      list.addEventListener("click", thread.onClick);
      thread.render(rows);
      afterRender?.(list);
      return { list, sentNow };
    } finally { dom.restore(); }
  }

  it("an idle send keeps its queued tick without a waiting label, then shows handoff", async () => {
    const message = row(1, "user", "hello", "06:50", { messageId: "web-1" });
    const opts = { showWaiting: () => false, canSendNow: () => false };
    const { list } = await draw([{ ...message, delivery: "queued" }], opts);
    expect(list.querySelector(".tick-queued")).not.toBeNull();
    expect(list.querySelector(".queue-mark")).toBeNull();
    const handed = await draw([{ ...message, delivery: "handed" }], opts);
    expect(handed.list.querySelector(".queue-mark")?.textContent).toBe("Handed to the CLI");
  });

  it("renders queued mark + Send now button on a waiting message and suppresses the hover reply strip", async () => {
    const { list, sentNow } = await draw([row(1, "user", "wait", "06:50", { delivery: "queued", messageId: "web-q1" })], {}, (l) => {
      l.querySelector(".send-now")?.click();
    });
    expect(list.querySelector(".queue-mark")?.textContent).toBe("Waiting in AgEnD · sends after this turn ends");
    expect(list.querySelector(".send-now")?.textContent).toBe("Send now");
    expect(list.querySelector(".msg-actions")).toBeNull();
    expect(sentNow).toEqual(["web-q1"]);
  });

  it("keeps the handed label visible without Send now", async () => {
    const { list } = await draw([row(1, "user", "wait", "06:50", { delivery: "handed", messageId: "web-q1" })]);
    expect(list.querySelector(".queue-mark")?.textContent).toBe("Handed to the CLI");
    expect(list.querySelector(".send-now")).toBeNull();
    expect(list.querySelector(".tick")?.getAttribute("aria-label")).toBe("Handed to the CLI");
  });

  it("shows the existing Stop tick after a confirmed draft clear", async () => {
    const { list } = await draw([row(1, "user", "discarded", "06:50", { delivery: "dropped", messageId: "web-q1" })]);
    expect(list.querySelector(".tick-cancelled")?.textContent).toBe("⊘");
    expect(list.querySelector(".queue-mark, .send-now, .tick-consumed")).toBeNull();
  });

  it("folds proven receipt into the double tick with a tooltip, accessible name and tap notice", async () => {
    const notices: unknown[][] = [];
    const { list, sentNow } = await draw([row(1, "user", "done", "06:50", { delivery: "consumed", messageId: "web-q1" })],
      { notice: (...args: unknown[]) => notices.push(args) }, l => l.querySelector(".tick-consumed").click());
    const tick = list.querySelector(".tick-consumed");
    if (!tick) throw new Error("Missing receipt tick");
    expect(tick.tagName).toBe("BUTTON");
    expect(tick.textContent).toBe("✓✓");
    expect(tick.getAttribute("aria-label")).toBe("Received by the CLI");
    expect(tick.getAttribute("title")).toBe("Received by the CLI");
    expect(list.querySelector(".queue-mark")).toBeNull();
    expect(list.querySelector(".send-now")).toBeNull();
    expect(notices).toEqual([["Received by the CLI", true]]);
    expect(sentNow).toEqual([]);
  });

  it("keeps proof across a late Stop or best-effort tick", () => {
    const update = (prev: string, next: string) => render.applyDelivery([{ messageId: "web-1", delivery: prev }], "web-1", next)[0].delivery;
    expect(update("handed", "cancelled")).toBe("handed");
    expect(update("handed", "dropped")).toBe("dropped");
    expect(update("dropped", "handed")).toBe("dropped");
    expect(update("consumed", "dropped")).toBe("consumed");
    expect(update("handed", "delivered")).toBe("handed");
    expect(update("handed", "consumed")).toBe("consumed");
    expect(update("consumed", "handed")).toBe("consumed");
    expect(update("queued", "consumed")).toBe("consumed");
  });

  it("shows held interjection mark and hides Send now once steer is held", async () => {
    const { list } = await draw([row(1, "user", "wait", "06:50", { delivery: "queued", messageId: "web-q1", steer: "held" })]);
    expect(list.querySelector(".steer-mark")?.textContent).toContain("could not interject");
    expect(list.querySelector(".queue-mark")).not.toBeNull();
    expect(list.querySelector(".send-now")).toBeNull();
  });

  it("shows Interjection tag on a pending outgoing bubble with steerAsked", async () => {
    const pending = { boot: "out", id: 1, role: "user", sender: "You", text: "now", ts: T("06:00"), clientId: "c1c1c1c1", outgoing: { state: "sending" }, files: [], steerAsked: true };
    const { list } = await draw([pending]);
    expect(list.querySelector(".steer-mark")?.textContent).toBe("Interjection");
  });
});

describe("chat-store.js sendNow & steer handling", () => {
  async function storeWith(answer: Record<string, unknown>) {
    // @ts-expect-error — JS module without types
    const store = await import("../src/ui/chat-store.js");
    // @ts-expect-error — JS module without types
    await import("../src/ui/shared/chat-strings.js");
    // @ts-expect-error — JS module without types
    const { t } = await import("../src/ui/shared/app-i18n.js");
    const calls: any[] = [], toasts: string[] = [];
    const fetchFn = async (path: string, o: any = {}) => {
      calls.push({ path, body: typeof o.body === "string" ? JSON.parse(o.body) : o.body });
      return { ok: true, status: 200, json: async () => (path === "/ui/send" || path === "/ui/send-now" ? answer : {}) };
    };
    const s = store.createChatStore({ fetch: fetchFn, toast: (m: string) => { toasts.push(m); }, announce: () => {}, t, setTimeout: () => 0 });
    s.setCurrent("w");
    return { s, calls, toasts };
  }

  it.each(["idle", "working"])("uses %s at send time whether the echo or POST arrives first", async state => {
    for (const streamFirst of [true, false]) {
      const { s, calls } = await storeWith({ sent: true, messageId: "web-1" });
      s.applyActivity({ instance: "w", state });
      s.setDraft("w", "hello");
      const sent = s.send("w");
      if (!streamFirst) await sent;
      expect(calls[0].body).not.toHaveProperty("busyAtSend");
      s.applyActivity({ instance: "w", state: state === "idle" ? "working" : "idle" });
      s.ingest(row(1, "user", "hello", "06:50", { instance: "w", messageId: "web-1",
        ...(streamFirst ? { clientId: calls[0].body.clientId } : {}) }));
      s.applyDeliveries([{ instance: "w", messageId: "web-1", delivery: "queued" }]);
      expect(s.showWaiting(s.threadRows("w")[0])).toBe(state === "working");
      await sent;
      expect(s.showWaiting(s.threadRows("w")[0])).toBe(state === "working");
    }
  });

  it("sends steer: true only when asked, and toasts on interrupted / unsupported / held / held_unverified", async () => {
    for (const [steer, expected] of [
      ["added", null],
      ["sent", null],
      ["interrupted", /turn was stopped/],
      ["unsupported", /does not take interjections/],
      ["held", /someone else's/],
      ["held_unverified", /not verified/],
    ] as const) {
      const { s, calls, toasts } = await storeWith({ sent: true, messageId: "web-1", steer });
      s.setDraft("w", "hello");
      await s.send("w", { steer: true });
      expect(calls[0].body.steer).toBe(true);
      if (expected) expect(toasts.join("|"), steer).toMatch(expected);
      else expect(toasts, steer).toEqual([]);
    }
  });

  it("sendNow calls POST /ui/send-now once, applies steer on added or held, and unlocks on error", async () => {
    const { s, calls, toasts } = await storeWith({ sent: false, reason: "held", steer: "held" });
    s.ingest({ instance: "w", boot: "b", id: 1, role: "user", sender: "alice", text: "wait", ts: T("06:00"), messageId: "web-1", delivery: "queued" });
    await s.sendNow("w", "web-1");
    expect(calls).toEqual([{ path: "/ui/send-now", body: { instance: "w", messageId: "web-1" } }]);
    expect(s.state.msgs.w[0].steer).toBe("held");
    expect(toasts[0]).toMatch(/someone else's/);

    const errStore = await storeWith({ error: "not_your_message" });
    await errStore.s.sendNow("w", "web-2");
    expect(errStore.s.state.sendingNow.has("web-2")).toBe(false);
    expect(errStore.toasts).toEqual(["not_your_message"]);
  });
});

describe("composer hints, Send now guards, and styles (EN + zh-TW)", () => {
  const panel = read("panel-chat.js");
  const css = read("shared", "app.css");

  it("wires Ctrl+Enter/⌘+Enter, /steer text, and hides Send now for guests, public link, and non-author non-admins", () => {
    expect(panel).toContain('const key = R().composerKey(e, { touch: touchScreen(), steer: true });');
    expect(panel).toContain('else if (key === "steer") { e.preventDefault(); submit(busy && !guest && !publicLinkPage() ? { steer: true } : {}); }');
    expect(panel).toContain('if (guestPage() || publicLinkPage() || !agentBusy(name)) return false;');
    expect(panel).toContain('if (msg?.from && store.state.resendOwner && msg.from !== store.state.resendOwner && !adminViewer()) return false;');
  });

  it("busy composer hints name the interject key in EN and zh-TW", async () => {
    // @ts-expect-error — JS module without types
    await import("../src/ui/shared/chat-strings.js");
    // @ts-expect-error — JS module without types
    const { t, setLang } = await import("../src/ui/shared/app-i18n.js");
    setLang("en");
    expect(t("chat.composerHintBusy", "Ctrl")).toBe("Enter queues · Ctrl+Enter interjects · Shift+Enter for a new line");
    setLang("zh-TW");
    expect(t("chat.composerHintBusy", "⌘")).toBe("Enter 排隊 · ⌘+Enter 插話 · Shift+Enter 換行");
    setLang("en");
  });

  it("Send now button uses existing accent tokens and 32px coarse-pointer target", () => {
    expect(css).toContain("background: var(--accent-fill); color: var(--on-accent);");
    expect(css).toContain("@media (pointer: coarse) { .msg .meta .send-now { min-height: 32px;");
    expect(css).toContain(".steer-held, .steer-held_unverified");
  });
});
