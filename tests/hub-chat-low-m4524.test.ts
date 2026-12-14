/**
 * M-4524 (M-4431 items 14, 15, 17 — item 16 handled by M-4522):
 *  - Item 14: failed sending bubble wording drops redundant 「請再試一次」 / "try again" beside Retry send,
 *    and shows its failed mark (!) and send time in `.meta`.
 *  - Item 15: code block wrap toggle says 「自動換行」 in zh-TW and tracks pressed state (`aria-pressed`) across
 *    Hub, Fleet and task-board code blocks.
 *  - Item 17: upload progress has a real 6px rounded bar (indeterminate at 0%, determinate as bytes move) and a
 *    Cancel button that aborts the in-flight upload and drops the sending bubble without posting.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, fleetPanel: any, chatStoreMod: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(!!fn()).toBe(true); };

beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js");
  router = await import("/assets/app-nav.js");
  shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  fleetPanel = await import("/ui/js/panel-chat.js");
  chatStoreMod = await import("/ui/js/chat-store.js");
  pg.restore();
});

const realES = g.EventSource, realFetch = g.fetch, realXhr = g.XMLHttpRequest;
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  client.setHubClient(null);
  i18n.setLang("en", { store: false });
  g.EventSource = realES;
  g.fetch = realFetch;
  g.XMLHttpRequest = realXhr;
  delete g[Symbol.for("agend.codeWrap.on")];
});

interface HeldUpload {
  signal: AbortSignal | null;
  aborted: boolean;
  finish: (how: "ok" | "fail") => void;
}

async function mountHubRoom(roomId: string, opts: {
  lang?: "en" | "zh-TW";
  failPosts?: number;
  holdUploads?: boolean;
  setup?: (fx: any) => void;
} = {}) {
  const fx = createHubRoomsFixture();
  opts.setup?.(fx);
  const posts: any[] = [];
  const uploads: HeldUpload[] = [];
  let left = opts.failPosts ?? 0;
  let uploaded = 0;
  const json = (status: number, body: unknown) => ({
    ok: status < 400, status,
    headers: { get: () => "application/json" },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

  g.fetch = async (url: string, init?: any) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    if (path === `/hub/v1/rooms/${roomId}/files` && init?.method === "POST") {
      const sig: AbortSignal | null = init?.signal ?? null;
      if (opts.holdUploads) {
        const how = await new Promise<string>((resolve, reject) => {
          const entry: HeldUpload = {
            signal: sig,
            aborted: !!sig?.aborted,
            finish: (h) => resolve(h),
          };
          uploads.push(entry);
          if (sig) {
            if (sig.aborted) { const err = new Error("aborted"); err.name = "AbortError"; reject(err); return; }
            sig.addEventListener("abort", () => {
              entry.aborted = true;
              const err = new Error("aborted"); err.name = "AbortError";
              reject(err);
            }, { once: true });
          }
        });
        if (how === "fail") return json(503, { error: "unavailable", code: "unavailable" });
      }
      const fileId = `aaaaaaaa-0000-4000-8000-0000000000${String(++uploaded).padStart(2, "0")}`;
      return json(200, { file: { id: fileId, name: "plan.png", size: 1024, mime: "image/png", url: `/hub/v1/rooms/${roomId}/files/${fileId}` } });
    }
    if (path === `/hub/v1/rooms/${roomId}/messages` && init?.method === "POST") {
      posts.push(JSON.parse(init.body));
      if (left > 0) { left--; return json(503, { error: "unavailable", code: "unavailable" }); }
    }
    const res: any = await fx.fetch(url, init);
    if (path === `/hub/v1/rooms/${roomId}` && (!init?.method || init.method === "GET")) {
      const body = await res.json();
      return json(res.status, { ...body, room: { ...body.room, features: ["attachments-v1"] } });
    }
    return res;
  };
  g.EventSource = fx.EventSource;
  // Use fetchImpl path (no XHR) so fetch abort signals are exercised directly; XHR abort is tested separately below.
  g.XMLHttpRequest = undefined;

  const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${roomId}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub");
  pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  i18n.setLang(opts.lang ?? "zh-TW", { store: false });
  client.setHubClient(client.createHubWebClient());
  hubPanel.resetHubSession();
  router.startRouter(pg.window);
  store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector(".hub-room-page #msgIn"));
  return { pg, fx, posts, uploads };
}

const msgIn = (pg: AppPage) => pg.root.querySelector(".hub-room-page #msgIn") as any;
const sendBtn = (pg: AppPage) => fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
const bubble = (pg: AppPage) => pg.root.querySelector(".hub-room-page .thread .msg.out") as any;
const type = async (box: any, text: string) => { box.value = text; box.selectionStart = text.length; fire(box, "input"); await settle(5); };
const chooseFile = (pg: AppPage, name = "plan.png") => {
  const input = pg.root.querySelector('.hub-room-page input[type="file"]') as any;
  Object.defineProperty(input, "files", { value: [new File([new Uint8Array(1024)], name, { type: "image/png" })], configurable: true });
  fire(input, "change");
};

describe("M-4524 item 14: failed bubble wording, failed mark and time", () => {
  it("zh-TW failed bubble drops 「請再試一次」 beside 「重試傳送」 and shows send time + red ! failed mark", async () => {
    const { pg } = await mountHubRoom("room-weekly", { lang: "zh-TW", failPosts: 1 });
    await type(msgIn(pg), "測試失敗氣泡");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));

    const b = bubble(pg);
    const err = b.querySelector(".out-error")!.textContent;
    expect(err).toBe("沒有送出：Hub 暫時無法接收");
    expect(err).not.toContain("請再試一次");
    expect(b.querySelector('[data-act="retryOut"]')!.textContent).toBe("重試傳送");

    const time = b.querySelector(".meta .time[data-ts]");
    expect(time).not.toBeNull();
    expect(time.textContent.trim().length).toBeGreaterThan(0);

    const tick = b.querySelector(".meta .tick.tick-failed");
    expect(tick).not.toBeNull();
    expect(tick.textContent).toBe("!");
    expect(tick.getAttribute("aria-label")).toBe("沒有送到");
  });

  it("EN failed bubble drops 'try again' beside 'Retry send' and shows time + 'Not delivered' mark", async () => {
    const { pg } = await mountHubRoom("room-weekly", { lang: "en", failPosts: 1 });
    await type(msgIn(pg), "Test failed bubble");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));

    const b = bubble(pg);
    const err = b.querySelector(".out-error")!.textContent;
    expect(err).toBe("Not sent: the Hub can't take it just now");
    expect(err).not.toMatch(/try again/i);
    expect(b.querySelector('[data-act="retryOut"]')!.textContent).toBe("Retry send");
    expect(b.querySelector(".meta .time[data-ts]")!.textContent.trim().length).toBeGreaterThan(0);
    expect(b.querySelector(".meta .tick.tick-failed")!.getAttribute("aria-label")).toBe("Not delivered");
  });
});

describe("M-4524 item 15: code wrap toggle 「自動換行」 with pressed state", () => {
  const withCode = (fx: any) => {
    for (const id of ["room-weekly", "room-rd"]) {
      const room = fx.rooms.find((r: any) => r.id === id);
      const last = room.messages[room.messages.length - 1];
      room.messages.push({ ...last, id: `code-${id}`, at: last.at + 1000, text: `\`\`\`js\nconst line_${id.replace(/-/g, "_")} = 'abcdefghijklmnopqrstuvwxyz0123456789';\n\`\`\``, mentions: [] });
    }
  };

  it("shows 「自動換行」 in zh-TW, tracks aria-pressed on click, across rooms, and from Fleet toggleWrap", async () => {
    const { pg } = await mountHubRoom("room-weekly", { lang: "zh-TW", setup: withCode });
    await until(() => pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']"));

    const btn = () => pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']") as any;
    const thread = () => pg.root.querySelector(".hub-room-page .thread") as any;

    expect(btn().textContent).toBe("自動換行");
    expect(btn().getAttribute("aria-pressed")).toBe("false");
    expect(thread().classList.contains("wrap-code")).toBe(false);

    fire(btn(), "click");
    await settle(5);
    expect(btn().getAttribute("aria-pressed")).toBe("true");
    expect(thread().classList.contains("wrap-code")).toBe(true);

    // Another room opens with aria-pressed="true" already set.
    router.navigate("/ui/hub?room=room-rd");
    await until(() => (pg.root.querySelector(".hub-room-page .codeblock pre")?.textContent || "").includes("line_room_rd"));
    await settle(10);
    expect(thread().classList.contains("wrap-code")).toBe(true);
    expect(btn().getAttribute("aria-pressed")).toBe("true");

    // Toggling from Fleet chat syncs Hub's aria-pressed too.
    fleetPanel.toggleWrap();
    await settle(5);
    expect(btn().getAttribute("aria-pressed")).toBe("false");
    expect(thread().classList.contains("wrap-code")).toBe(false);
  });

  it("app.css styles the pressed wrap button", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    expect(css).toContain('.codeblock .cb-head [data-act="toggleWrap"][aria-pressed="true"]');
  });

  it("fleet-task-md code blocks set and toggle aria-pressed on Wrap", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    i18n.setLang("zh-TW", { store: false });
    const md = await import("/ui/js/fleet-task-md.js");
    await pg.mount(h("div", { class: "tl" }, h(md.MdBody, { body: md.commentHtml("```ts\nconst x = 1;\n```") })));
    await settle(5);
    const btn = pg.root.querySelector('.codeblock .cb-head [data-act="toggleWrap"]') as any;
    expect(btn.textContent).toBe("自動換行");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    fire(btn, "click");
    await settle(5);
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(pg.root.querySelector(".tl")!.classList.contains("wrap-code")).toBe(true);
    fire(btn, "click");
    await settle(5);
    expect(btn.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("M-4524 item 17: upload progress real bar and Cancel", () => {
  it("app.css gives .out-bar a 6px rounded track, indeterminate state at 0%, and .out-cancel layout", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    expect(css).toMatch(/\.out-bar\s*\{[^}]*height:\s*6px;[^}]*border-radius:\s*var\(--r-full\)/);
    expect(css).toContain('.out-file[data-state="uploading"][data-indeterminate="1"] .out-fill');
    expect(css).toContain(".out-cancel");
  });

  it("chat-thread progress() clears indeterminate when bytes move and hides Cancel once all files are done", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    i18n.setLang("en", { store: false });
    const { createThread } = await import("/assets/chat-thread.js") as any;
    const list = pg.document.createElement("div"), scroller = pg.document.createElement("div");
    scroller.append(list); pg.document.body.append(scroller);
    const cancelOutgoing = vi.fn();
    const files = [{ name: "deck.pdf", size: 100, url: null, loaded: 0, total: 100, state: "uploading" }];
    const row = { boot: "out", id: 1, role: "user", sender: "You", text: "", clientId: "c1", ts: new Date().toISOString(), outgoing: { state: "sending" }, files };
    const th = createThread(list, scroller, { t: i18n.t, tf: i18n.t, isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {}, cancelOutgoing });
    th.render([row]);
    const fileEl = list.querySelector(".out-file") as any;
    const cancelWrap = list.querySelector(".out-cancel") as any;
    expect(fileEl.dataset.indeterminate).toBe("1");
    expect(cancelWrap.hidden).toBe(false);
    // Order inside .out-file-info: name, pct, then bar.
    expect([...fileEl.querySelector(".out-file-info").children].map((el: any) => el.className)).toEqual(["out-name", "out-pct", "out-bar"]);

    files[0].loaded = 45;
    th.progress();
    expect(fileEl.dataset.indeterminate).toBeUndefined();
    expect(fileEl.querySelector(".out-bar").getAttribute("aria-valuenow")).toBe("45");
    expect(fileEl.querySelector(".out-pct").textContent).toBe("45%");
    expect(cancelWrap.hidden).toBe(false);

    files[0].loaded = 100;
    files[0].state = "done";
    th.progress();
    expect(cancelWrap.hidden).toBe(true);
    th.dispose();
  });

  it("Hub room: uploading bubble shows indeterminate 0% bar + Cancel; clicking Cancel aborts upload and never posts", async () => {
    const { pg, posts, uploads } = await mountHubRoom("room-weekly", { lang: "zh-TW", holdUploads: true });
    chooseFile(pg, "big-spec.png");
    await until(() => uploads.length === 1);
    await type(msgIn(pg), "請看附件");
    sendBtn(pg);
    await until(() => bubble(pg)?.querySelector('[data-act="cancelOut"]'));

    const b = bubble(pg);
    const fileRow = b.querySelector(".out-file");
    expect(fileRow.dataset.state).toBe("uploading");
    expect(fileRow.dataset.indeterminate).toBe("1");
    expect(fileRow.querySelector(".out-bar")!.getAttribute("aria-valuenow")).toBe("0");
    expect(fileRow.querySelector(".out-pct")!.textContent).toBe("0%");

    const cancelBtn = b.querySelector('[data-act="cancelOut"]');
    expect(cancelBtn.textContent).toBe("取消");
    expect(cancelBtn.getAttribute("aria-label")).toBe("取消上傳");

    fire(cancelBtn, "click");
    await settle(20);
    expect(uploads[0]!.aborted).toBe(true);
    expect(bubble(pg)).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it("Hub room: removing an uploading chip before Send also aborts its in-flight upload", async () => {
    const { pg, uploads } = await mountHubRoom("room-weekly", { lang: "zh-TW", holdUploads: true });
    chooseFile(pg, "draft-file.png");
    await until(() => uploads.length === 1 && pg.root.querySelector(".hub-pending-files .chip-x"));
    fire(pg.root.querySelector(".hub-pending-files .chip-x") as any, "click");
    await settle(10);
    expect(uploads[0]!.aborted).toBe(true);
    expect(pg.root.querySelector(".hub-pending-files .file-chip")).toBeNull();
  });

  it("hub-client upload XHR returns 'aborted' on caller signal abort, and 'unreachable' on unsolicited XHR onabort", async () => {
    let xhrAborted = false;
    class FakeXhr {
      upload: Record<string, any> = {};
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      send() {}
      abort() { xhrAborted = true; this.onabort?.(); }
    }
    const c = client.createHubWebClient();
    const ac = new AbortController();
    const p = c.upload("room-weekly", new File([new Uint8Array(100)], "a.bin"), {
      onProgress: () => {},
      xhr: FakeXhr as any,
      signal: ac.signal,
    });
    ac.abort();
    const r = await p;
    expect(xhrAborted).toBe(true);
    expect(r).toEqual({ ok: false, status: 0, code: "aborted" });

    // Unsolicited transport abort (signal.aborted === false) must route as unreachable failure, not caller abort.
    let rawXhr: any = null;
    class UnsolicitedAbortXhr {
      upload: Record<string, any> = {};
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      constructor() { rawXhr = this; }
      open() {}
      setRequestHeader() {}
      send() { queueMicrotask(() => this.onabort?.()); }
      abort() {}
    }
    const ac2 = new AbortController();
    const r2 = await c.upload("room-weekly", new File([new Uint8Array(100)], "b.bin"), {
      onProgress: () => {},
      xhr: UnsolicitedAbortXhr as any,
      signal: ac2.signal,
    });
    expect(ac2.signal.aborted).toBe(false);
    expect(rawXhr).not.toBeNull();
    expect(r2).toEqual({ ok: false, status: 0, code: "unreachable" });
  });

  it("unsolicited transport abort fails initial upload (chip removed + refusal) and retry upload (bubble failed)", async () => {
    const att = await import("/ui/js/hub-attachments.js") as any;
    let chips: any[] = [];
    const fakeClient = {
      upload: async (_r: string, _f: any, { signal }: any) => {
        expect(signal.aborted).toBe(false);
        return { ok: false, status: 0, code: "aborted" };
      },
    };
    const refusals = await att.uploadChosen(fakeClient, "room-weekly", [new File([new Uint8Array(16)], "drop.png", { type: "image/png" })], {
      current: () => chips,
      set: (next: any[]) => { chips = next; },
    });
    expect(chips).toEqual([]);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain("drop.png");

    // Retry upload hitting unsolicited abort also transitions the bubble to out-failed.
    const { pg, uploads } = await mountHubRoom("room-weekly", { lang: "en", holdUploads: true });
    chooseFile(pg, "retry-abort.png");
    await until(() => uploads.length === 1);
    await type(msgIn(pg), "retry abort check");
    sendBtn(pg);
    await until(() => bubble(pg)?.querySelector('[data-act="cancelOut"]'));
    uploads[0]!.finish("fail");
    await until(() => bubble(pg)?.classList.contains("out-failed"));

    // Next upload (Retry) rejects with AbortError without caller aborting signal.
    const origFetch = g.fetch;
    g.fetch = async (url: string, init?: any) => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, "");
      if (path === "/hub/v1/rooms/room-weekly/files" && init?.method === "POST") {
        expect(init?.signal?.aborted).toBe(false);
        const err = new Error("transport reset"); err.name = "AbortError";
        throw err;
      }
      return origFetch(url, init);
    };
    fire(bubble(pg).querySelector('[data-act="retryOut"]'), "click");
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect(bubble(pg).querySelector(".out-file")!.dataset.state).toBe("failed");
  });

  it("stall aborts superseded initial and retry uploads before a new attempt starts; Cancel aborts latest and never posts", async () => {
    const threadMod = await import("/ui/js/hub-room-thread.js") as any;
    const prevStall = threadMod.hubOutboxTiming.stallMs;
    threadMod.hubOutboxTiming.stallMs = 40;
    try {
      const { pg, posts, uploads } = await mountHubRoom("room-weekly", { lang: "en", holdUploads: true });
      chooseFile(pg, "stalled.png");
      await until(() => uploads.length === 1);
      await type(msgIn(pg), "stall check");
      sendBtn(pg);
      // Wait for initial upload (attempt 0) to stall and mark the bubble failed.
      await until(() => bubble(pg)?.classList.contains("out-failed"));
      expect(uploads[0]!.aborted).toBe(true);

      // Retry #1 (attempt 1): holds until stall, which must abort attempt 1 too.
      fire(bubble(pg).querySelector('[data-act="retryOut"]'), "click");
      await until(() => uploads.length === 2);
      await until(() => bubble(pg)?.classList.contains("out-failed"));
      expect(uploads[1]!.aborted).toBe(true);

      // Retry #2 (attempt 2): now click Cancel while attempt 2 is active.
      fire(bubble(pg).querySelector('[data-act="retryOut"]'), "click");
      await until(() => uploads.length === 3 && bubble(pg)?.querySelector('[data-act="cancelOut"]'));
      fire(bubble(pg).querySelector('[data-act="cancelOut"]'), "click");
      await settle(25);

      expect(uploads.map((u) => u.aborted)).toEqual([true, true, true]);
      expect(bubble(pg)).toBeNull();
      expect(posts).toHaveLength(0);
    } finally {
      threadMod.hubOutboxTiming.stallMs = prevStall;
    }
  });

  it("cancelling a multi-file upload aborts the active file and prevents queued files from starting", async () => {
    const { pg, posts, uploads } = await mountHubRoom("room-weekly", { lang: "en", holdUploads: true });
    const input = pg.root.querySelector('.hub-room-page input[type="file"]') as any;
    Object.defineProperty(input, "files", {
      value: [
        new File([new Uint8Array(1024)], "first.png", { type: "image/png" }),
        new File([new Uint8Array(1024)], "second.png", { type: "image/png" }),
      ],
      configurable: true,
    });
    fire(input, "change");
    await until(() => uploads.length === 1);
    await type(msgIn(pg), "two files");
    sendBtn(pg);
    await until(() => bubble(pg)?.querySelector('[data-act="cancelOut"]'));

    fire(bubble(pg).querySelector('[data-act="cancelOut"]'), "click");
    await settle(30);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.aborted).toBe(true);
    expect(bubble(pg)).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it("stale-tab safety: hub-room-thread imports abortUpload via namespace and panel-chat gates cancelOutgoing", () => {
    const threadSrc = readFileSync(join(process.cwd(), "src", "ui", "hub-room-thread.js"), "utf8");
    const namedImport = threadSrc.match(/import \{[^}]*\} from "\.\/hub-attachments\.js";/)?.[0] || "";
    expect(namedImport).not.toContain("abortUpload");
    expect(threadSrc).toContain('import * as hubAttachments from "./hub-attachments.js";');
    expect(threadSrc).toContain("hubAttachments.abortUpload?.(");
    const panelSrc = readFileSync(join(process.cwd(), "src", "ui", "panel-chat.js"), "utf8");
    expect(panelSrc).toContain('typeof store.cancelOutgoing === "function"');
  });

  it("forgetHubOutbox aborts in-flight composer chip and sending-bubble uploads on session boundary", async () => {
    const threadMod = await import("/ui/js/hub-room-thread.js") as any;
    const { pg, uploads } = await mountHubRoom("room-weekly", { lang: "en", holdUploads: true });
    // Upload 1: stays in a sending bubble.
    chooseFile(pg, "bubble-file.png");
    await until(() => uploads.length === 1);
    await type(msgIn(pg), "in-flight bubble");
    sendBtn(pg);
    await until(() => bubble(pg)?.querySelector('[data-act="cancelOut"]'));

    // Upload 2: stays as an uploading chip in the composer.
    chooseFile(pg, "draft-chip.png");
    await until(() => uploads.length === 2);

    threadMod.forgetHubOutbox();
    await settle(20);
    expect(uploads.map((u) => u.aborted)).toEqual([true, true]);
    expect(bubble(pg)).toBeNull();
    expect(pg.root.querySelector(".hub-pending-files .file-chip")).toBeNull();
  });

  it("Fleet chat-store: cancelOutgoing aborts XHR, drops bubble without posting or error toast, and lets next queued send proceed", async () => {
    const toasts: any[] = [];
    const sentBodies: any[] = [];
    const abortedXhrs: number[] = [];
    let xhrCount = 0;

    class FakeXhr {
      id = ++xhrCount;
      status = 200;
      responseText = JSON.stringify({ id: `f-${this.id}` });
      upload: Record<string, any> = {};
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      send() {
        // First upload stays in flight; second finishes at once.
        if (this.id > 1) queueMicrotask(() => this.onload?.());
      }
      abort() { abortedXhrs.push(this.id); this.onabort?.(); }
    }

    const s = chatStoreMod.createChatStore({
      t: i18n.t,
      tf: i18n.t,
      fetch: async (url: string, init?: any) => {
        if (url === "/ui/send") {
          const b = JSON.parse(init.body);
          sentBodies.push(b);
          return { ok: true, status: 200, json: async () => ({ sent: true, messageId: `m-${sentBodies.length}` }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
      XMLHttpRequest: FakeXhr as any,
      toast: (msg: string, ok?: boolean) => toasts.push({ msg, ok }),
    });

    s.addFiles("w", [new File([new Uint8Array(100)], "first.bin")]);
    s.setDraft("w", "first message");
    const first = s.send("w");
    await settle(5);

    // Queue a second plain message behind it.
    s.setDraft("w", "second message");
    const second = s.send("w");
    await settle(5);

    const firstId = s.state.outgoing.w[0].clientId;
    s.cancelOutgoing("w", firstId);
    await first;
    await second;
    await settle(5);

    expect(abortedXhrs).toEqual([1]);
    expect(toasts).toEqual([]);
    expect(sentBodies.map((b) => b.message)).toEqual(["second message"]);
    expect(s.state.outgoing.w.some((e: any) => e.clientId === firstId)).toBe(false);
  });
});
