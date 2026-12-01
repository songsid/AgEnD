/**
 * M-4027 and M-4037 (Prism's web scan, M-4013), both in the Hub room composer, on the real room page over the rooms fixture.
 *
 * M-4027: a post the Hub stored whose answer was lost, then 「重試傳送」, was stored twice: Retry restored the words but
 * sent a new idempotency key. Retrying the unchanged draft now sends the same key; a changed draft, or a new send after
 * a success, is a new post.
 *
 * M-4037: with the @ menu open, an IME's own keys picked a member: ArrowDown (moving the IME's candidates) moved the menu,
 * and a commit Enter reported as keyCode 229 with isComposing false picked the highlighted member. The IME owns its keys now.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(!!fn()).toBe(true); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
const realES = g.EventSource, realFetch = g.fetch;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; g.fetch = realFetch; });

/** The room page, with a fetch the test may intercept (`hook` sees each call first). */
async function roomPage(roomId: string, hook?: (url: string, init: any, fx: any) => Promise<any> | null) {
  const fx = createHubRoomsFixture();
  g.fetch = (url: string, init?: any) => (hook?.(url, init ?? {}, fx)) ?? fx.fetch(url, init);
  g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${roomId}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector(".hub-room-page .hub-room-composer"));
  const box = pg.root.querySelector(".hub-room-page #msgIn, .hub-room-page textarea") as any;
  return { pg, fx, box };
}
const type = async (box: any, text: string) => { box.value = text; box.selectionStart = text.length; fire(box, "input"); await settle(5); };

describe("M-4027: Retry of an unchanged draft reuses its key", () => {
  it("the first POST is stored but its answer is lost; Retry stores nothing new; a new send after it is a new post", async () => {
    const posts: any[] = [];
    let loseNext = true;
    const { pg, fx, box } = await roomPage("room-rd", (url, init, fx) => {
      if (init.method !== "POST" || !/\/hub\/v1\/rooms\/room-rd\/messages$/.test(url)) return null;
      posts.push(JSON.parse(init.body));
      if (!loseNext) return null;
      loseNext = false;
      return (async () => { await fx.fetch(url, init); throw new TypeError("Failed to fetch"); })();   // stored; answer lost
    });
    const stored = (text: string) => fx.rooms.find((r: any) => r.id === "room-rd")!.messages.filter((m: any) => m.text === text).length;
    await type(box, "Sample report is ready");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => pg.root.querySelector(".hub-room-page p.err button"));
    expect(stored("Sample report is ready")).toBe(1);
    expect(box.value).toBe("Sample report is ready");               // the words are back for Retry
    fire(pg.root.querySelector(".hub-room-page p.err button") as any, "click");
    await until(() => posts.length === 2 && !pg.root.querySelector(".hub-room-page p.err"));
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    expect(stored("Sample report is ready")).toBe(1);
    // An intentional new send of the same words is a new post.
    await type(box, "Sample report is ready");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => posts.length === 3);
    expect(posts[2].idempotencyKey).not.toBe(posts[0].idempotencyKey);
    await until(() => stored("Sample report is ready") === 2);
  });

  it("a draft changed after the failure is a different post: a new key", async () => {
    const posts: any[] = [];
    let loseNext = true;
    const { pg, box } = await roomPage("room-rd", (url, init, fx) => {
      if (init.method !== "POST" || !/\/hub\/v1\/rooms\/room-rd\/messages$/.test(url)) return null;
      posts.push(JSON.parse(init.body));
      if (!loseNext) return null;
      loseNext = false;
      return (async () => { await fx.fetch(url, init); throw new TypeError("Failed to fetch"); })();
    });
    await type(box, "First sample draft");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => pg.root.querySelector(".hub-room-page p.err button"));
    await type(box, "First sample draft, corrected");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey);
  });
});

