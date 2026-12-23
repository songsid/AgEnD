/**
 * #3226 D2: files in the Hub chat (a mini DOM, the real HubPanel over a scripted Hub API).
 * - a room whose fleet link took attachments-v1 shows Attach; one without it shows no Attach, only a line saying files
 *   can't be sent yet (never a dead control);
 * - choosing files uploads each at once (raw body, its name percent-encoded, the CSRF token) and lists it under the
 *   composer; Send names the uploaded ids; a refused file says why and is not listed; the answer's files show in the thread;
 * - review r1: a tab whose Hub client or room store predates D2 offers no Attach (a reload line), never a question that
 *   loses its files; chosen files stay listed and hold Send while the room can't take them; a sent question clears only
 *   its own files; overlapping choices never hold more than ten, and a removed or left-behind file is never uploaded.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let att: any;

let client: any, hubPanel: any, i18n: any, router: any;
const mounted: AppPage[] = [];
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19281/ui", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  att = await import("/ui/js/hub-attachments.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

const R1 = "11111111-2222-4333-8444-555555555555", FILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SIGNED = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), hub: { name: "Team Hub" } };
type Reply = [number, unknown] | Promise<[number, unknown]>;
function hubApi(features: string[], upload: (init: any) => Reply = () => [200, { file: { id: FILE, name: "chart 1.png", size: 3, mime: "image/png", url: `/hub/v1/rooms/${R1}/files/${FILE}` } }],
  entries: unknown[] = [], { ask, history }: { ask?: () => Reply; history?: () => Reply } = {}) {
  const calls: { method: string; path: string; body: any; headers: any }[] = [];
  const room = { id: R1, exposureId: "e1", grantId: "g1", state: "active", exposureName: "Sales numbers", ownerName: "Olivia", exposureState: "published", grantExpiresAt: 2_000_000_000_000, lastAt: 1, waiting: false, features };
  const routes: Record<string, (body: any, init: any) => Reply> = {
    "GET /hub/v1/session": () => [200, SIGNED],
    "GET /hub/v1/exposures": () => [200, { mine: [], askable: [] }],
    "GET /hub/v1/rooms": () => [200, { rooms: [room] }],
    [`GET /hub/v1/rooms/${R1}/messages`]: () => (history ? history() : [200, { entries, room }]),
    [`POST /hub/v1/rooms/${R1}/messages`]: () => (ask ? ask() : [200, { receipt: { messageId: "m1", contentDigest: "d", stage: "queued", sequence: 0, at: 1 } }]),
    [`POST /hub/v1/rooms/${R1}/files`]: (_b, init) => upload(init),
  };
  const fetchImpl = async (path: string, init: any = {}) => {
    const method = init.method || "GET", body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, path, body, headers: init.headers ?? {} });
    const key = `${method} ${path.split("?")[0]}`;
    const [status, json] = routes[key] ? await routes[key]!(body, init) : [404, { code: "not-found" }];
    return { ok: status >= 200 && status < 300, status, json: async () => json, headers: { get: () => null } };
  };
  client.setHubClient(client.createHubWebClient({ fetchImpl }));
  hubPanel.resetHubSession();
  return { calls, room };
}
const fileReply = (id: string, name: string): [number, unknown] => [200, { file: { id, name, size: 1, mime: "text/plain", url: `/hub/v1/rooms/${R1}/files/${id}` } }];
const uuidOf = (n: number) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, "0")}`;
const held = <T,>() => { let release!: (v: T) => void; const p = new Promise<T>((r) => { release = r; }); return { p, release }; };
const type = async (pg: AppPage, text: string) => { const box = pg.root.querySelector("#msgIn") as any; box.value = text; fire(box, "input"); await settle(5); };
const asks = <T extends { method: string; path: string }>(calls: T[]) => calls.filter(c => c.method === "POST" && c.path.endsWith("/messages"));
const chips = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-pending-files .file-chip")].map((c: any) => `${c.querySelector(".nm").textContent}:${c.getAttribute("data-state")}`);
async function openRoom(lang = "en") {
  i18n.setLang(lang, { store: false });
  const pg = page({ url: `http://127.0.0.1:19281/ui/hub?room=${R1}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  router.startRouter(pg.window);
  await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" }, navKey: `hub:ask|1|${lang}` }));
  await until(() => pg.root.querySelector(".hub-chat-main #msgIn"));
  return pg;
}
const choose = async (pg: AppPage, files: File[]) => {
  const input = pg.root.querySelector('.hub-chat-main input[type="file"]') as any;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fire(input, "change"); await settle(20);
};

describe("Hub chat attachments (D2)", () => {
  it.each(["en", "zh-TW"])("#3458 qualifies the room header and access card after denial (%s)", async language => {
    hubApi([], undefined, [], { ask: () => [403, { code: "denied" }] });
    const pg = await openRoom(language); await type(pg, "A question");
    fire(pg.root.querySelector("#sendBtn")!, "click");
    await until(() => pg.root.querySelector(".hub-chat-head .tag.warn"));
    const header = pg.root.querySelector(".hub-chat-head")!.textContent;
    expect(header).toContain(language === "en" ? "Access needs checking" : "需要確認權限");
    expect(header).not.toContain(language === "en" ? "Can ask" : "可提問");
    if (!pg.root.querySelector(".hub-kv")) { fire(pg.root.querySelector(".hub-chat-head button")!, "click"); await settle(10); }
    expect(pg.root.querySelector(".hub-kv")?.textContent).not.toContain(language === "en" ? "Ask, and read your own chat" : "提問、看自己的紀錄");
    expect(pg.root.querySelector(".hub-kv")?.textContent).toContain(language === "en" ? "previous access information needs checking" : "先前的權限資訊需要重新確認");
    expect((pg.root.querySelector("#sendBtn") as any).disabled).toBe(true);
    expect(pg.root.querySelector("#msgIn")!.value).toBe("A question");
    expect(pg.root.querySelector(".hub-banner button")?.textContent).toBe(language === "en" ? "Check access" : "重新檢查權限");
  });
  it("a room whose link takes files: Attach uploads at once, lists the file, and Send names its id", async () => {
    const { calls } = hubApi(["attachments-v1", "quota-band-v1"]);
    const pg = await openRoom();
    expect(pg.root.querySelector("#attachBtn")!.getAttribute("aria-label")).toBe("Attach files");
    expect(pg.root.querySelector(".hub-files-off")).toBeNull();
    await choose(pg, [new File([new Uint8Array([1, 2, 3])], "chart 1.png", { type: "image/png" })]);
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready]"));
    const up = calls.find(c => c.method === "POST" && c.path.endsWith("/files"))!;
    expect(up.headers["X-File-Name"]).toBe("chart%201.png"); expect(up.headers["X-AgEnD-Hub-CSRF"]).toBe("c".repeat(64)); expect(up.body).toBeInstanceOf(Blob);
    expect(pg.root.querySelector(".hub-pending-files .nm")!.textContent).toBe("chart 1.png");
    const box = pg.root.querySelector("#msgIn") as any; box.value = "See the chart"; fire(box, "input"); await settle(5);
    (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => calls.some(c => c.method === "POST" && c.path.endsWith("/messages")));
    expect(calls.find(c => c.method === "POST" && c.path.endsWith("/messages"))!.body).toMatchObject({ text: "See the chart", files: [FILE] });
    await until(() => !pg.root.querySelector(".hub-pending-files"));
    expect(pg.root.querySelector(".hub-pending-files")).toBeNull();
  });
  it("M-4144: an image with no words can be sent — Send turns on once the file is ready and names it with empty words", async () => {
    const { calls } = hubApi(["attachments-v1", "quota-band-v1"]);
    const pg = await openRoom();
    expect((pg.root.querySelector("#sendBtn") as any).disabled).toBe(true);
    await choose(pg, [new File([new Uint8Array([1, 2, 3])], "chart 1.png", { type: "image/png" })]);
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready]"));
    await until(() => (pg.root.querySelector("#sendBtn") as any).disabled === false);
    expect((pg.root.querySelector("#sendBtn") as any).disabled).toBe(false);   // `until` never fails, and click() fires on a disabled button here
    (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => calls.some(c => c.method === "POST" && c.path.endsWith("/messages")));
    expect(calls.find(c => c.method === "POST" && c.path.endsWith("/messages"))!.body).toMatchObject({ text: "", files: [FILE] });
    await until(() => !pg.root.querySelector(".hub-pending-files"));
  });
  it("M-4144 (Prism, #4811): until the history read brings it back, the sent image shows on the question's own row, then once", async () => {
    const url = `/hub/v1/rooms/${R1}/files/${FILE}`, entries: unknown[] = [];
    let gate: ReturnType<typeof held<[number, unknown]>> | null = null;
    const api = hubApi(["attachments-v1", "quota-band-v1"], undefined, entries, { history: () => (gate ? gate.p : [200, { entries, room: api.room }]) });
    const pg = await openRoom();
    await choose(pg, [new File([new Uint8Array([1, 2, 3])], "chart 1.png", { type: "image/png" })]);
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready]"));
    gate = held<[number, unknown]>();                                    // the next history reads wait
    (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => asks(api.calls).length === 1 && !pg.root.querySelector(".hub-pending-files"));
    await until(() => pg.root.querySelector(`.thread .msg img[src*="${url}/inline"]`));
    const interim = [...pg.root.querySelectorAll(".thread .msg")].filter((m: any) => m.querySelector(`img[src*="${url}/inline"]`));
    expect(interim).toHaveLength(1);                                     // the image, not an empty row
    // The history row differs from the pending one (it is answered), so its being drawn is seen, not only the image count.
    entries.push({ messageId: "m1", sequence: 1, askedAt: 1, receipt: { stage: "answered", at: 2 }, question: "", answer: "Week 4 is the highest.",
      questionFiles: [{ id: FILE, name: "chart 1.png", size: 3, mime: "image/png", url }] });
    expect(pg.root.querySelector(".thread")!.textContent).not.toContain("Week 4 is the highest.");
    const posted = api.calls.findIndex(c => c.method === "POST" && c.path.endsWith("/messages"));
    fire(pg.document as any, "visibilitychange");                         // the page's next history read now (it polls otherwise)
    await until(() => api.calls.slice(posted).some(c => c.method === "GET" && c.path.startsWith(`/hub/v1/rooms/${R1}/messages`)));
    expect(api.calls.slice(posted).some(c => c.method === "GET" && c.path.startsWith(`/hub/v1/rooms/${R1}/messages`))).toBe(true);   // a read is held
    const g = gate as ReturnType<typeof held<[number, unknown]>>; gate = null; g.release([200, { entries, room: api.room }]);
    await settle(50);
    const after = [...pg.root.querySelectorAll(".thread .msg")].filter((m: any) => m.querySelector(`img[src*="${url}/inline"]`));
    expect(after).toHaveLength(1);                                       // the history row replaced it: one image message
    expect(pg.root.querySelector(".thread")!.textContent).toContain("Week 4 is the highest.");   // and it is the history row
  });

  it("M-4144 (Prism, #4811): history that brings the question back before the POST's answer leaves one image, not two", async () => {
    const url = `/hub/v1/rooms/${R1}/files/${FILE}`, entries: unknown[] = [];
    const ack = held<[number, unknown]>();
    const api = hubApi(["attachments-v1", "quota-band-v1"], undefined, entries, { ask: () => ack.p });
    const pg = await openRoom();
    await choose(pg, [new File([new Uint8Array([1, 2, 3])], "chart 1.png", { type: "image/png" })]);
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready]"));
    (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => asks(api.calls).length === 1);
    expect(asks(api.calls)).toHaveLength(1);
    // The Hub has the question; a history read brings it back while the POST's answer is still on its way.
    entries.push({ messageId: "m1", sequence: 1, askedAt: 1, receipt: { stage: "queued", at: 1 }, question: "",
      questionFiles: [{ id: FILE, name: "chart 1.png", size: 3, mime: "image/png", url }] });
    const posted = api.calls.length;
    fire(pg.document as any, "visibilitychange");
    await until(() => pg.root.querySelector(`.thread .msg img[src*="${url}/inline"]`));
    expect(api.calls.slice(posted).some(c => c.method === "GET" && c.path.startsWith(`/hub/v1/rooms/${R1}/messages`))).toBe(true);
    const reads = api.calls.filter(c => c.method === "GET" && c.path.startsWith(`/hub/v1/rooms/${R1}/messages`)).length;
    ack.release([200, { receipt: { messageId: "m1", contentDigest: "d", stage: "queued", sequence: 1, at: 1 } }]);
    await until(() => !pg.root.querySelector(".hub-pending-files")); await settle(50);
    // No read after the answer: the thread is what the send left it.
    expect(api.calls.filter(c => c.method === "GET" && c.path.startsWith(`/hub/v1/rooms/${R1}/messages`)).length).toBe(reads);
    const rows = [...pg.root.querySelectorAll(".thread .msg")].filter((m: any) => m.querySelector(`img[src*="${url}/inline"]`));
    expect(rows).toHaveLength(1);
  });

  it("a refused file says why and is not listed; nothing is sent with it", async () => {
    const { calls } = hubApi(["attachments-v1"], () => [415, { code: "type-not-allowed" }]);
    const pg = await openRoom();
    await choose(pg, [new File(["<svg/>"], "logo.svg")]);
    await until(() => pg.root.querySelector(".hub-chat-main [role=alert]"));
    expect(pg.root.querySelector(".hub-chat-main [role=alert]")!.textContent).toContain("logo.svg wasn't attached: until this agent's AgEnD is updated, it takes only some types (PNG,");
    expect(pg.root.querySelector(".hub-pending-files")).toBeNull();
    expect(calls.filter(c => c.method === "POST" && c.path.endsWith("/messages"))).toHaveLength(0);
  });

  it.each(["en", "zh-TW"])("a room whose link does not take files (%s): no Attach, a line saying so", async (lang) => {
    hubApi([]);
    const pg = await openRoom(lang);
    expect(pg.root.querySelector("#attachBtn")).toBeNull();
    expect(pg.root.querySelector(".hub-files-off")!.textContent).toBe(lang === "en" ? "This agent can't receive files yet." : "這個 Agent 目前還不能接收檔案。");
  });

  it("an answer's file shows in the thread from its room URL", async () => {
    const url = `/hub/v1/rooms/${R1}/files/${FILE}`;
    hubApi(["attachments-v1"], undefined, [{ messageId: "m1", sequence: 1, askedAt: 1, receipt: { stage: "answered", at: 2 }, question: "Q?", answer: "Here.",
      answerFiles: [{ id: FILE, name: "q3.csv", size: 120, mime: "text/csv", url }] }]);
    const pg = await openRoom();
    await until(() => pg.root.querySelector(".msg.agent"));
    await until(() => pg.root.innerHTML.includes(url), 100);
    expect(pg.root.innerHTML).toContain(url); expect(pg.root.textContent).toContain("q3.csv");
  });

  it("a tab whose Hub client predates D2 (no upload; its ask drops extras) offers no Attach and asks for a reload", async () => {
    const { calls } = hubApi(["attachments-v1"]);
    const fresh = client.hubClient();
    // The D1 client exactly as far as D2 depends on it: no files mark, no upload, an ask of three arguments.
    const { filesV1: _m, upload: _u, ...d1 } = fresh;
    client.setHubClient({ ...d1, ask: (roomId: string, key: string, text: string) => fresh.ask(roomId, key, text) });
    const pg = await openRoom();
    expect(pg.root.querySelector("#attachBtn")).toBeNull();
    expect(pg.root.querySelector(".hub-files-off")!.textContent).toBe("Reload the page to attach files.");
    await type(pg, "See the chart"); (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => asks(calls).length);
    expect(asks(calls)[0]!.body).toEqual({ idempotencyKey: expect.any(String), text: "See the chart" });   // text only: nothing was ever attached
  });

  it("the files mark needs both the client and the room store (an older store passes nothing it doesn't know)", () => {
    const c = client.createHubWebClient({ fetchImpl: async () => ({}) });
    expect([att.pageCarriesFiles(c, { filesV1: true }), att.pageCarriesFiles(c, {}), att.pageCarriesFiles({ ...c, upload: undefined }, { filesV1: true }),
      att.pageCarriesFiles({ ...c, filesV1: undefined }, { filesV1: true }), att.pageCarriesFiles(null, { filesV1: true })]).toEqual([true, false, false, false, false]);
  });

  it("losing attachments-v1 keeps the chosen files listed and holds Send; nothing goes as text only until they are removed", async () => {
    const { calls, room } = hubApi(["attachments-v1"]);
    const pg = await openRoom();
    await choose(pg, [new File(["x"], "chart.png", { type: "image/png" })]);
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready]"));
    room.features = [];                                             // the next read: the link no longer takes files
    fire(pg.document, "visibilitychange");
    await until(() => pg.root.querySelector(".hub-files-off"));
    expect(pg.root.querySelector("#attachBtn")).toBeNull();
    expect(chips(pg)).toEqual(["chart 1.png:ready"]);
    await type(pg, "See the chart"); (pg.root.querySelector("#sendBtn") as any).click(); await settle(20);
    expect(asks(calls)).toHaveLength(0);
    expect(pg.root.querySelector(".hub-chat-main [role=alert]")!.textContent).toContain("remove the files to send only the text");
    (pg.root.querySelector(".hub-pending-files .chip-x") as any).click(); await settle(10);
    (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => asks(calls).length);
    expect(asks(calls)[0]!.body).toEqual({ idempotencyKey: expect.any(String), text: "See the chart" });
  });

  // M-3311 (Fable on #4154): the 1:1 question's own wiring — a paste and a drop reach its Attach (its onPaste was empty before).
  it("M-3311: a screenshot pasted into the question's box, and a file dropped onto the conversation, are attached", async () => {
    const { calls } = hubApi(["attachments-v1"]);
    const pg = await openRoom();
    const box = pg.root.querySelector("#msgIn") as any;
    const pasted = fire(box, "paste", { clipboardData: { files: [new File([new Uint8Array([1])], "image.png", { type: "image/png" })], getData: () => "" } });
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready]"));
    expect([pasted.defaultPrevented, calls.filter(c => c.method === "POST" && c.path.endsWith("/files")).map(c => c.headers["X-File-Name"])]).toEqual([true, ["image.png"]]);
    const main = pg.root.querySelector(".hub-chat-main") as any;
    fire(main, "dragenter", { dataTransfer: { types: ["Files"], files: [] } });
    expect(main.classList.contains("dragging")).toBe(true);
    fire(main, "drop", { dataTransfer: { types: ["Files"], files: [new File(["# plan"], "plan.md", { type: "text/markdown" })] } }); await settle(20);
    expect(calls.filter(c => c.method === "POST" && c.path.endsWith("/files")).map(c => c.headers["X-File-Name"])).toEqual(["image.png", "plan.md"]);
  });
  it("M-3311 (3): a long paste's chip has the Fleet chat's As text — the text back in the box, the chip gone; the Enter hint under the box", async () => {
    hubApi(["attachments-v1"], () => fileReply(uuidOf(1), "pasted.txt"));
    const pg = await openRoom();
    const box = pg.root.querySelector("#msgIn") as any;
    box.value = "My answer"; fire(box, "input"); await settle(5);
    fire(box, "paste", { clipboardData: { files: [], getData: () => "z".repeat(4500) } });
    await until(() => pg.root.querySelector(".hub-pending-files .file-chip[data-state=ready] .as-text"));
    const btn = pg.root.querySelector(".hub-pending-files .as-text") as any;
    expect(btn.textContent).toBe("As text");
    fire(btn, "click"); await settle(10);
    expect([pg.root.querySelector(".hub-pending-files"), box.value]).toEqual([null, `My answer\n${"z".repeat(4500)}`]);
    expect((pg.root.querySelector("#sendBtn") as any).disabled, "the composer's own draft took it").toBe(false);
    expect([...pg.root.querySelectorAll(".composer-row .hint")].map((h: any) => h.textContent)[0]).toBe("Enter to send · Shift+Enter for a new line");
  });
  // M-3311 (2): the Fleet chat's 「引用」 — a passage selected in an answer goes into this question's box as a quote.
  it.each(["en", "zh-TW"])("M-3311: a passage selected in an answer shows Quote (%s); its click puts it in the box as a quote", async (lang) => {
    hubApi(["attachments-v1"], undefined, [{ messageId: "m1", sequence: 1, askedAt: 1, receipt: { stage: "answered", at: 2 }, question: "Q?", answer: "Ship it on Friday, after the rehearsal." }]);
    const pg = await openRoom(lang);
    await until(() => pg.root.querySelector(".msg.agent .md"));
    const md = pg.root.querySelector(".msg.agent .md") as any, words = md.firstChild?.nodeType === 3 ? md.firstChild : md.querySelector("p")?.firstChild;
    const doc = pg.document as any, removed = { n: 0 };
    doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, toString: () => "after the rehearsal",
      getRangeAt: () => ({ startContainer: words, endContainer: words, getClientRects: () => [{ left: 100, right: 300, top: 200, bottom: 220, width: 200, height: 20 }] }),
      removeAllRanges: () => { removed.n++; } });
    fire(doc, "selectionchange"); await new Promise((r) => setTimeout(r, 200)); await settle(5);
    const pill = doc.querySelector(".quote-pop button") as any;
    expect(pill?.textContent).toBe(lang === "en" ? "Quote" : "引用");
    pill.click(); await settle(10);
    expect([(pg.root.querySelector("#msgIn") as any).value, removed.n]).toEqual(["> after the rehearsal\n", 1]);
  });
  it("S-353 (S-344 F1): text typed while a question is on its way stays, as in the Fleet chat; a refusal puts the question back only into an empty box", async () => {
    const answers: ReturnType<typeof held<[number, unknown]>>[] = [];
    hubApi([], undefined, [], { ask: () => { const h = held<[number, unknown]>(); answers.push(h); return h.p; } });
    const pg = await openRoom();
    const box = () => (pg.root.querySelector("#msgIn") as any).value;
    await type(pg, "First question"); (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => answers.length === 1);
    expect(box()).toBe("");                                                    // the box empties at once
    await type(pg, "Second question");
    answers[0]!.release([200, { receipt: { messageId: "m1", contentDigest: "d", stage: "queued", sequence: 0, at: 1 } }]); await settle(10);
    expect(box()).toBe("Second question");
    // Refused with something new typed: the new text stays.
    (pg.root.querySelector("#sendBtn") as any).click(); await until(() => answers.length === 2);
    await type(pg, "Third"); answers[1]!.release([409, { code: "incompatible" }]);
    await until(() => pg.root.querySelector(".hub-chat-main [role=alert]"));
    expect(box()).toBe("Third");
    // Refused with the box still empty: the question comes back to try again.
    await type(pg, "Fourth"); (pg.root.querySelector("#sendBtn") as any).click(); await until(() => answers.length === 3);
    expect(box()).toBe("");
    answers[2]!.release([409, { code: "incompatible" }]); await settle(10);
    expect(box()).toBe("Fourth");
  });
  it("a sent question clears only its own files: one chosen while it was on its way stays; a refused send keeps them all", async () => {
    let n = 0; const answers: ReturnType<typeof held<[number, unknown]>>[] = [];
    const { calls } = hubApi(["attachments-v1"], () => { n++; return fileReply(uuidOf(n), n === 1 ? "first.txt" : "second.txt"); }, [],
      { ask: () => { const h = held<[number, unknown]>(); answers.push(h); return h.p; } });
    const pg = await openRoom();
    await choose(pg, [new File(["1"], "first.txt")]);
    await until(() => chips(pg).join() === "first.txt:ready");
    await type(pg, "One"); (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => answers.length === 1);
    await choose(pg, [new File(["2"], "second.txt")]);
    await until(() => chips(pg).join() === "first.txt:ready,second.txt:ready");
    answers[0]!.release([200, { receipt: { messageId: "m1", contentDigest: "d", stage: "queued", sequence: 0, at: 1 } }]);
    await until(() => chips(pg).join() === "second.txt:ready");
    expect(asks(calls)[0]!.body.files).toEqual([uuidOf(1)]);
    expect(chips(pg)).toEqual(["second.txt:ready"]);
    // Refused: everything stays for another try.
    await type(pg, "Two"); (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => answers.length === 2);
    answers[1]!.release([409, { code: "incompatible" }]);
    await until(() => pg.root.querySelector(".hub-chat-main [role=alert]"));
    expect(asks(calls)[1]!.body.files).toEqual([uuidOf(2)]);
    expect(chips(pg)).toEqual(["second.txt:ready"]);
  });
});

describe("uploadChosen bounds (D2 review r1)", () => {
  const owner = () => { let list: any[] = []; return { current: () => list, set: (next: any[]) => { list = next; } }; };
  const files = (k: number, tag: string) => Array.from({ length: k }, (_, i) => new File(["x"], `${tag}${i}.txt`));
  it("two overlapping ten-file choices hold ten in all; the second is refused at once", async () => {
    const o = owner(), gates: ReturnType<typeof held<any>>[] = [];
    const up = { upload: () => { const h = held<any>(); gates.push(h); return h.p; } };
    const a = att.uploadChosen(up, R1, files(10, "a"), o), b = att.uploadChosen(up, R1, files(10, "b"), o);
    expect(o.current()).toHaveLength(10);
    expect(await b).toEqual(["At most 10 files per question."]);
    for (let i = 0; i < 10; i++) { await until(() => gates.length > i, 50); gates[i]!.release({ ok: true, ...(fileReply(uuidOf(i + 1), `a${i}.txt`)[1] as object) }); }
    await a;
    expect(o.current().map((f: any) => f.state)).toEqual(Array(10).fill("ready"));
    expect(gates).toHaveLength(10);
  });
  it("a file removed before its turn is not uploaded; one removed during its upload does not come back", async () => {
    const o = owner(), gates: ReturnType<typeof held<any>>[] = [], sent: string[] = [];
    const up = { upload: (_r: string, f: File) => { sent.push(f.name); const h = held<any>(); gates.push(h); return h.p; } };
    const run = att.uploadChosen(up, R1, files(3, "f"), o);
    await until(() => gates.length === 1, 50);
    o.set(o.current().filter((f: any) => f.name !== "f0.txt" && f.name !== "f1.txt"));   // f0 uploading, f1 queued
    gates[0]!.release({ ok: true, ...(fileReply(uuidOf(1), "f0.txt")[1] as object) });
    await until(() => gates.length === 2, 50);
    gates[1]!.release({ ok: true, ...(fileReply(uuidOf(3), "f2.txt")[1] as object) });
    await run;
    expect(sent).toEqual(["f0.txt", "f2.txt"]);
    expect(o.current().map((f: any) => `${f.name}:${f.state}`)).toEqual(["f2.txt:ready"]);
  });
  it("once the room is left, no queued upload starts and nothing is written back", async () => {
    const o = owner(), gates: ReturnType<typeof held<any>>[] = []; let alive = true;
    const up = { upload: () => { const h = held<any>(); gates.push(h); return h.p; } };
    const run = att.uploadChosen(up, R1, files(3, "g"), { ...o, alive: () => alive });
    await until(() => gates.length === 1, 50);
    const before = o.current();
    alive = false; gates[0]!.release({ ok: true, ...(fileReply(uuidOf(1), "g0.txt")[1] as object) });
    await run;
    expect(gates).toHaveLength(1);
    expect(o.current()).toBe(before);
  });
  it("left before its first turn (or between turns), nothing is uploaded", async () => {
    const o = owner(); let n = 0;
    await att.uploadChosen({ upload: async () => { n++; return { ok: false, status: 0 }; } }, R1, files(2, "h"), { ...o, alive: () => false });
    expect(n).toBe(0);
  });
});
