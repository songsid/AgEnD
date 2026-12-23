/**
 * M-4396 (Hub chat H3): a Hub message shows at once as the Fleet chat's sending bubble, and a failed one offers Retry,
 * Put back and Delete — in a group room and in a one-to-one chat, on the real room page over the rooms fixture.
 *
 * - Put back brings the words, the mention (as a mention: the same post's mentions when sent again), the reply target
 *   and the file back into the box; the bubble goes.
 * - Delete drops the bubble; nothing is posted.
 * - Retry is the same post (its key), so a post is never stored twice.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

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

const FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
/**
 * A room page whose message posts fail `fail` times (refused, never stored), then go through; files are taken.
 * `holdUploads`: each upload waits for releaseUploads() (all) or releaseUpload(i, "ok" | "refuse") (the i-th asked).
 * `lostOnce`: the first post waits for releasePost(), is stored by the Hub, and its answer is lost (the network fails).
 * `quietOnce`: the first post waits for releasePost(), then succeeds with no stream event and nothing in the room's
 * reads (the Hub's answer is the only word of it). `hangOnce`: the first post never answers. `lostQuietOnce`: the first
 * post is stored by the Hub with no stream event (yet), and its answer is lost. Each upload answers its own file id.
 */
async function roomPage(roomId: string, fail = 1, { holdUploads = false, lostOnce = false, quietOnce = false, hangOnce = false, lostQuietOnce = false } = {}) {
  const fx = createHubRoomsFixture(), posts: any[] = [], heldUploads: Array<{ go: (how: string) => void; done: boolean }> = [];
  let left = fail, lost = lostOnce, quiet = quietOnce, hang = hangOnce, lostQuiet = lostQuietOnce, heldPost: (() => void) | null = null, uploaded = 0;
  const json = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) });
  g.fetch = async (url: string, init?: any) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    if (path === `/hub/v1/rooms/${roomId}/files` && init?.method === "POST") {
      if (holdUploads) {
        const how = await new Promise<string>((r) => heldUploads.push({ go: r, done: false }));
        if (how === "refuse") return json(413, { error: "too-large", code: "too-large" });
      }
      const fileId = uploaded++ ? `aaaaaaaa-0000-4000-8000-0000000000e${uploaded}` : FILE_ID;
      return json(200, { file: { id: fileId, name: "plan.png", size: 1024, mime: "image/png", url: `/hub/v1/rooms/${roomId}/files/${fileId}` } });
    }
    if (path === `/hub/v1/rooms/${roomId}/messages` && init?.method === "POST") {
      posts.push(JSON.parse(init.body));
      if (lost) { lost = false; await new Promise<void>((r) => { heldPost = r; }); await fx.fetch(url, init); throw new TypeError("Failed to fetch"); }
      if (hang) { hang = false; return new Promise(() => {}); }
      if (lostQuiet) {
        lostQuiet = false; const b = JSON.parse(init.body), room = fx.rooms.find((r: any) => r.id === roomId)!;
        const mine = room.messages.find((m: any) => m.author?.id === FIXTURE_ME.id)!;
        room.messages.push({ ...mine, id: "msg-lost-quiet", at: Date.now(), text: b.text, mentions: [], idempotencyKey: b.idempotencyKey,
          files: (b.files || []).map((id: string) => ({ id, name: `${id}.png`, size: 1024, mime: "image/png", url: `/hub/v1/rooms/${roomId}/files/${id}` })) });
        throw new TypeError("Failed to fetch");
      }
      if (quiet) {
        quiet = false; await new Promise<void>((r) => { heldPost = r; });
        const b = JSON.parse(init.body);
        return json(200, { message: { id: "msg-quiet-1", roomId, at: Date.now(), author: { kind: "person", id: FIXTURE_ME.id, name: FIXTURE_ME.name }, text: b.text, mentions: [], idempotencyKey: b.idempotencyKey } });
      }
      if (left > 0) { left--; return json(503, { error: "busy", code: "busy" }); }
    }
    const res: any = await fx.fetch(url, init);
    if (path === `/hub/v1/rooms/${roomId}` && (!init?.method || init.method === "GET")) { const body = await res.json(); return json(res.status, { ...body, room: { ...body.room, features: ["attachments-v1"] } }); }
    return res;
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${roomId}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector(".hub-room-page #msgIn"));
  const box = pg.root.querySelector(".hub-room-page #msgIn") as any;
  const go = (u: { go: (how: string) => void; done: boolean }, how: string) => { if (!u.done) { u.done = true; u.go(how); } };
  return { pg, fx, posts, box, releaseUploads: () => { for (const u of heldUploads) go(u, "ok"); }, releaseUpload: (i: number, how = "ok") => go(heldUploads[i]!, how),
    uploadsAsked: () => heldUploads.length, releasePost: () => { const r = heldPost; heldPost = null; r?.(); } };
}
const msgIn = (pg: AppPage) => pg.root.querySelector(".hub-room-page #msgIn") as any;
const openRoom = async (pg: AppPage, roomId: string) => {
  router.navigate(`/ui/hub?room=${roomId}`);
  await until(() => pg.root.querySelector(`.hub-room-page`) && msgIn(pg));
  await settle(20);
};
const type = async (box: any, text: string) => { box.value = text; box.selectionStart = text.length; fire(box, "input"); await settle(5); };
const sendBtn = (pg: AppPage) => fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
const bubble = (pg: AppPage) => pg.root.querySelector(".hub-room-page .thread .msg.out") as any;
const act = (pg: AppPage, a: string) => fire(bubble(pg).querySelector(`[data-act="${a}"]`), "click");
const chips = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-room-page .hub-pending-files .file-chip")].map((c: any) => c.getAttribute("data-state"));
const choose = (pg: AppPage, n = 1, type = "image/png") => {
  const input = pg.root.querySelector('.hub-room-page input[type="file"]') as any;
  Object.defineProperty(input, "files", { value: Array.from({ length: n }, (_, i) => new File([new Uint8Array(1024)], `plan-${i}.${type === "image/png" ? "png" : "bin"}`, { type })), configurable: true });
  fire(input, "change");
};
const attach = async (pg: AppPage, n = 1) => { choose(pg, n); await until(() => chips(pg).length >= n && chips(pg).every((c) => c === "ready")); };

