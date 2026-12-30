/**
 * The card's page shows what an agent put on it, through the real Tasks tab.
 *  - Markdown: a card's goal, scope, context, state, result and blocked reason are READ as the chat reads a message (lines, lists, code,
 *    links — escaped first: a tag is text, a javascript: link is no link); a click on the text opens the plain-text box as before; the
 *    box and the stored text are unchanged; a read-only page reads it too.
 *  - Files: under the comment they came with, and together in the card's Files field — the name is the download, an image is shown,
 *    Markdown / text open in place (read once, capped, never run), an .html file has Preview only where the chat would offer it.
 *  - the board's tiles show a paperclip with the count; both languages say it; no style attribute anywhere (the CSP).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let p: AppPage;
let fleet: any, i18n: any, app: any, nav: any, files: any;
const calls: Array<{ method: string; path: string; body: any }> = [];
let handler: (path: string, method: string, body: any) => unknown = () => ({});
const FILE_BODIES = new Map<string, string>();
const fetchFake = async (path: string, o: any = {}) => {
  const method = o.method ?? "GET";
  calls.push({ method, path, body: o.body ? JSON.parse(o.body) : null });
  if (path.startsWith("/ui/tasks/files/")) {
    const body = FILE_BODIES.get(path.split("/").pop()!);
    if (body === undefined) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    const bytes = new TextEncoder().encode(body);
    return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  }
  const out: any = await handler(path, method, o.body ? JSON.parse(o.body) : null);
  const status = out && typeof out === "object" && "__status" in out ? out.__status : 200;
  return { ok: status < 400, status, json: async () => out };
};

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const AT = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const card = (over: Record<string, unknown>) => ({ id: "M-1", uuid: "M-1", kind: "main", projectId: 1, parentId: null, title: "Survivors", status: "review", assignee: "alpha", dispatcher: { kind: "person", name: "Ann" },
  waitsForPerson: true, confirmer: null, priority: "normal", size: null, needsReview: true, dependsOn: [], goal: "", scope: "", acceptance: [] as Array<{ text: string; done: boolean }>, context: "", state: "", blockedReason: "",
  result: "", sort: 1, createdBy: "Ann", version: 4, createdAt: ago(10), updatedAt: ago(1), startedAt: null, submittedAt: null, doneAt: null,
  progress: { total: 0, open: 0, claimed: 0, blocked: 0, review: 0, done: 0 }, unmetDeps: [], commentCount: 0, attachmentCount: 0, newCommentCount: 0, lastComment: null, ...over });
const PROJECT = { id: 1, name: "Games", description: "", archived: false, sort: 1, createdAt: ago(30) };
const ID = { png: "1".repeat(32), md: "2".repeat(32), html: "3".repeat(32), zip: "4".repeat(32), big: "5".repeat(32) };
const file = (id: string, name: string, kind: string, size: number, entryId: number | null = 7) => ({ id, cardId: "M-1", entryId, name, mime: "x", kind, size, author: "alpha", authorKind: "instance", at: AT(5) });
const FILES = [file(ID.png, "shot.png", "photo", 2048), file(ID.md, "survivor-design.md", "document", 1234), file(ID.html, "index.html", "document", 20_480), file(ID.zip, "assets.zip", "document", 5 * 1024 * 1024)];

let CARDS: any[] = [];
let DETAIL: any = {};
const detail = (c: any) => ({ card: c, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [], attachments: [], ...DETAIL });

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  fleet = await import("/ui/js/panel-fleet.js");
  files = await import("/ui/js/fleet-task-files.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
afterEach(() => { delete (globalThis as any).AgendPreview; delete (globalThis as any).document.body.dataset.publicLink; delete (globalThis as any).document.body.dataset.linkMedia; });

beforeEach(async () => {
  await p.unmount();
  i18n.setLang("en", { store: false });
  const ls = (globalThis as any).localStorage;
  for (const k of ["agend_tasks_project", "agend_tasks_display", "agend_tasks_filters", "agend_tasks_assignee", "agend_tasks_query", "agend_tasks_collapsed"]) ls.removeItem(k);
  (globalThis as any).history.replaceState(null, "", "/ui/fleet");
  (globalThis as any).history.entries.length = 1; (globalThis as any).history.states.length = 1; (globalThis as any).history.at = 0;
  calls.length = 0; FILE_BODIES.clear(); DETAIL = {};
  CARDS = [card({})];
  handler = (path, method) => {
    if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: CARDS, boardOff: [] };
    const m = /^\/ui\/tasks\/cards\/([^/]+)$/.exec(path);
    if (m && method === "GET") return detail(CARDS.find((x) => x.id === decodeURIComponent(m[1]!)) ?? CARDS[0]);
    return { card: CARDS[0], notes: [] };
  };
  app.applyStatus({ uptime: 1, instances: ["alpha"].map((name) => ({ name, status: "running", state: "idle", execution_state: "idle" })) });
});

let mounts = 0;
async function mount() {
  await p.unmount();
  (globalThis as any).history.replaceState(null, "", "/ui/fleet");
  (globalThis as any).localStorage.setItem("agend_tasks_project", "1");
  await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|files-${++mounts}|en` }));
  await settle(8);
}
const q = (sel: string) => p.root.querySelector(sel);
const qa = (sel: string) => [...p.root.querySelectorAll(sel)] as any[];
const text = (el: any): string => (el ? el.childNodes.map((n: any) => (n.nodeType === 3 ? n.textContent : text(n)) ?? "").map((s: string) => s.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : "");
async function open(id = "M-1") { fire(q(`[data-tile="${id}"] .tb-tile-title`) ?? q(`[data-row="${id}"] .tb-row-title`), "click"); await settle(12); }
const fieldOf = (title: string) => qa(".tp-body .tc-field").find((f) => text(f.querySelector("h3")) === title);

describe("a card's text is read as Markdown", () => {
  it("lines, lists, headings, code and links are drawn; the stored text and the box that edits it are plain", async () => {
    CARDS = [card({ goal: "Why\n\n- one\n- two\n\nSee `index.html` and [the repo](https://example.com/r)", result: "## Done\n\n1. design\n2. prototype\n\n```js\nlet a = 1;\n```" })];
    await mount(); await open();
    const goal = fieldOf("Goal")!.querySelector(".tc-md");
    expect(goal, "the goal is the Markdown box").toBeTruthy();
    expect(goal.querySelectorAll("li").length).toBe(2);
    expect(text(goal.querySelector("code"))).toBe("index.html");
    expect(goal.querySelector("a").getAttribute("href")).toBe("https://example.com/r");
    expect(goal.querySelector("a").getAttribute("rel")).toContain("noopener");
    const result = fieldOf("Result")!.querySelector(".tc-md");
    expect(result.querySelectorAll("ol li").length).toBe(2);
    expect(result.querySelector("h3, h2, h4"), "a heading").toBeTruthy();
    expect(result.querySelector(".codeblock pre"), "a code block with the chat's frame").toBeTruthy();
    // The box that opens is the plain text, as it always was.
    fire(goal, "click"); await settle(6);
    const box = fieldOf("Goal")!.querySelector("textarea");
    expect(box.value).toBe("Why\n\n- one\n- two\n\nSee `index.html` and [the repo](https://example.com/r)");
  });

  it("a click on a link or a code block's buttons does not open the box; a click on the words does; the Edit button is the keyboard's way in", async () => {
    CARDS = [card({ goal: "Read [the repo](https://example.com/r) now" })];
    await mount(); await open();
    fire(fieldOf("Goal")!.querySelector(".tc-md a"), "click"); await settle(4);
    expect(fieldOf("Goal")!.querySelector("textarea"), "a link is a link").toBeNull();
    fire(fieldOf("Goal")!.querySelector(".tc-md-edit"), "click"); await settle(4);
    expect(fieldOf("Goal")!.querySelector("textarea")).toBeTruthy();
  });

  it("what the text says is escaped first: a tag is text, a javascript: link is not a link, an image tag is no image — and a read-only page reads it too", async () => {
    CARDS = [card({ state: "<script>alert(1)</script><img src=x onerror=alert(2)> [x](javascript:alert(3)) **bold**", status: "claimed" })];
    for (const readOnly of [false, true]) {
      (globalThis as any).document.body.dataset.publicLink = readOnly ? "1" : "";
      await mount(); await open();
      const body = fieldOf("State")!.querySelector(".tc-md");
      expect(body, `readOnly=${readOnly}`).toBeTruthy();
      expect(body.querySelector("script, img, iframe"), "no tag of the text's own").toBeNull();
      expect([...body.querySelectorAll("a")].filter((a) => /^javascript:/i.test(a.getAttribute("href") ?? ""))).toEqual([]);
      expect(body.querySelector("strong")).toBeTruthy();
      expect(text(body)).toContain("<script>alert(1)</script>");
    }
  });

  it("an empty field stays the quiet button, and a plain one-line text still reads as that line", async () => {
    CARDS = [card({ goal: "Players see their rank" })];
    await mount(); await open();
    expect(text(fieldOf("Goal")!.querySelector(".tc-text"))).toBe("Players see their rank");
    expect(qa(".tp-add").length).toBeGreaterThan(0);
  });
});

describe("files on the card", () => {
  const withFiles = () => {
    DETAIL = { comments: [{ id: 7, author: "alpha", authorKind: "instance", text: "## Design\n\nAll in the files.", at: AT(6) }], attachments: FILES };
    CARDS = [card({ attachmentCount: FILES.length, commentCount: 1 })];
  };

  it("under the comment they came with and in the Files field: the name is the download, the size and who are told, an image is shown", async () => {
    withFiles(); await mount(); await open();
    const under = qa(".tl-comment .tf-row");
    expect(under.map((r) => r.querySelector(".tf-name").textContent)).toEqual(["shot.png", "survivor-design.md", "index.html", "assets.zip"]);
    const link = under[1].querySelector("a.tf-name");
    expect(link.getAttribute("href")).toBe(`/ui/tasks/files/${ID.md}`);
    expect(link.getAttribute("download")).toBe("survivor-design.md");
    expect(text(under[1].querySelector(".tf-meta")), "a size, no author under its own comment").toMatch(/^\d/);
    const img = under[0].querySelector(".tf-img img");
    expect(img.getAttribute("src")).toBe(`/ui/tasks/files/${ID.png}`);
    expect(img.getAttribute("alt")).toBe("shot.png");
    const field = q(".tp-files");
    expect(text(field.querySelector("h3"))).toBe("Files 4");
    expect(field.querySelectorAll(".tf-row").length).toBe(4);
    expect(text(field.querySelector(".tf-meta"))).toContain("alpha");
    expect(qa("[style]").filter((el) => el.closest && el.closest(".tp"))).toEqual([]);
  });

  it("a card with no file has no Files field and no list; an entry id no comment has is shown in the field only", async () => {
    CARDS = [card({})]; await mount(); await open();
    expect(q(".tp-files")).toBeNull();
    expect(q(".tf-list")).toBeNull();
    DETAIL = { comments: [{ id: 7, author: "alpha", authorKind: "instance", text: "x", at: AT(6) }], attachments: [file(ID.zip, "assets.zip", "document", 10, 999)] };
    await mount(); await open();
    expect(qa(".tl-comment .tf-row").length).toBe(0);
    expect(qa(".tp-files .tf-row").length).toBe(1);
  });

  it("Show reads a Markdown file once (capped, same origin) and draws it as the chat does; text is plain; Hide folds it; nothing in it runs", async () => {
    withFiles();
    FILE_BODIES.set(ID.md, "# Survivors\n\n- WASD\n- <script>alert(1)</script>\n\n```js\nlet a;\n```");
    await mount(); await open();
    const row = qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === "survivor-design.md")!;
    expect(row.querySelector(".tf-body"), "nothing is read until it is asked for").toBeNull();
    expect(calls.filter((c) => c.path.startsWith("/ui/tasks/files/"))).toEqual([]);
    fire(row.querySelector(".tf-text button"), "click"); await settle(12);
    expect(calls.filter((c) => c.path === `/ui/tasks/files/${ID.md}`)).toHaveLength(1);
    const body = row.querySelector(".tf-body");
    expect(body.querySelector("h1, h2, h3"), "Markdown").toBeTruthy();
    expect(body.querySelectorAll("li").length).toBe(2);
    expect(body.querySelector("script")).toBeNull();
    expect(text(body)).toContain("<script>alert(1)</script>");
    fire(row.querySelector(".tf-text button"), "click"); await settle(6);
    expect(row.querySelector(".tf-body")).toBeNull();
    fire(row.querySelector(".tf-text button"), "click"); await settle(6);
    expect(calls.filter((c) => c.path === `/ui/tasks/files/${ID.md}`), "read once, shown again").toHaveLength(1);
  });

  it("a file the fleet no longer serves says so; a file that is only a download has no Show and no Preview", async () => {
    withFiles(); await mount(); await open();
    const md = qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === "survivor-design.md")!;
    fire(md.querySelector(".tf-text button"), "click"); await settle(12);
    expect(text(md.querySelector(".tf-note"))).toBe("This file is no longer available.");
    const zip = qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === "assets.zip")!;
    expect(zip.querySelector(".tf-text, .tf-html, .tf-img")).toBeNull();
    expect(zip.querySelector("a.tf-dl").getAttribute("href")).toBe(`/ui/tasks/files/${ID.zip}`);
  });

  it("an .html file has Preview where the chat's sandbox is (this device allows it): the file is read and handed to the preview frame, never opened as a page", async () => {
    withFiles();
    FILE_BODIES.set(ID.html, "<!doctype html><canvas id=g></canvas><script>/* game */</script>");
    const start = vi.fn((_key: string, _holder: any, _code: string, ui: any, _opts?: unknown) => { ui.state("running", ""); return true; });
    const stop = vi.fn();
    (globalThis as any).AgendPreview = { availability: () => ({ ok: true }), start, stop, bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} };
    await mount(); await open();
    const row = qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === "index.html")!;
    expect(row.querySelector("iframe, object, embed")).toBeNull();
    fire(row.querySelector(".tf-html .btn-primary"), "click"); await settle(14);
    expect(calls.filter((c) => c.path === `/ui/tasks/files/${ID.html}`)).toHaveLength(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0]).toBe(`taskfile:${ID.html}`);
    expect(start.mock.calls[0]![2]).toBe("<!doctype html><canvas id=g></canvas><script>/* game */</script>");
    expect(start.mock.calls[0]![4], "fills a box of its own, not the automatic strip").toEqual({ fill: true });
    expect(text(row.querySelector(".tf-html .btn:not(.btn-primary)")), "running: the button says what it stops").toBe("Stop preview");
    expect(text(row.querySelector(".tf-html .tf-actions.tf-live .tf-live-mark")), "…beside the mark that this is a preview, in the bar that stays on screen").toBe("This is a preview");
    expect(row.querySelector(".tf-html .tf-actions.tf-live .tf-stop"), "the Stop button is in that bar").toBeTruthy();
  });

  /** A preview module as the card meets it, running at once on Preview; `acked` is the module's own record of "I understand" (per sign-in,
   *  never held by the card), `listeners` the ones registered with onChange (the module tells them on a press, as preview.js does). */
  function runningPreview(opts: { subscribe: boolean }) {
    const listeners = new Set<() => void>();
    const P: any = {
      acked: false, listeners,
      availability: () => ({ ok: true }),
      start: vi.fn((_k: string, _h: any, _c: string, ui: any) => { ui.state("running", ""); return true; }),
      stop: vi.fn(),
      bannerAcked() { return P.acked; }, banner: () => "Previews run the agent's HTML in an isolated frame.", bannerAckLabel: () => "I understand", bannerAckTitle: () => "Hide this notice until you sign in again",
      ackBanner: vi.fn(() => { P.acked = true; if (opts.subscribe) for (const fn of [...listeners]) fn(); }),
    };
    if (opts.subscribe) P.onChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
    (globalThis as any).AgendPreview = P;
    return P;
  }
  const startPreview = async () => {
    FILE_BODIES.set(ID.html, "<!doctype html><canvas id=g></canvas>");
    await mount(); await open();
    const row = qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === "index.html")!;
    fire(row.querySelector(".tf-html .btn-primary"), "click"); await settle(14);
    return row;
  };

  it("\"I understand\" takes the notice away at once: the press is the card's own redraw, whether or not the preview module tells it", async () => {
    withFiles();
    // a module that keeps the acknowledgement to itself and tells nobody (no onChange): only the press itself can redraw the card
    const P = runningPreview({ subscribe: false });
    const row = await startPreview();
    expect(row.querySelector(".pv-banner"), "running and not yet understood: the notice is up").toBeTruthy();
    fire(row.querySelector(".pv-banner .pv-ack"), "click"); await settle(3);
    expect(P.ackBanner).toHaveBeenCalledTimes(1);
    expect(row.querySelector(".pv-banner"), "…and gone on the press, with nothing else drawing the card").toBeNull();
    expect(text(row.querySelector(".tf-live-mark")), "the mark that this is a preview stays, and so does the way to stop it").toBe("This is a preview");
    expect(text(row.querySelector(".tf-stop"))).toBe("Stop preview");
  });

  it("…and an acknowledgement made elsewhere (the chat's notice, another card, another tab) takes it away here too: the card listens, and stops listening when it goes", async () => {
    withFiles();
    const P = runningPreview({ subscribe: true });
    const row = await startPreview();
    expect(row.querySelector(".pv-banner")).toBeTruthy();
    expect(P.listeners.size, "the card listens").toBeGreaterThan(0);
    P.ackBanner(); await settle(3);           // not this card's button
    expect(row.querySelector(".pv-banner"), "heard it, drew again").toBeNull();
    await p.unmount(); await settle(2);
    expect(P.listeners.size, "a card that left leaves no listener behind").toBe(0);
  });

  it("…and not over the public link (as the chat): the HTML is a download there, unless an admin session; nor where the page has no preview at all", async () => {
    withFiles();
    (globalThis as any).AgendPreview = { availability: () => ({ ok: true }), start: vi.fn(), stop: vi.fn(), bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} };
    await mount();
    (globalThis as any).document.body.dataset.publicLink = "1";
    await open();
    expect(qa(".tp-files .tf-html").length).toBe(0);
    expect(qa(".tp-files a.tf-dl").length).toBe(4);
    await mount();
    (globalThis as any).document.body.dataset.publicLink = "1";
    (globalThis as any).document.body.dataset.linkMedia = "1";
    await open();
    expect(qa(".tp-files .tf-html").length).toBe(1);
    delete (globalThis as any).AgendPreview;
    await mount(); await open();
    expect(qa(".tp-files .tf-html").length).toBe(0);
  });

  it("a preview that no click can enable (no preview origin at this address, previews switched off) is said up front with no button; a device that only has not allowed them is asked on the click", async () => {
    withFiles();
    const stub = (availability: () => unknown) => { (globalThis as any).AgendPreview = { availability, start: vi.fn(), stop: vi.fn(), bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} }; };
    const html = () => qa(".tp-files .tf-html").find((el) => el.querySelector(".tf-actions") !== null)!;
    stub(() => ({ ok: false, why: "server", reason: "Previews are not offered at https://x:8445: list this address in web.allowed_hosts, and set web.preview_origin." }));
    await mount(); await open();
    expect(html().querySelector(".btn-primary"), "no button to press").toBeNull();
    expect(text(html().querySelector(".tf-note"))).toContain("web.preview_origin");
    expect(qa(".tp-files a.tf-dl").length, "the download is there").toBe(4);
    stub(() => ({ ok: false, why: "optin", reason: "Previews are off on this device." }));
    await mount(); await open();
    expect(html().querySelector(".btn-primary"), "an opt-in is asked on the click").toBeTruthy();
    expect(text(html().querySelector(".tf-note"))).toBe("");
  });

  it("M-3814: Cloudflare's limit on temporary links (429) — the note links to the fixed preview address, the download stays", async () => {
    withFiles();
    const reason = "Previews are unavailable on this public link: Cloudflare is limiting new temporary links from the AgEnD computer — try again in a while, or download the file to open it. The link itself keeps working.";
    (globalThis as any).AgendPreview = { availability: () => ({ ok: false, why: "server", reason, fix: { href: "/settings/access#publicFixedAddress", label: "Set up a fixed preview address" } }),
      start: vi.fn(), stop: vi.fn(), bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} };
    await mount(); await open();
    const note = qa(".tp-files .tf-html").find((el) => el.querySelector(".tf-actions") !== null)!.querySelector(".tf-note");
    expect(text(note)).toContain("Cloudflare is limiting new temporary links");
    expect(note.querySelector("a.pv-fix")?.getAttribute("href")).toBe("/settings/access#publicFixedAddress");
    expect(text(note.querySelector("a.pv-fix"))).toBe("Set up a fixed preview address");
    expect(qa(".tp-files a.tf-dl").length, "the download is there").toBe(4);
  });

  it("a device that does not allow previews is told so instead of running anything; a file whose id is not the fleet's is not drawn at all", async () => {
    withFiles();
    DETAIL.attachments = [...FILES, file("not-an-id", "evil.md", "document", 1), file(ID.big, "x</a><b>.md", "document", 1)];
    (globalThis as any).AgendPreview = { availability: () => ({ ok: false, why: "never", reason: "Previews are switched off on this device for this session." }), start: vi.fn(), stop: vi.fn(), bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} };
    await mount(); await open();
    const row = qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === "index.html")!;
    expect(row.querySelector(".tf-html .btn-primary"), "switched off for this session: no button").toBeNull();
    expect(text(row.querySelector(".tf-note"))).toBe("Previews are switched off on this device for this session.");
    expect(calls.filter((c) => c.path.startsWith("/ui/tasks/files/"))).toEqual([]);
    expect(qa(".tf-name").some((a) => a.textContent === "evil.md")).toBe(false);
    const odd = qa(".tf-name").find((a) => a.textContent.includes("x</a>"))!;           // a name is text, never markup
    expect(odd.querySelector("b")).toBeNull();
  });

  it("the board's tile carries a paperclip and the count; the Files field is said in Traditional Chinese too", async () => {
    withFiles(); await mount();
    const stats = q('[data-tile="M-1"] .tb-tile-stats');
    expect(text(stats)).toContain("4");
    expect(stats.querySelector('[title="Files"]')).toBeTruthy();
    i18n.setLang("zh-TW", { store: false });
    await mount(); await open();
    expect(text(q(".tp-files h3"))).toBe("檔案 4");
    expect(text(qa(".tp-files a.tf-dl")[0])).toBe("下載");
    expect(qa(".tp-files a.tf-dl")[0].getAttribute("aria-label")).toBe("下載: shot.png");
    expect([i18n.t("taskfiles.stop"), i18n.t("taskfiles.live")], "a running preview, in Traditional Chinese").toEqual(["停止預覽", "這是預覽"]);
    i18n.setLang("en", { store: false });
    expect([i18n.t("taskfiles.stop"), i18n.t("taskfiles.live")]).toEqual(["Stop preview", "This is a preview"]);
  });

  it("previewKind: a picture, Markdown, text, HTML; media, archives and anything unknown are downloads", () => {
    const kind = (name: string, k = "document", id = ID.md) => files.previewKind({ id, name, kind: k });
    expect(kind("a.png", "photo")).toBe("image");
    expect(kind("a.md")).toBe("md");
    expect(["a.txt", "a.json", "a.csv", "a.py", "a.log"].map((n) => kind(n))).toEqual(["text", "text", "text", "text", "text"]);
    expect(["a.html", "A.HTM"].map((n) => kind(n))).toEqual(["html", "html"]);
    expect(["a.zip", "a.mp4", "a.mp3", "a", "a.exe"].map((n) => kind(n))).toEqual([null, null, null, null, null]);
    expect(kind("a.md", "document", "not-an-id")).toBeNull();
  });
});

