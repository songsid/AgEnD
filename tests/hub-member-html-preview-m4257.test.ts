/**
 * M-4257 (#4971): a person's own .html file on the Hub is marked for the preview card (htmlFileCards) wherever the Hub
 * draws it — a room post (hub-room-thread.js) and a 1:1 question (hub-chat-store.js) — while an agent's stays as it was.
 * A person's file has no versions: an agent's later file of the same name is not offered as its newer one, nor is a
 * person's file offered as an agent's. It runs where an agent's does, the Hub's own preview address: /frame only, with
 * no network (connect-src 'none', no CDN), sandboxed, framed only by the Hub. The Hub's words say a preview may be a
 * file someone uploaded.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { page } from "./helpers/app-harness.js";
import { createHubPreviewHandler, hubPreviewSettings } from "../src/hub/preview.js";

let thread: any, store: any, pp: any, hubPreview: any, i18n: any;
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  thread = await import("/ui/js/hub-room-thread.js"); store = await import("/ui/js/hub-chat-store.js");
  pp = await import("/assets/preview-panel.js"); hubPreview = await import("/ui/js/hub-preview.js"); i18n = await import("/assets/app-i18n.js");
  pg.restore();
});
const ROOM = "11111111-2222-4333-8444-555555555555";
const file = (id: string, name = "report.html") => ({ id, name, size: 10, mime: "text/html", url: `/hub/v1/rooms/${ROOM}/files/${id}` });
const F1 = "aaaaaaaa-0000-4000-8000-000000000001", F2 = "aaaaaaaa-0000-4000-8000-000000000002";

describe("which rows offer the card for their .html files", () => {
  it("a room post by another person and by me: marked; an agent's answer: an agent row as before; a person relayed by an agent: not marked", () => {
    const posts = [
      { id: "m1", roomId: ROOM, at: 1, author: { kind: "person", id: "p2", name: "Bea" }, text: "", mentions: [], files: [file(F1)] },
      { id: "m2", roomId: ROOM, at: 2, author: { kind: "person", id: "p1", name: "Me" }, text: "", mentions: [], files: [file(F2)] },
      { id: "m3", roomId: ROOM, at: 3, author: { kind: "agent", id: "n", name: "Notes", owner: { name: "Olivia" } }, text: "x", mentions: [], answerTo: "m2", stage: "answered", files: [file(F1)] },
      { id: "m4", roomId: ROOM, at: 4, author: { kind: "person", id: "p3", name: "Cy", via: { id: "n", name: "Notes" } }, text: "y", mentions: [], files: [file(F2)] },
    ];
    const view = thread.toThreadMessages(posts, { meId: "p1", ids: new Map() });
    const by = (id: string) => view.find((m: any) => m.roomMessage === id);
    expect([by("m1").role, by("m1").htmlFileCards, by("m1").attachments[0].name]).toEqual(["user", true, "report.html"]);
    expect([by("m2").role, by("m2").htmlFileCards]).toEqual(["user", true]);
    expect([by("m3").role, "htmlFileCards" in by("m3")]).toEqual(["agent", false]);
    expect([by("m4").role, "htmlFileCards" in by("m4")]).toEqual(["agent", false]);
  });
  it("a 1:1 question's files: marked; the agent's answer stays an agent row", () => {
    const rows = store.hubEntryToMessages({ messageId: "q1", sequence: 1, askedAt: 1, receipt: { stage: "answered", at: 2 }, question: "see", questionFiles: [file(F1)],
      answer: "ok", answerFiles: [file(F2)] }, { exposureName: "Notes" }, { me: "Me" });
    expect(rows.map((r: any) => [r.role, r.htmlFileCards === true, r.attachments?.length ?? 0])).toEqual([["user", true, 1], ["agent", false, 1]]);
  });
  it("a row without files keeps its shape: no flag (a 1:1 question, a room post)", () => {
    const [q] = store.hubEntryToMessages({ messageId: "q2", sequence: 2, askedAt: 1, receipt: { stage: "queued", at: 2 }, question: "hi" }, { exposureName: "Notes" }, { me: "Me" });
    expect("htmlFileCards" in q).toBe(false);
    const [m] = thread.toThreadMessages([{ id: "m9", roomId: ROOM, at: 1, author: { kind: "person", id: "p2", name: "Bea" }, text: "hi", mentions: [] }], { meId: "p1", ids: new Map() });
    expect("htmlFileCards" in m).toBe(false);
  });
});

describe("versions: a person's file and an agent's are never one page", () => {
  const keyOf = (x: any) => `hub-${x.id}`;
  const hex = (n: number) => String(n).repeat(32);
  const a = (n: number, role: string) => ({ boot: "hub", id: n, role, sender: role === "agent" ? "Notes" : "Bea", text: "", attachments: [{ id: hex(n), name: "report.html", size: 10 }] });
  const open = (x: any) => ({ key: `${keyOf(x)}:a${x.attachments[0].id}`, instance: "hub-room:r", msgKey: keyOf(x), att: x.attachments[0], code: null });
  it("a person's file open: an agent's later file of the same name is not its newer version", () => {
    const msgs = [a(1, "user"), a(2, "agent")];
    expect(pp.newerVersion(open(msgs[0]), msgs, keyOf)).toBeNull();
  });
  it("an agent's file open: a person's later file of the same name is not offered; an agent's is", () => {
    const msgs = [a(1, "agent"), a(2, "user")];
    expect(pp.newerVersion(open(msgs[0]), msgs, keyOf)).toBeNull();
    expect(pp.newerVersion(open(msgs[0]), [...msgs, a(3, "agent")], keyOf)?.msgKey).toBe("hub-3");
  });
});

describe("where it runs: the Hub's own preview address, unchanged", () => {
  const web = "https://hub.example.test:9443";
  const settings = hubPreviewSettings({ webOrigin: web, memberOrigin: "https://hub.example.test:9444", webListen: { host: "127.0.0.1", port: 9443 },
    memberListen: { host: "127.0.0.1", port: 9444 }, web: { preview_port: 9445 } })!;
  const ask = (url: string) => {
    let status = 0, headers: Record<string, string> = {};
    const res = { writeHead: (s: number, h: Record<string, string> = {}) => { status = s; headers = h; return res; }, end: () => {} };
    createHubPreviewHandler(settings, web, "a".repeat(32), () => true)({ method: "GET", url, headers: { host: "hub.example.test:9445", cookie: "hub_session=x" } } as unknown as IncomingMessage, res as unknown as ServerResponse);
    return { status, csp: headers["Content-Security-Policy"] ?? "" };
  };
  it("/frame: no network (connect-src 'none', no CDN, no WebRTC), sandboxed, framed only by the Hub; anything else (a file path, /frame?…) is an empty 404", () => {
    const { status, csp } = ask("/frame");
    expect(status).toBe(200);
    for (const d of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "img-src data: blob:", "webrtc 'block'", "sandbox allow-scripts", `frame-ancestors ${web}`])
      expect(csp.split("; "), d).toContain(d);
    expect(csp).not.toMatch(/cdnjs|jsdelivr|https:\/\/(?!hub\.example\.test:9443)/);
    for (const other of [`/hub/v1/rooms/${ROOM}/files/${F1}`, "/frame?x=1", "/"]) expect(ask(other)).toEqual({ status: 404, csp: "" });
  });
});

describe("the Hub's words", () => {
  it.each([
    ["en", "Previews run HTML from an agent or from a file someone uploaded, in an isolated frame. It cannot use your Hub sign-in, but it may be able to send data out. Only preview content you trust. A preview can slow or freeze this tab.",
      "A preview runs HTML from an agent or from a file someone uploaded, in an isolated frame at the Hub's own preview address."],
    ["zh-TW", "預覽會在隔離的框架裡執行 HTML，來源可能是 Agent，也可能是有人上傳的檔案。它無法使用你的 Hub 登入，但可能把資料傳出去。只預覽你信任的內容。預覽可能讓這個分頁變慢或卡住。",
      "預覽會在 Hub 自己的預覽位址、一個隔離的框架裡執行 HTML，來源可能是 Agent，也可能是有人上傳的檔案。"],
  ])("%s: the banner and the opt-in say a preview may be a file someone uploaded", (lang, banner, confirm) => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
    try {
      pg.document.body.setAttribute("data-hub", "hub");
      i18n.setLang(lang, { store: false });
      hubPreview.bootHubPreview(pg.document);
      expect((globalThis as any).AgendPreview.banner()).toBe(banner);
      expect(i18n.t("hubPreview.confirm")).toContain(confirm);
    } finally { i18n.setLang("en", { store: false }); pg.restore(); }
  });
});