describe("M-4396: the Hub's sending bubble", () => {
  it("group room: a failed send keeps its bubble with Retry, Put back and Delete, and the box is free at once", async () => {
    const { pg, posts, box } = await roomPage("room-weekly");
    await type(box, "Agenda for Thursday");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect(box.value).toBe("");
    expect([...bubble(pg).querySelectorAll(".out-actions button")].map((b: any) => b.getAttribute("data-act"))).toEqual(["retryOut", "putBackOut", "deleteOut"]);
    expect(bubble(pg).textContent).toContain("Agenda for Thursday");
    expect(posts).toHaveLength(1);
    // The bubble says why once: "Not sent: " is its own, not doubled by the composer's refusal words.
    const why = bubble(pg).querySelector(".out-error")!.textContent;
    expect(why).toMatch(/^Not sent: \S/);
    expect(why.match(/Not sent:/g)).toHaveLength(1);
  });

  it("zh-TW: a refused bubble says 沒有送出 once", async () => {
    const { pg, box } = await roomPage("room-weekly");
    i18n.setLang("zh-TW", { store: false }); await settle(20);
    await type(box, "週四議程");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    const why = bubble(pg).querySelector(".out-error")!.textContent;
    expect(why.match(/沒有送出：/g)).toHaveLength(1);
    expect(why).not.toMatch(/沒有送出：沒有送出/);
  });

  it("Retry is the same post: the same key, stored once, and the Hub's copy replaces the bubble", async () => {
    const { pg, fx, posts, box } = await roomPage("room-weekly");
    await type(box, "Retry me once");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    act(pg, "retryOut");
    await until(() => posts.length === 2 && !bubble(pg));
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "Retry me once")).toHaveLength(1);
  });

  it("Put back: the words, the mention, the reply and the file come back to the box; sent unchanged it is the same post with the same mentions", async () => {
    const { pg, posts, box } = await roomPage("room-weekly");
    // A reply to the room's last message, a picked mention, a file.
    const target = [...pg.root.querySelectorAll(".hub-room-page .thread .msg[data-key]")].filter((m: any) => !m.classList.contains("status-line")).pop() as any;
    fire(target, "contextmenu"); await settle(10);
    const replyItem = [...pg.root.querySelectorAll("[role=menu] button, [role=menuitem]")].find((b: any) => /^Reply/.test(b.textContent.trim())) as any;
    if (replyItem) { fire(replyItem, "click"); await settle(10); }
    const replying = () => !!pg.root.querySelector(".hub-room-page .reply-bar, .hub-room-page .composer-reply");
    await type(box, "@");
    fire(box, "keydown", { key: "ArrowDown" }); await settle(3);
    fire(box, "keydown", { key: "Enter" }); await settle(5);
    expect(box.value).toBe("@Room assistant ");
    await type(box, "@Room assistant please summarise");
    await attach(pg);
    const hadReply = replying();
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect(chips(pg)).toEqual([]);
    expect(posts[0].files).toEqual([FILE_ID]);
    act(pg, "putBackOut");
    await until(() => box.value === "@Room assistant please summarise" && !bubble(pg));
    expect(chips(pg)).toEqual(["ready"]);
    if (hadReply) expect(replying()).toBe(true);
    sendBtn(pg);
    await until(() => posts.length === 2);
    expect(posts[1].mentions).toEqual(posts[0].mentions);
    expect(posts[1].mentions.length).toBeGreaterThan(0);
    expect(posts[1].files).toEqual([FILE_ID]);
    expect(posts[1].replyTo).toEqual(posts[0].replyTo);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);   // unchanged: the same post
  });

  it("Delete drops the bubble; nothing more is posted", async () => {
    const { pg, posts, box } = await roomPage("room-weekly");
    await type(box, "Never mind");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    act(pg, "deleteOut");
    await until(() => !bubble(pg));
    for (let i = 0; i < 10; i++) await settle(3);
    expect(posts).toHaveLength(1);
    expect(box.value).toBe("");
  });

  it("one-to-one chat: the same bubble — Sending at once, failed with its buttons, Retry stores it once", async () => {
    const { pg, fx, posts, box } = await roomPage("room-helper");
    await type(box, "One more question");
    sendBtn(pg);
    await until(() => bubble(pg));
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect([...bubble(pg).querySelectorAll(".out-actions button")]).toHaveLength(3);
    act(pg, "retryOut");
    await until(() => posts.length === 2 && !bubble(pg));
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    expect(fx.rooms.find((r: any) => r.id === "room-helper")!.messages.filter((m: any) => m.text === "One more question")).toHaveLength(1);
  });

  // ── Prism on #5159 ───────────────────────────────────────────────────────────────────────────────────────────────
  it("a failed bubble outlives leaving the room: back in it, the bubble, its file and its buttons are there; Put back brings the file back", async () => {
    const { pg, posts } = await roomPage("room-weekly");
    await attach(pg);
    await type(msgIn(pg), "With the plan");
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    await openRoom(pg, "room-rd");
    expect(bubble(pg)).toBeNull();                                      // another room's thread: not this send's
    await openRoom(pg, "room-weekly");
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect(bubble(pg).querySelectorAll(".out-file")).toHaveLength(1);
    act(pg, "putBackOut");
    await until(() => !bubble(pg));
    expect(chips(pg)).toEqual(["ready"]);
    expect(msgIn(pg).value).toBe("With the plan");
    expect(posts).toHaveLength(1);
  });

  it("posts go out in the order sent: a first send held by its upload, then a words-only send — the box free for both, the second waits", async () => {
    const { pg, posts, releaseUploads } = await roomPage("room-weekly", 0, { holdUploads: true });
    choose(pg);
    await until(() => chips(pg).includes("uploading"));
    await type(msgIn(pg), "First, with a file");
    sendBtn(pg);
    await until(() => bubble(pg));
    expect(msgIn(pg).value).toBe("");
    await type(msgIn(pg), "Second, words only");
    sendBtn(pg);
    await settle(60);
    expect(posts).toHaveLength(0);                                      // the second waits for the first's post
    releaseUploads();
    await until(() => posts.length === 2);
    expect(posts.map((x) => x.text)).toEqual(["First, with a file", "Second, words only"]);
    expect(posts[0].files).toEqual([FILE_ID]);
  });

  it("Put back into a full box keeps the bubble and its file (a file-only send); the box says why", async () => {
    const { pg, posts } = await roomPage("room-weekly");
    await attach(pg);
    sendBtn(pg);                                                        // the file alone
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    await attach(pg, 10);                                               // the box full again
    act(pg, "putBackOut");
    await settle(20);
    expect(bubble(pg)?.classList.contains("out-failed")).toBe(true);
    expect(bubble(pg).querySelectorAll(".out-file")).toHaveLength(1);
    expect(chips(pg)).toHaveLength(10);
    expect(pg.root.querySelector(".hub-room-page p.note[role=alert]")?.textContent).toContain("At most 10 files");
    expect(posts).toHaveLength(1);
  });

  it("stored with its file, its answer lost, the room left meanwhile: opened again, the Hub's copy stands — no bubble, no second post", async () => {
    const { pg, fx, posts, releasePost } = await roomPage("room-weekly", 0, { lostOnce: true });
    await attach(pg);
    await type(msgIn(pg), "Stored, answer lost");
    sendBtn(pg);
    await until(() => posts.length === 1);
    await openRoom(pg, "room-rd");
    releasePost(); await settle(40);                                    // stored by the Hub; the answer never came
    await openRoom(pg, "room-weekly");
    await until(() => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")].some((m: any) => m.textContent.includes("Stored, answer lost") && !m.classList.contains("out")));
    expect(bubble(pg)).toBeNull();
    expect(msgIn(pg).value).toBe("");
    await settle(40);
    expect(posts).toHaveLength(1);
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "Stored, answer lost")).toHaveLength(1);
  });

  it("a picture sent while it uploads: its local preview is released once its bubble gives way", async () => {
    const made: string[] = [], freed: string[] = [];
    const real = { create: g.URL.createObjectURL, revoke: g.URL.revokeObjectURL };
    g.URL.createObjectURL = () => { const u = `blob:preview-${made.length}`; made.push(u); return u; };
    g.URL.revokeObjectURL = (u: string) => { freed.push(u); };
    try {
      const { pg, releaseUploads } = await roomPage("room-weekly", 0, { holdUploads: true });
      choose(pg);
      await until(() => chips(pg).includes("uploading"));
      await type(msgIn(pg), "A picture");
      sendBtn(pg);
      await until(() => made.length === 1);                             // the bubble draws it from the file itself
      expect(freed).toEqual([]);
      releaseUploads();
      await until(() => !bubble(pg));
      expect(freed).toEqual(made);
    } finally { g.URL.createObjectURL = real.create; g.URL.revokeObjectURL = real.revoke; }
  });

  it.each([["image/png", 1], ["image/jpeg", 1], ["image/gif", 1], ["image/webp", 1], ["image/svg+xml", 0], ["image/bmp", 0], ["image/avif", 0], ["image/x-icon", 0], ["image/tiff", 0], ["image/heic", 0]])(
    "#5845: %s sent while it uploads is drawn from the file itself %i time(s): only the types the Hub shows as pictures", async (type_, count) => {
    const made: string[] = [], real = g.URL.createObjectURL;
    g.URL.createObjectURL = () => { const u = `blob:preview-${made.length}`; made.push(u); return u; };
    try {
      const { pg, releaseUploads } = await roomPage("room-weekly", 0, { holdUploads: true });
      choose(pg, 1, type_);
      await until(() => chips(pg).includes("uploading"));
      await type(msgIn(pg), "A file");
      sendBtn(pg);
      await until(() => !!bubble(pg));
      expect(made).toHaveLength(count); expect(bubble(pg).innerHTML.includes("blob:")).toBe(count === 1);
      releaseUploads();
      await until(() => !bubble(pg));
    } finally { g.URL.createObjectURL = real; }
  });

  it("a session boundary drops the room's sends: one still uploading never posts, and its bubble goes", async () => {
    const { pg, posts, releaseUploads } = await roomPage("room-weekly", 0, { holdUploads: true });
    choose(pg);
    await until(() => chips(pg).includes("uploading"));
    await type(msgIn(pg), "Sent just before signing out");
    sendBtn(pg);
    await until(() => bubble(pg));
    (await import("/ui/js/hub-room-thread.js" as string)).forgetHubOutbox();   // the session boundary's own step (below)
    await openRoom(pg, "room-rd"); await openRoom(pg, "room-weekly");   // the room again
    releaseUploads(); await settle(80);
    expect(posts).toHaveLength(0);
    expect(bubble(pg)).toBeNull();
  });

  it("the session boundary forgets the room outboxes beside the drafts (panel-hub.js, through the module namespace)", () => {
    const src = readFileSync(new URL("../src/ui/panel-hub.js", import.meta.url), "utf8");
    expect(src).toContain('import * as hubComposer from "./hub-room-composer.js";');
    expect(src).toContain('import * as hubRoomThread from "./hub-room-thread.js";');
    // (#5163 sync: the drafts go through hubDraftsSessionChanged, with forgetHubDrafts as the older composer's fallback; the
    // outboxes are forgotten in that same branch.)
    const branch = /was\.login !== next\.login \|\| was\.csrf !== next\.csrf\)\) \{([\s\S]*?)\n  \}/.exec(src)?.[1] ?? "";
    expect(branch).toContain("hubComposer.hubDraftsSessionChanged(");
    expect(branch).toContain("else hubComposer.forgetHubDrafts?.();");
    expect(branch).toContain("hubRoomThread.forgetHubOutbox?.();");
  });

  // ── Prism on #5159, round 2 ──────────────────────────────────────────────────────────────────────────────────────
  const bubbles = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-room-page .thread .msg.out")] as any[];
  it("bubbles kept across leaving the room and new ones stay apart: each its own row and its own buttons", async () => {
    const { pg, posts } = await roomPage("room-weekly", 2);
    await type(msgIn(pg), "First, refused"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    await openRoom(pg, "room-rd"); await openRoom(pg, "room-weekly");
    await type(msgIn(pg), "Second, refused"); sendBtn(pg);
    await until(() => bubbles(pg).length === 2 && bubbles(pg).every((b) => b.classList.contains("out-failed")));
    const ids = bubbles(pg).map((b) => b.getAttribute("data-out"));
    expect(new Set(ids).size).toBe(2);
    fire(bubbles(pg)[0].querySelector('[data-act="deleteOut"]'), "click");   // the first goes; the second is untouched
    await until(() => bubbles(pg).length === 1);
    expect(bubbles(pg)[0].textContent).toContain("Second, refused");
    fire(bubbles(pg)[0].querySelector('[data-act="retryOut"]'), "click");
    await until(() => bubbles(pg).length === 0);
    expect(posts.map((x) => x.text)).toEqual(["First, refused", "Second, refused", "Second, refused"]);
  });

  it("the post order holds when a send in the middle ends early: A held by its upload, B's upload refused, C waits for A", async () => {
    const { pg, posts, releaseUpload, uploadsAsked } = await roomPage("room-weekly", 0, { holdUploads: true });
    choose(pg); await until(() => uploadsAsked() === 1);
    await type(msgIn(pg), "A, with a file"); sendBtn(pg);
    choose(pg); await until(() => uploadsAsked() === 2);
    await type(msgIn(pg), "B, with a file"); sendBtn(pg);
    await type(msgIn(pg), "C, words only"); sendBtn(pg);
    await until(() => bubbles(pg).length === 3);
    releaseUpload(1, "refuse");                                         // B ends early, before A
    await until(() => bubbles(pg).some((b) => b.classList.contains("out-failed")));
    await settle(80);
    expect(posts).toHaveLength(0);                                      // C still waits for A
    releaseUpload(0);
    await until(() => posts.length === 2);
    expect(posts.map((x) => x.text)).toEqual(["A, with a file", "C, words only"]);
  });

  it("a session renewed while the room is open: a send after it is taken, shown and posted (never dropped as acknowledged)", async () => {
    const { pg, fx, posts } = await roomPage("room-weekly", 0);
    (await import("/ui/js/hub-room-thread.js" as string)).forgetHubOutbox();   // what panel-hub.js does on a new csrf, same login
    await type(msgIn(pg), "After the renewal"); sendBtn(pg);
    await until(() => posts.length === 1);
    await until(() => bubbles(pg).length === 0);
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "After the renewal")).toHaveLength(1);
  });

  it("a post answered after the room was left and opened again, with no stream event: the room open now shows it", async () => {
    const { pg, posts, releasePost } = await roomPage("room-weekly", 0, { quietOnce: true });
    await type(msgIn(pg), "Answered while away"); sendBtn(pg);
    await until(() => posts.length === 1);
    await openRoom(pg, "room-rd"); await openRoom(pg, "room-weekly");   // the new store reads the room before the post is stored
    await until(() => bubble(pg));
    releasePost();
    await until(() => bubbles(pg).length === 0);
    expect([...pg.root.querySelectorAll(".hub-room-page .thread .msg")].some((m: any) => m.textContent.includes("Answered while away") && !m.classList.contains("out"))).toBe(true);
  });

  it("another person's row with my bubble's key is not my send: the bubble stays; both posts are drawn", async () => {
    const { pg, fx, posts } = await roomPage("room-weekly", 1);
    await type(msgIn(pg), "My own words"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    const key = posts[0].idempotencyKey, room = fx.rooms.find((r: any) => r.id === "room-weekly")!;
    const other = room.messages.find((m: any) => m.author?.kind === "person" && m.author.id !== FIXTURE_ME.id)!;
    room.messages.push({ ...other, id: "msg-other-same-key", at: Date.now(), text: "Someone else's words", idempotencyKey: key, mentions: [] });
    await openRoom(pg, "room-rd"); await openRoom(pg, "room-weekly");
    await until(() => pg.root.textContent.includes("Someone else's words"));
    expect(bubble(pg)?.classList.contains("out-failed")).toBe(true);    // not confirmed by another author's row
    const mine = room.messages.find((m: any) => m.author?.id === FIXTURE_ME.id)!;
    room.messages.push({ ...mine, id: "msg-mine-same-key", at: Date.now() + 1, text: "My own words", idempotencyKey: key, mentions: [] });
    await openRoom(pg, "room-rd"); await openRoom(pg, "room-weekly");
    await until(() => !bubble(pg));                                     // my own row with the key: confirmed
    const texts = [...pg.root.querySelectorAll(".hub-room-page .thread .msg")].map((m: any) => m.textContent);
    expect(texts.some((t) => t.includes("Someone else's words"))).toBe(true);
    expect(texts.some((t) => t.includes("My own words"))).toBe(true);
  });

  // ── Prism on #5159, round 3 ──────────────────────────────────────────────────────────────────────────────────────
  async function withTiming<T>(postMs: number, stallMs: number, fn: () => Promise<T>) {
    const thread = await import("/ui/js/hub-room-thread.js" as string), was = { ...thread.hubOutboxTiming };
    Object.assign(thread.hubOutboxTiming, { postMs, stallMs });
    try { return await fn(); } finally { Object.assign(thread.hubOutboxTiming, was); }
  }
  it("a post with no answer fails in time with its key kept (Retry is the same post), and the next send goes on", async () => {
    await withTiming(300, 60_000, async () => {
      const { pg, posts } = await roomPage("room-weekly", 0, { hangOnce: true });
      await type(msgIn(pg), "Never answered"); sendBtn(pg);
      await until(() => posts.length === 1);
      await type(msgIn(pg), "Ready next"); sendBtn(pg);
      await until(() => posts.length === 2, 400);
      expect(posts[1].text).toBe("Ready next");
      await until(() => bubbles(pg).length === 1 && bubbles(pg)[0].classList.contains("out-failed"));
      fire(bubbles(pg)[0].querySelector('[data-act="retryOut"]'), "click");
      await until(() => posts.length === 3);
      expect(posts[2].idempotencyKey).toBe(posts[0].idempotencyKey);
      expect(posts[2].text).toBe("Never answered");
      await until(() => bubbles(pg).length === 0);
    });
  });

  it("an upload with no progress fails in time (cut off), and the next send goes on", async () => {
    await withTiming(60_000, 300, async () => {
      const { pg, posts } = await roomPage("room-weekly", 0, { holdUploads: true });
      choose(pg); await until(() => chips(pg).includes("uploading"));
      await type(msgIn(pg), "Stuck file"); sendBtn(pg);
      await type(msgIn(pg), "Ready next"); sendBtn(pg);
      await until(() => posts.length === 1, 400);
      expect(posts[0].text).toBe("Ready next");
      await until(() => bubbles(pg).length === 1 && bubbles(pg)[0].classList.contains("out-failed"));
      expect(bubbles(pg)[0].textContent).toContain("cut off");
    });
  });

  it("stored with its file but the answer lost; put back; the row arrives; a new file and the same words: a new post with its own key", async () => {
    const { pg, fx, posts } = await roomPage("room-weekly", 0, { lostQuietOnce: true });
    await attach(pg);
    await type(msgIn(pg), "Same words"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));    // stored by the Hub, but nothing said so yet
    act(pg, "putBackOut");
    await until(() => !bubble(pg) && chips(pg).length === 1);
    fire(pg.root.querySelector(".hub-room-page .hub-pending-files .file-chip .chip-x") as any, "click");
    await until(() => chips(pg).length === 0);
    await attach(pg);                                                   // another file, the same words
    const stored = fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.find((m: any) => m.id === "msg-lost-quiet")!;
    fx.emit("message.added", { roomId: "room-weekly", message: stored });   // the stored row arrives now
    await until(() => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")].some((m: any) => m.textContent.includes("Same words") && !m.classList.contains("out")));
    sendBtn(pg);
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey);
    expect(posts[1].files).toHaveLength(1);
    expect(posts[1].files[0]).not.toBe(posts[0].files[0]);
    await until(() => bubbles(pg).length === 0);
    const rows = fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "Same words");
    expect(rows).toHaveLength(2);
    expect([...pg.root.querySelectorAll(".hub-room-page .thread .msg")].filter((m: any) => m.textContent.includes("Same words")).length).toBe(2);
  });

  // ── Prism on #5159, round 4 ──────────────────────────────────────────────────────────────────────────────────────
  it("a stalled upload's late answer after its replacement changes nothing: Retry posts the replacement's file under its key", async () => {
    await withTiming(60_000, 300, async () => {
      const { pg, posts, releaseUpload, uploadsAsked } = await roomPage("room-weekly", 1, { holdUploads: true });
      choose(pg); await until(() => uploadsAsked() === 1);
      await type(msgIn(pg), "Replaced upload"); sendBtn(pg);
      await until(() => bubble(pg)?.classList.contains("out-failed"));  // the first upload stalled: cut off
      act(pg, "retryOut");                                              // uploads it again (attempt 1)
      await until(() => uploadsAsked() === 2);
      releaseUpload(1);                                                 // the replacement lands; its post is refused once
      await until(() => posts.length === 1);
      await until(() => bubble(pg)?.classList.contains("out-failed"));
      releaseUpload(0); await settle(60);                               // the first upload answers late, with another file
      act(pg, "retryOut");
      await until(() => posts.length === 2);
      expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
      expect(posts[1].files).toEqual(posts[0].files);
      await until(() => !bubble(pg));
    });
  });

  it("a post answered after its deadline, with no stream event: the late answer settles it — drawn, the bubble gone", async () => {
    await withTiming(300, 60_000, async () => {
      const { pg, posts, releasePost } = await roomPage("room-weekly", 0, { quietOnce: true });
      await type(msgIn(pg), "Answered late"); sendBtn(pg);
      await until(() => posts.length === 1);
      await until(() => bubble(pg)?.classList.contains("out-failed"));  // past the deadline: unanswered
      releasePost();                                                    // the Hub's answer: stored
      await until(() => !bubble(pg));
      expect([...pg.root.querySelectorAll(".hub-room-page .thread .msg")].some((m: any) => m.textContent.includes("Answered late") && !m.classList.contains("out"))).toBe(true);
      expect(posts).toHaveLength(1);
    });
  });

  it("the changed-file case with the key's record gone (the bounded map let it go): a new key, a second post, the first kept", async () => {
    const thread = await import("/ui/js/hub-room-thread.js" as string);
    const { pg, fx, posts } = await roomPage("room-weekly", 0, { lostQuietOnce: true });
    await attach(pg);
    await type(msgIn(pg), "Same words"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    act(pg, "putBackOut");
    await until(() => !bubble(pg) && chips(pg).length === 1);
    fire(pg.root.querySelector(".hub-room-page .hub-pending-files .file-chip .chip-x") as any, "click");
    await until(() => chips(pg).length === 0);
    await attach(pg);
    thread.forgetHubPostKeys();                                         // as after 500 later sends
    const stored = fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.find((m: any) => m.id === "msg-lost-quiet")!;
    fx.emit("message.added", { roomId: "room-weekly", message: stored });
    await until(() => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")].some((m: any) => m.textContent.includes("Same words") && !m.classList.contains("out")));
    sendBtn(pg);
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey);
    expect(posts[1].files[0]).not.toBe(posts[0].files[0]);
    await until(() => bubbles(pg).length === 0);
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "Same words")).toHaveLength(2);
  });

  it("a stalled upload answering while its replacement is still uploading is ignored: the post waits for the replacement's file", async () => {
    await withTiming(60_000, 300, async () => {
      const { pg, posts, releaseUpload, uploadsAsked } = await roomPage("room-weekly", 0, { holdUploads: true });
      choose(pg); await until(() => uploadsAsked() === 1);
      await type(msgIn(pg), "Fenced upload"); sendBtn(pg);
      await until(() => bubble(pg)?.classList.contains("out-failed"));
      (await import("/ui/js/hub-room-thread.js" as string)).hubOutboxTiming.stallMs = 60_000;   // the replacement may take its time
      act(pg, "retryOut");
      await until(() => uploadsAsked() === 2);
      releaseUpload(0);                                                 // the stalled attempt answers first: not this file's
      await new Promise((r) => setTimeout(r, 500));                     // past the bubble's next looks at its files
      expect(posts).toHaveLength(0);
      releaseUpload(1);
      await until(() => posts.length === 1);
      expect(posts[0].files).toEqual(["aaaaaaaa-0000-4000-8000-0000000000e2"]);   // the replacement's (answered second)
      await until(() => !bubble(pg));
    });
  });

  it("the changed-file case with the key's record gone and no row of it in the room yet: still a new key and a second post", async () => {
    const thread = await import("/ui/js/hub-room-thread.js" as string);
    const { pg, fx, posts } = await roomPage("room-weekly", 0, { lostQuietOnce: true });
    await attach(pg);
    await type(msgIn(pg), "Same words"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    act(pg, "putBackOut");
    await until(() => !bubble(pg) && chips(pg).length === 1);
    fire(pg.root.querySelector(".hub-room-page .hub-pending-files .file-chip .chip-x") as any, "click");
    await until(() => chips(pg).length === 0);
    await attach(pg);
    thread.forgetHubPostKeys();                                         // nothing on this page knows the key's files now
    sendBtn(pg);
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey);  // unknown payload: never the old key
    await until(() => bubbles(pg).length === 0);
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "Same words")).toHaveLength(2);
  });

  // ── Prism on #5159, round 5 ──────────────────────────────────────────────────────────────────────────────────────
  it("stored but its answer lost, put back, the key's record gone and no row of it shown: sent unchanged (words, reply, mention, file) it is the same post — one stored", async () => {
    const thread = await import("/ui/js/hub-room-thread.js" as string);
    const { pg, fx, posts } = await roomPage("room-weekly", 0, { lostQuietOnce: true });
    const box = msgIn(pg);
    const target = [...pg.root.querySelectorAll(".hub-room-page .thread .msg[data-key]")].filter((m: any) => !m.classList.contains("status-line")).pop() as any;
    fire(target, "contextmenu"); await settle(10);
    const replyItem = [...pg.root.querySelectorAll("[role=menu] button, [role=menuitem]")].find((b: any) => /^Reply/.test(b.textContent.trim())) as any;
    if (replyItem) { fire(replyItem, "click"); await settle(10); }
    await type(box, "@");
    fire(box, "keydown", { key: "ArrowDown" }); await settle(3);
    fire(box, "keydown", { key: "Enter" }); await settle(5);
    await type(box, "@Room assistant the same post");
    await attach(pg);
    sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));      // stored by the Hub; the answer lost; no row shown
    act(pg, "putBackOut");
    await until(() => box.value === "@Room assistant the same post" && !bubble(pg) && chips(pg).length === 1);
    thread.forgetHubPostKeys();                                         // as after 500 later sends
    sendBtn(pg);                                                        // unchanged
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    expect(posts[1].files).toEqual(posts[0].files);
    expect(posts[1].mentions).toEqual(posts[0].mentions);
    expect(posts[1].replyTo).toEqual(posts[0].replyTo);
    await until(() => !bubble(pg));
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "@Room assistant the same post")).toHaveLength(1);
  });

  it("a session boundary between a send's binding and its dispatch: nothing is posted", async () => {
    const thread = await import("/ui/js/hub-room-thread.js" as string);
    const { pg, posts } = await roomPage("room-weekly", 0);
    let crossed = false;
    const offs = [...thread.hubOutboxesForTests().values()].map((o: any) => o.subscribe(() => {
      if (!crossed && o.list().some((e: any) => e.bound)) { crossed = true; thread.forgetHubOutbox(); }   // the instant it is bound
    }));
    try {
      await type(msgIn(pg), "Bound, then the session ends"); sendBtn(pg);
      await until(() => crossed);
      await new Promise((r) => setTimeout(r, 300));
      expect(posts).toHaveLength(0);
    } finally { for (const off of offs) off(); }
  });

  // ── the leader on #5159 (after #5160): the outbox in the page's reload check ──────────────────────────────────────
  const MSG_Q = "Reloading removes messages that weren't sent. Reload now?", FILES_Q = "Reloading removes the files you attached. Reload now?";
  async function askedOnReload() {
    const pr = await import("/assets/page-reload.js" as string), asked: string[] = [];
    let reloaded = 0;
    const went = await pr.reloadPage({ ask: async (q: any) => { asked.push(q.message); return false; }, reload: () => { reloaded++; }, say: () => {}, waitMs: 200 });
    return { asked, went, reloaded };
  }
  it("a failed bubble with words only: no quiet reload, and Reload asks about unsent messages", async () => {
    const pr = await import("/assets/page-reload.js" as string);
    const { pg } = await roomPage("room-weekly");
    await type(msgIn(pg), "Words only, refused"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    (pg.document.activeElement as any)?.blur?.();
    expect(pr.pageIdle(pg.document)).toBe(false);
    expect(await askedOnReload()).toEqual({ asked: [MSG_Q], went: false, reloaded: 0 });
  });
  it("a failed bubble with a file only: Reload asks about the files", async () => {
    const { pg } = await roomPage("room-weekly");
    await attach(pg); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect(await askedOnReload()).toEqual({ asked: [FILES_Q], went: false, reloaded: 0 });
  });
  it("a failed bubble with words and a file: Reload asks once, with the messages line", async () => {
    const { pg } = await roomPage("room-weekly");
    await attach(pg); await type(msgIn(pg), "Words and a file, refused"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    expect(await askedOnReload()).toEqual({ asked: [MSG_Q], went: false, reloaded: 0 });
  });
  it("a bubble still sending: no quiet reload; Reload waits, then says it is still sending; gone once it is sent", async () => {
    const pr = await import("/assets/page-reload.js" as string);
    const { pg, posts, releaseUploads } = await roomPage("room-weekly", 0, { holdUploads: true });
    choose(pg); await until(() => chips(pg).includes("uploading"));
    await type(msgIn(pg), "Still on its way"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-sending"));
    let quiet = 0;
    expect(pr.quietReload("gap", { reload: () => { quiet++; }, doc: pg.document })).toBe(false);
    const said: string[] = [];
    expect(await pr.reloadPage({ ask: async () => true, reload: () => { quiet++; }, say: (x: string) => { said.push(x); }, waitMs: 200 })).toBe(false);
    expect(said).toEqual(["A message is still sending. Reload once it's sent."]);
    expect(quiet).toBe(0);
    releaseUploads();
    await until(() => posts.length === 1 && !bubble(pg));
    expect((await askedOnReload()).asked).toEqual([]);                  // nothing held any more
  });

  it("a failed bubble's words and an unrelated file in the box: asked about the message, then about the file — declining the file keeps the page", async () => {
    const { pg } = await roomPage("room-weekly");
    await type(msgIn(pg), "Words only, refused"); sendBtn(pg);
    await until(() => bubble(pg)?.classList.contains("out-failed"));
    await attach(pg);                                                   // another file, in the box: not the bubble's
    const pr = await import("/assets/page-reload.js" as string), asked: string[] = [];
    let reloaded = 0;
    const went = await pr.reloadPage({ ask: async (q: any) => { asked.push(q.message); return q.message === MSG_Q; }, reload: () => { reloaded++; }, say: () => {}, waitMs: 200 });
    expect({ asked, went, reloaded }).toEqual({ asked: [MSG_Q, FILES_Q], went: false, reloaded: 0 });
  });
});