describe("M-4408: a text file's Show has Copy, which copies the whole raw file (as the chat's text card, M-4385)", () => {
  /** A clipboard to watch: write() (with or without ClipboardItem) and writeText(). */
  function clipboard(opts: { item: boolean }) {
    const got: string[] & { via?: string[] } = [];
    got.via = [];
    const clip = {
      async writeText(t: string) { got.via!.push("writeText"); got.push(t); },
      async write(items: any[]) { got.via!.push("write"); for (const it of items) { const blob = await it.data["text/plain"]; got.push(await blob.text()); } },
    };
    Object.defineProperty(globalThis.navigator, "clipboard", { value: clip, configurable: true });
    (globalThis as any).isSecureContext = true;
    if (opts.item) (globalThis as any).ClipboardItem = class { data: any; constructor(d: any) { this.data = d; } };
    else delete (globalThis as any).ClipboardItem;
    return got;
  }
  afterEach(() => {
    delete (globalThis as any).ClipboardItem;
    Object.defineProperty(globalThis.navigator, "clipboard", { value: undefined, configurable: true });
    (globalThis as any).isSecureContext = false;
  });
  const LONG = Array.from({ length: 451 }, (_, i) => `- line ${i + 1}`).join("\n");
  const ID_JSON = "6".repeat(32), ID_GONE = "7".repeat(32);
  const setFiles = (list: any[]) => { DETAIL = { attachments: list }; CARDS = [card({ attachmentCount: list.length })]; };
  const row = (name: string) => qa(".tp-files .tf-row").find((r) => text(r.querySelector(".tf-name")) === name)!;
  const reads = (id: string) => calls.filter((c) => c.path === `/ui/tasks/files/${id}`).length;
  const copyBtn = (r: any) => r.querySelector(".tf-text .tf-copy");
  const showBtn = (r: any) => r.querySelector(".tf-text button");

  it.each([[true], [false]])("before Show, ClipboardItem %s: all 451 lines are copied, the button says Copied, one read; Show reuses it and still folds at 200", async (item) => {
    setFiles([file(ID.md, "survivor-design.md", "document", LONG.length)]);
    FILE_BODIES.set(ID.md, LONG);
    await mount(); await open();
    const got = clipboard({ item });
    expect(text(copyBtn(row("survivor-design.md")))).toBe("Copy");
    fire(copyBtn(row("survivor-design.md")), "click"); await settle(12);
    expect([...got]).toEqual([LONG]);
    expect(got.via).toEqual([item ? "write" : "writeText"]);   // with ClipboardItem, the click's own write carries the read
    expect(text(copyBtn(row("survivor-design.md")))).toBe("Copied");
    expect(reads(ID.md)).toBe(1);
    fire(showBtn(row("survivor-design.md")), "click"); await settle(12);
    expect(reads(ID.md), "Show reuses Copy's read").toBe(1);
    expect(row("survivor-design.md").querySelectorAll(".tf-body li").length).toBe(200);
    expect(text(row("survivor-design.md").querySelector(".tf-more"))).toBe("Show all 451 lines");
  });

  it("after Show, a JSON file is copied as written (Show draws it re-indented), with no second read", async () => {
    const raw = '{"a":1,"b":[2,3]}';
    setFiles([file(ID_JSON, "data.json", "document", raw.length)]);
    FILE_BODIES.set(ID_JSON, raw);
    await mount(); await open();
    const got = clipboard({ item: true });
    fire(showBtn(row("data.json")), "click"); await settle(12);
    expect(text(row("data.json").querySelector(".tf-body"))).toContain('"a": 1');
    fire(copyBtn(row("data.json")), "click"); await settle(12);
    expect([...got]).toEqual([raw]);
    expect(got.via, "already read: the usual copy").toEqual(["writeText"]);
    expect(reads(ID_JSON)).toBe(1);
  });

  it.each([[true], [false]])("over the 1 MiB cap, or gone, ClipboardItem %s: nothing is copied, the note says why, the button says Copy failed", async (item) => {
    setFiles([file(ID.big, "huge.txt", "document", 2 * 1024 * 1024), file(ID_GONE, "missing.txt", "document", 10)]);
    await mount(); await open();
    const got = clipboard({ item });
    fire(copyBtn(row("huge.txt")), "click"); await settle(12);
    expect([[...got], text(row("huge.txt").querySelector(".tf-note")), text(copyBtn(row("huge.txt")))]).toEqual([[], "This file is too large to show here. Download it.", "Copy failed"]);
    expect(reads(ID.big), "over the cap: never fetched").toBe(0);
    fire(copyBtn(row("missing.txt")), "click"); await settle(12);
    expect([got.length, text(row("missing.txt").querySelector(".tf-note")), text(copyBtn(row("missing.txt")))]).toEqual([0, "This file is no longer available.", "Copy failed"]);
  });

  it("the button goes back to Copy after a moment", async () => {
    setFiles([file(ID.md, "notes.md", "document", 5)]);
    FILE_BODIES.set(ID.md, "# Hi");
    await mount(); await open();
    clipboard({ item: false });
    fire(copyBtn(row("notes.md")), "click"); await settle(12);
    expect(text(copyBtn(row("notes.md")))).toBe("Copied");
    await new Promise((r) => setTimeout(r, 1300)); await settle(4);
    expect(text(copyBtn(row("notes.md")))).toBe("Copy");
  });

  it("Show pressed while Copy's read is on its way joins it (one fetch), and opens when it lands", async () => {
    setFiles([file(ID.md, "notes.md", "document", 20)]);
    await mount(); await open();
    const got = clipboard({ item: false });
    let release!: (body: string) => void;
    const prev = (globalThis as any).fetch;
    (globalThis as any).fetch = (path: string, o: any = {}) => {
      if (!path.startsWith("/ui/tasks/files/")) return prev(path, o);
      calls.push({ method: "GET", path, body: null });
      return new Promise((r) => { release = (body) => { const b = new TextEncoder().encode(body); r({ ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }); }; });
    };
    try {
      fire(copyBtn(row("notes.md")), "click"); await settle(4);
      fire(showBtn(row("notes.md")), "click"); await settle(4);
      release("# Joined\nbody"); await settle(12);
      expect([...got]).toEqual(["# Joined\nbody"]);
      expect(text(showBtn(row("notes.md")))).toBe("Hide");
      expect(row("notes.md").querySelector(".tf-body h1, .tf-body h2, .tf-body h3")).toBeTruthy();
      expect(reads(ID.md)).toBe(1);
    } finally { (globalThis as any).fetch = prev; }
  });

  it("a write refused at once, then a read that fails, leaves no unhandled rejection; Copy failed", async () => {
    setFiles([file(ID.md, "notes.md", "document", 20)]);
    await mount(); await open();
    clipboard({ item: true });
    (globalThis.navigator as any).clipboard.write = async () => { throw new Error("NotAllowedError"); };   // refuses before reading the blob
    let fail!: () => void;
    const prev = (globalThis as any).fetch;
    (globalThis as any).fetch = (path: string, o: any = {}) => path.startsWith("/ui/tasks/files/")
      ? new Promise((r) => { fail = () => r({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }); })
      : prev(path, o);
    const unhandled: unknown[] = [], on = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", on);
    try {
      fire(copyBtn(row("notes.md")), "click"); await settle(4);
      fail(); await settle(12);
      await new Promise((r) => setTimeout(r, 20));
      expect([unhandled, text(copyBtn(row("notes.md")))]).toEqual([[], "Copy failed"]);
    } finally { process.off("unhandledRejection", on); (globalThis as any).fetch = prev; }
  });

  it.each([[true], [false]])("Prism #5175: a Copy whose card is left while its file is read writes nothing; ClipboardItem %s: B's copy stays on the clipboard", async (item) => {
    const ID_A = "8".repeat(32), ID_B = "9".repeat(32);
    setFiles([file(ID_A, "a.md", "document", 10), file(ID_B, "b.md", "document", 10)]);
    FILE_BODIES.set(ID_B, "# B body");
    await mount(); await open();
    const got = clipboard({ item });
    let releaseA!: () => void;
    const prev = (globalThis as any).fetch;
    (globalThis as any).fetch = (path: string, o: any = {}) => {
      if (path !== `/ui/tasks/files/${ID_A}`) return prev(path, o);
      calls.push({ method: "GET", path, body: null });
      return new Promise((r) => { releaseA = () => { const b = new TextEncoder().encode("# A body"); r({ ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }); }; });
    };
    try {
      fire(copyBtn(row("a.md")), "click"); await settle(4);
      await mount(); await open();                                   // A's card left the page (and came back as a new one)
      fire(copyBtn(row("b.md")), "click"); await settle(12);
      expect([...got]).toEqual(["# B body"]);
      releaseA(); await settle(12); await new Promise((r) => setTimeout(r, 20));
      expect([...got], "A, read after its card left, never reaches the clipboard").toEqual(["# B body"]);
    } finally { (globalThis as any).fetch = prev; }
  });

  it("Prism #5175: only the newest Copy says how it went — an older one finishing later doesn't overwrite it", async () => {
    setFiles([file(ID.md, "notes.md", "document", 10)]);
    FILE_BODIES.set(ID.md, "# Notes");
    await mount(); await open();
    clipboard({ item: true });
    let releaseWrite!: () => void;
    const gate = new Promise<void>((r) => { releaseWrite = r; });
    const clip = (globalThis.navigator as any).clipboard;
    clip.write = async (items: any[]) => { await items[0].data["text/plain"]; await gate; };   // the first Copy's write is slow
    clip.writeText = async () => { throw new Error("NotAllowedError"); };                     // the second Copy fails at once
    fire(copyBtn(row("notes.md")), "click"); await settle(12);
    fire(copyBtn(row("notes.md")), "click"); await settle(12);
    expect(text(copyBtn(row("notes.md")))).toBe("Copy failed");
    releaseWrite(); await settle(12);
    expect(text(copyBtn(row("notes.md"))), "the older Copy finished last: it says nothing").toBe("Copy failed");
  });

  it("Traditional Chinese: 複製, then 已複製", async () => {
    setFiles([file(ID.md, "notes.md", "document", 5)]);
    FILE_BODIES.set(ID.md, "# Hi");
    i18n.setLang("zh-TW", { store: false });
    await mount(); await open();
    clipboard({ item: false });
    expect(text(copyBtn(row("notes.md")))).toBe("複製");
    fire(copyBtn(row("notes.md")), "click"); await settle(12);
    expect(text(copyBtn(row("notes.md")))).toBe("已複製");
  });
});