describe("M-4027: files are part of the post a key stands for", () => {
  it("the same words with other files after a lost answer are a different post: a new key", async () => {
    const posts: any[] = [];
    let lose = 2, uploads = 0;
    const fileId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const json = (body: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
    const { pg, box } = await roomPage("room-rd", (url, init, fx) => {
      if (init.method !== "POST" && /\/hub\/v1\/rooms\/room-rd$/.test(url)) {           // the room takes files
        return (async () => { const r = await fx.fetch(url, init), b = await r.json(); b.room = { ...b.room, features: ["attachments-v1"] }; return json(b); })();
      }
      if (init.method === "POST" && /\/hub\/v1\/rooms\/room-rd\/files$/.test(url)) {
        const id = fileId(++uploads);
        return Promise.resolve(json({ file: { id, name: `sample-${uploads}.png`, size: 4, mime: "image/png", url: `/hub/v1/rooms/room-rd/files/${id}` } }));
      }
      if (init.method !== "POST" || !/\/hub\/v1\/rooms\/room-rd\/messages$/.test(url)) return null;
      posts.push(JSON.parse(init.body));
      if (lose <= 0) return null;
      lose--;
      return (async () => { await fx.fetch(url, init); throw new TypeError("Failed to fetch"); })();
    });
    const paste = (name: string) => fire(box, "paste", { clipboardData: { files: [new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" })], getData: () => "" } });
    paste("sample-a.png");
    await until(() => uploads === 1 && pg.root.querySelector(".hub-room-page .hub-room-composer [data-state=\"ready\"], .hub-room-page .pending-files .ready, .hub-room-page .file-chip"));
    await type(box, "Sample chart attached");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => pg.root.querySelector(".hub-room-page p.err button"));
    expect(posts[0].files).toEqual([fileId(1)]);
    paste("sample-b.png");                                         // another file joins the same words
    await until(() => uploads === 2);
    await settle(10);
    fire(pg.root.querySelector(".hub-room-page p.err button") as any, "click");
    await until(() => posts.length === 2);
    expect(posts[1].files).toEqual([fileId(1), fileId(2)]);
    expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey);
    // Prism #4676 (1): that answer is lost too; Retry repeats the second try's key with its files, never the first's.
    await until(() => pg.root.querySelector(".hub-room-page p.err button"));
    fire(pg.root.querySelector(".hub-room-page p.err button") as any, "click");
    await until(() => posts.length === 3);
    expect(posts.map((x) => x.idempotencyKey)).toEqual([posts[0].idempotencyKey, posts[1].idempotencyKey, posts[1].idempotencyKey]);
    expect(posts[2].files).toEqual([fileId(1), fileId(2)]);
  });
});

describe("M-4037: the @ menu leaves an IME's keys alone", () => {
  it("during composition ArrowDown and a 229 Enter do nothing to the menu; after it, Enter picks the intended member", async () => {
    const { pg, box } = await roomPage("room-weekly");
    await type(box, "@");
    const names = () => [...pg.root.querySelectorAll(".hub-room-page .cmd-palette .cmd-name")].map((x: any) => x.textContent.trim());
    const chosen = () => (pg.root.querySelector(".hub-room-page .cmd-palette li[aria-selected=\"true\"] .cmd-name") as any)?.textContent.trim();
    expect(names().slice(0, 2)).toEqual(["@All agents", "@Room assistant"]);
    expect(chosen()).toBe("@All agents");
    fire(box, "compositionstart"); await settle(3);
    // The IME moves its own candidate list…
    fire(box, "keydown", { key: "ArrowDown", isComposing: true, keyCode: 229 }); await settle(3);
    expect(chosen()).toBe("@All agents");
    // …and commits with an Enter some engines report as keyCode 229, isComposing already false.
    const commit = fire(box, "keydown", { key: "Enter", isComposing: false, keyCode: 229 }); await settle(3);
    expect(commit.defaultPrevented).toBe(false);
    expect(box.value).toBe("@");
    expect(chosen()).toBe("@All agents");
    fire(box, "compositionend"); await settle(3);
    // Now the menu's own keys: down to the room assistant, Enter picks it.
    fire(box, "keydown", { key: "ArrowDown" }); await settle(3);
    expect(chosen()).toBe("@Room assistant");
    fire(box, "keydown", { key: "Enter" }); await settle(5);
    expect(box.value).toBe("@Room assistant ");
  });
});

describe("Prism #4676: mixed versions and a stream that was faster than the answer", () => {
  it("(2) the room page imports nothing new from the composer, so it still links against an older composer a tab kept", async () => {
    const { readFileSync } = await import("node:fs");
    const thread = readFileSync("src/ui/hub-room-thread.js", "utf8");
    const imports = [...thread.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/hub-room-composer\.js"/g)].map((m) => m[1]!.split(",").map((x) => x.trim()).filter(Boolean));
    // The exports every released composer has had since rooms shipped: the page may import only these.
    expect(imports.flat()).toEqual(["RoomComposer"]);
    expect(thread).not.toMatch(/import\([^)]*hub-room-composer/);   // not lazily either
  });

  it("(3) the stream delivered the first try, its answer was lost: Retry draws no second copy while it waits", async () => {
    let release!: () => void;
    let n = 0;
    const { pg, fx, box } = await roomPage("room-rd", (url, init, fx) => {
      if (init.method !== "POST" || !/\/hub\/v1\/rooms\/room-rd\/messages$/.test(url)) return null;
      n++;
      if (n === 1) return (async () => { await fx.fetch(url, init); throw new TypeError("Failed to fetch"); })();   // stored and streamed; answer lost
      return (async () => { await new Promise<void>((done) => { release = done; }); return fx.fetch(url, init); })();
    });
    const shown = () => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")].filter((m: any) => m.textContent.includes("Sample status line")).length;
    await type(box, "Sample status line");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => pg.root.querySelector(".hub-room-page p.err button"));
    await until(() => shown() === 1);                                 // the stream's copy of the stored post
    fire(pg.root.querySelector(".hub-room-page p.err button") as any, "click");
    await until(() => n === 2);
    for (let i = 0; i < 10; i++) { await settle(3); expect(shown()).toBe(1); }   // while the retry is out
    release();
    await until(() => !pg.root.querySelector(".hub-room-page p.err"));
    expect(shown()).toBe(1);
    expect(fx.rooms.find((r: any) => r.id === "room-rd")!.messages.filter((m: any) => m.text === "Sample status line")).toHaveLength(1);
  });
});
