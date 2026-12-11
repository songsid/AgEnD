/**
 * M-4396 (Hub chat H3): a Hub message shows at once as the Fleet chat's sending bubble, and a failed one offers Retry,
 * Put back and Delete — in a group room and in a one-to-one chat, on the real room page over the rooms fixture.
 *
 * - Put back brings the words, the mention (as a mention: the same post's mentions when sent again), the reply target
 *   and the file back into the box; the bubble goes.
 * - Delete drops the bubble; nothing is posted.
 * - Retry is the same post (its key), so a post is never stored twice.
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

const FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
/** A room page whose message posts fail `fail` times (refused, never stored), then go through; files are taken. */
async function roomPage(roomId: string, fail = 1) {
  const fx = createHubRoomsFixture(), posts: any[] = [];
  let left = fail;
  const json = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) });
  g.fetch = async (url: string, init?: any) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    if (path === `/hub/v1/rooms/${roomId}/files` && init?.method === "POST") return json(200, { file: { id: FILE_ID, name: "plan.png", size: 1024, mime: "image/png", url: `/hub/v1/rooms/${roomId}/files/${FILE_ID}` } });
    if (path === `/hub/v1/rooms/${roomId}/messages` && init?.method === "POST") {
      posts.push(JSON.parse(init.body));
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
  return { pg, fx, posts, box };
}
const type = async (box: any, text: string) => { box.value = text; box.selectionStart = text.length; fire(box, "input"); await settle(5); };
const sendBtn = (pg: AppPage) => fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
const bubble = (pg: AppPage) => pg.root.querySelector(".hub-room-page .thread .msg.out") as any;
const act = (pg: AppPage, a: string) => fire(bubble(pg).querySelector(`[data-act="${a}"]`), "click");
const chips = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-room-page .hub-pending-files .file-chip")].map((c: any) => c.getAttribute("data-state"));
const attach = async (pg: AppPage) => {
  const input = pg.root.querySelector('.hub-room-page input[type="file"]') as any;
  Object.defineProperty(input, "files", { value: [new File([new Uint8Array(1024)], "plan.png", { type: "image/png" })], configurable: true });
  fire(input, "change"); await until(() => chips(pg).includes("ready"));
};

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
});