describe("the sheet: nothing covers text, every control is a 44px box on a phone, a running preview has a box of its own", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/ui/shared/task-board.css", import.meta.url)), "utf8");
  const PHONE = "@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) {";
  /** The body of every phone block (the canonical query), joined. */
  const phone = [...css.matchAll(/@media \(max-width: 899px\), \(pointer: coarse\) and \(max-height: 500px\) and \(max-width: 1023px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
  const decl = (sel: string, from: string) => { const m = new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(from); return m ? m[1]!.replace(/\s+/g, " ").trim() : null; };

  it("the Edit icon button sits in a normal-flow flex heading row (.tc-field-head) so it never covers prose or overflows, with a 44px touch box on phone/touch", () => {
    expect(css).toContain(PHONE);
    const head = decl(".tp .tc-field-head", css) ?? "";
    expect(head, "independent flex heading row above the body").toMatch(/display: flex; align-items: center; justify-content: space-between/);
    const edit = decl(".tc-md-edit", css) ?? "";
    expect(edit, "normal-flow button: never position: absolute over prose").not.toMatch(/position: absolute/);
    expect(edit, "no negative offsets that could overlap text or overflow the field").not.toMatch(/top: -|right: -|margin: -/);
    expect(decl(".tp .tc-md-wrap .tc-text", css), "no 64px permanent right gutter on prose").toMatch(/padding-right: var\(--s-2\)/);
    expect(decl(".tp .tc-field-head", phone), "phone heading row reserves full 44px height above prose").toMatch(/min-height: var\(--tap\)/);
    expect(decl(".tc-md-edit", phone), "a phone: visible lightweight icon with 44px touch box").toMatch(/opacity: 1; width: var\(--tap\); height: var\(--tap\)/);
    expect(decl(".tc-md-edit", phone), "a phone: no negative offsets over text or outside field").not.toMatch(/top: -|right: -|margin: -/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{ \.tp \.tc-field-head \{ min-height: var\(--tap\); \} \.tc-md-edit \{ opacity: 1; width: var\(--tap\); height: var\(--tap\); \} \}/);
  });

  it("a running preview's bar (Stop preview, the mark that it is a preview) is sticky at the top of the scrolling page, opaque and above the frame, and stays a 44px box on a phone", () => {
    const bar = decl(".tf-actions.tf-live", css) ?? "";
    expect(bar).toMatch(/position: sticky; top: 0;/);
    expect(bar, "above the frame, opaque (the frame must not show through it)").toMatch(/z-index: [1-9]\d*;.*background: var\(--bg\)/);
    expect(decl(".tf-live-mark", css), "the mark is a token-coloured pill").toMatch(/background: var\(--warn-bg\); color: var\(--warn\)/);
    expect(decl(".tf-dl, .tf-actions .btn, .tf-more", phone), "the Stop preview button is a .btn in .tf-actions: 44px on a phone").toMatch(/min-height: var\(--tap\)/);
    expect(css, "the bar is the card's own rule: the chat's preview rules (pv-*) are not changed here").not.toMatch(/\.pv-[a-z-]+[^{]*\.tf-live|\.tf-live[^{]*\.pv-/);
  });

  it("the Edit icon button uses tokens only and keeps a 44px touch target on phone", () => {
    const edit = decl(".tc-md-edit", css) ?? "";
    expect(edit).toContain("color: var(--text-3)");
    expect(edit, "tokens only").not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl/i);
    expect(decl(".tc-md-edit", phone)).toMatch(/width: var\(--tap\); height: var\(--tap\)/);
  });

  it("the file row's controls are 44px boxes on a phone; the card's preview has a fixed box, not the automatic strip", () => {
    expect(decl(".tf-dl, .tf-actions .btn, .tf-more", phone)).toMatch(/min-height: var\(--tap\)/);
    expect(decl(".tf-holder:not(:empty)", css)).toMatch(/display: flex; flex-direction: column; height: min\(75vh, 640px\); min-height: 260px/);
  });
});
