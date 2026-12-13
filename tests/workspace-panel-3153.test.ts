/**
 * #3153 P1: the Files & changes side panel in the chat (the real modules: panel-chat.js mounting the thread and the
 * panel, workspace-panel.js), over a faked /ui/workspace: Changes by default — the file list with status, counts and
 * the reason a diff is not shown (hidden, binary, too large), a file's diff on a click; Files — the tree, a text file
 * with line numbers, an image by its own URL, why other files are not shown; "not offered" said in words; read again
 * when the agent replies; the menu entry absent over the public link and for an agent on another machine.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_LIMITS, workspaceChanges } from "../src/agent-workspace.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

let panel: any, pp: any, wsp: any, i18n: any, store: any;
const sent: any[] = [];
let refuse = false, loseResponse = false;
let current: AppPage | null = null;
const realFetch = globalThis.fetch;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  panel = await import("../src/ui/panel-chat.js");
  // @ts-expect-error — a JS module of the app, with no types
  pp = await import("../src/ui/preview-panel.js");
  // @ts-expect-error — a JS module of the app, with no types
  wsp = await import("../src/ui/workspace-panel.js");
  i18n = await import("/assets/app-i18n.js");
  store = await import("/assets/app-store.js");
  panel.boot({ stream: { on() {} }, boot: { dashboardOrigin: "http://127.0.0.1:19280", previewOrigin: "", previewBoot: "", previewReason: "" }, deps: { fetch: (url: string, options: any) => {
    if (url !== "/ui/send") return new Promise(() => {});
    expect(options.method).toBe("POST");
    sent.push(JSON.parse(options.body));
    if (loseResponse) throw new TypeError("Failed to fetch");
    return Promise.resolve({ json: async () => refuse ? { error: "refused" } : { sent: true } });
  } } });
  store.appStore.set({ ready: true, instances: [{ name: "w", status: "running" }] });
  base.restore();
});
afterEach(async () => {
  sent.length = 0; refuse = false; loseResponse = false;
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  pp.closePanel();
  await current?.unmount();
  panel.store.state.msgs.w = [];
  i18n.setLang("en", { store: false });
  current?.restore();
  current = null;
});

const CHANGES = { repo: true, branch: "main", hiddenCount: 1, cut: { files: false, bytes: false },
  files: [
    { path: "app.js", status: "modified", adds: 2, dels: 1, binary: false, hidden: false, untracked: false },
    { path: "notes.md", status: "untracked", adds: 1, dels: 0, binary: false, hidden: false, untracked: true },
    { path: ".env", status: "untracked", adds: null, dels: null, binary: false, hidden: true, untracked: true },
    { path: "logo.bin", status: "modified", adds: null, dels: null, binary: true, hidden: false, untracked: false },
    { path: "big.txt", status: "modified", adds: 900, dels: 0, binary: false, hidden: false, untracked: false, tooLarge: true },
  ],
  patch: "diff --git a/app.js b/app.js\nindex 1..2 100644\n--- a/app.js\n+++ b/app.js\n@@ -1,2 +1,3 @@\n-const a = 1;\n+const a = 2;\n console.log(a);\n+console.log('more');\n"
    + "diff --git a/notes.md b/notes.md\nnew file mode 100644\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1 @@\n+# New\n" };
const LIST = { path: "", cut: false, entries: [
  { name: "src", type: "dir", size: null, hidden: false }, { name: ".env", type: "file", size: 20, hidden: true },
  { name: "app.js", type: "file", size: 40, hidden: false }, { name: "escape.txt", type: "symlink", size: null, hidden: false }, { name: "logo.png", type: "file", size: 12, hidden: false }] };
let calls: string[] = [];
function serve(over: Record<string, [number, unknown]> = {}) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    calls.push(url);
    const q = new URL(url, "http://x").searchParams, key = `${q.get("op")}:${q.get("path") ?? ""}`;
    const [status, body] = over[key] ?? (q.get("op") === "changes" ? [200, CHANGES] : q.get("op") === "list" ? [200, LIST]
      : key === "file:app.js" ? [200, { kind: "text", path: "app.js", size: 40, text: "const a = 2;\nconsole.log(a);\n" }]
      : key === "file:logo.png" ? [200, { kind: "image", path: "logo.png", size: 12, mime: "image/png" }]
      : [404, { error: "not_found" }]);
    return { ok: status === 200, status, json: async () => body };
  }) as any;
}
async function chat() {
  current = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1" } });
  panel.store.state.msgs.w = [{ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "Hi.", ts: "2026-01-01T00:00:01Z" }];
  await current.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "one" }));
  const doc = current.document as any;
  const split = doc.querySelector(".chat-split"); if (split) split.clientWidth = 1200;
  return doc;
}
const settleAll = async () => { for (let i = 0; i < 8; i++) await settle(); };
async function openWs() { pp.openWorkspace({ key: "ws:w", instance: "w" }); await settleAll(); }
const tabBtn = (doc: any, i: number) => doc.querySelectorAll(".ws-panel .seg-inline button")[i];

describe("Files & changes (#3153 P1)", () => {
  it("opens on Changes: each file with its status and counts, why a diff is not shown, a diff on a click", async () => {
    serve();
    const doc = await chat();
    await openWs();
    const p = doc.querySelector(".ws-panel");
    expect(p).not.toBeNull();
    expect(tabBtn(doc, 0).getAttribute("aria-selected")).toBe("true");
    expect(p.querySelector(".ws-summary").textContent).toBe("5 changed files on main · 1 hidden");
    expect(p.querySelector(".ws-readonly").textContent).toContain("Read-only");
    const rows = [...p.querySelectorAll(".ws-change")] as any[];
    expect(rows.map((r) => r.querySelector(".ws-path").textContent)).toEqual(["app.js", "notes.md", ".env", "logo.bin", "big.txt"]);
    expect(rows.map((r) => r.querySelector(".ws-why")?.textContent ?? null)).toEqual([null, null, "hidden: may contain secrets", "binary", "too large to show"]);
    expect(rows[2].querySelector(".ws-change-head").disabled).toBe(true);        // no diff for a hidden file
    rows[0].querySelector(".ws-change-head").click(); await settleAll();
    const diff = rows[0].querySelector(".ws-diff");
    expect([...diff.querySelectorAll(".d-add")].map((s: any) => s.textContent)).toEqual(["+ const a = 2;\n", "+ console.log('more');\n"]);
    expect([...diff.querySelectorAll(".d-del")].map((s: any) => s.textContent)).toEqual(["- const a = 1;\n"]);
    expect(p.querySelector("iframe")).toBeNull();
  });

  it("expands real Git patches for Chinese and quoted filenames", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-paths-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
    // Windows forbids literal quotes in filenames; its panel still receives the same Git header format.
    const paths = process.platform === "win32" ? ["報告.md"] : ["報告.md", '備註"draft".md'];
    try {
      git("init", "-q");
      for (const name of paths) await writeFile(join(root, name), "before " + name + "\n");
      await writeFile(join(root, "大型.md"), "short\n");
      git("add", "--", ...paths, "大型.md");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "baseline");
      for (const name of paths) await writeFile(join(root, name), "after " + name + "\n");
      await writeFile(join(root, "大型.md"), "x".repeat(WORKSPACE_LIMITS.fileDiffBytes));
      const changes = await workspaceChanges({ root, state: null });
      expect(changes.files.find(f => f.path === "大型.md")?.tooLarge).toBe(true);
      serve({ "changes:": [200, changes] });
      const doc = await chat();
      await openWs();
      for (const name of paths) {
        const row = [...doc.querySelectorAll(".ws-change")].find(r => r.querySelector(".ws-path").textContent === name);
        const button = row.querySelector("button");
        expect(button.disabled).toBe(false);
        button.click();
        await settleAll();
        expect(row.querySelector(".ws-diff .d-add").textContent).toBe("+ after " + name + "\n");
        expect(row.querySelector(".ws-diff .d-del").textContent).toBe("- before " + name + "\n");
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("Files: the tree (hidden and links not openable), a text file with line numbers, an image by its own URL", async () => {
    serve();
    const doc = await chat();
    await openWs();
    tabBtn(doc, 1).click(); await settleAll();
    const entries = [...doc.querySelectorAll(".ws-entry")] as any[];
    expect(entries.map((e) => [e.querySelector(".ws-name").textContent, e.querySelector("button").disabled])).toEqual(
      [["src/", false], [".env", true], ["app.js", false], ["escape.txt", true], ["logo.png", false]]);
    entries[2].querySelector("button").click(); await settleAll();
    const code = doc.querySelector(".ws-text code");
    expect([...code.querySelectorAll(".ws-ln")].map((s: any) => s.textContent)).toEqual(["1", "2"]);
    expect(code.textContent).toContain("console.log(a);");
    doc.querySelector(".ws-viewer-head button").click(); await settleAll();
    ([...doc.querySelectorAll(".ws-entry")] as any[])[4].querySelector("button").click(); await settleAll();
    expect(doc.querySelector(".ws-image").getAttribute("src")).toBe("/ui/workspace?instance=w&op=image&path=logo.png");
    expect(calls.every((u) => u.startsWith("/ui/workspace?instance=w&op="))).toBe(true);
  });

  it("not offered (General, a coordinator): said in words; Refresh reads again", async () => {
    serve({ "changes:": [404, { error: "workspace_not_offered" }] });
    const doc = await chat();
    await openWs();
    expect(doc.querySelector(".ws-panel .pv-note[role=alert]").textContent).toContain("not available for this agent");
    const before = calls.length;
    doc.querySelector(".ws-refresh").click(); await settleAll();
    expect(calls.length).toBe(before + 1);
  });

  it("the agent's reply (the end of its turn) reads Changes again", async () => {
    serve();
    const doc = await chat();
    await openWs();
    const before = calls.filter((u) => u.includes("op=changes")).length;
    panel.store.ingest({ boot: "b", id: 2, instance: "w", sender: "w", role: "agent", text: "Done.", ts: "2026-01-01T00:00:02Z" });
    await new Promise((r) => setTimeout(r, 1700)); await settleAll();
    expect(calls.filter((u) => u.includes("op=changes")).length).toBeGreaterThan(before);
    void doc;
  });

  it("reviews a removed line, an added line, a file and the overall changes together without touching the composer", async () => {
    serve();
    const doc = await chat();
    const handle = "abcdef0123456789";
    vi.stubGlobal("AgendAuth", { sessionHandle: async () => handle });
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const reload = () => reviewDrafts(handle, "w", "head", "main").notes;
    const workspace = panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace");
    const open = async () => { workspace.onSelect(); await settleAll(); };
    const type = async (editor: any, value: string) => {
      editor.value = value;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      await settleAll();
    };
    await open();
    expect(doc.querySelector(".ws-send").disabled).toBe(true);
    const file = () => doc.querySelector(".ws-change");
    file().querySelector(".ws-change-head").click(); await settleAll();
    expect(file().querySelectorAll(".ws-line .ws-comment")).toHaveLength(3);
    expect([...file().querySelectorAll(".ws-old")].map((x: any) => x.textContent)).toEqual(["", "1", "", "2", ""]);
    expect([...file().querySelectorAll(".ws-new")].map((x: any) => x.textContent)).toEqual(["", "", "1", "2", "3"]);
    for (const [i, text] of ["Restore this", "Replace <script>alert(1)</script>"].entries()) {
      file().querySelectorAll(".ws-line .ws-comment")[i].click(); await settleAll();
      await type(file().querySelectorAll("textarea")[i], text);
    }
    expect(doc.querySelector(".ws-change.st-modified").textContent).toContain("Pending");
    expect(doc.querySelector(".ws-changes").textContent).toContain("This diff is incomplete");
    doc.querySelectorAll(".ws-file-head .ws-comment")[4].click(); await settleAll();
    await type(doc.querySelectorAll(".ws-change textarea")[2], "Cover this file");
    await type(doc.querySelector(".ws-changes > .ws-editor textarea"), "Overall note");
    // A fresh page has no live editor map and must reconstruct every anchor from localStorage.
    expect([...reload().values()]).toEqual([
      { path: "app.js", side: "removed", number: 1, code: "const a = 1;", text: "Restore this" },
      { path: "app.js", side: "added", number: 1, code: "const a = 2;", text: "Replace <script>alert(1)</script>" },
      { path: "big.txt", text: "Cover this file" }, { text: "Overall note" },
    ]);
    expect(reviewDrafts(handle, "w", "task", "main").notes.size).toBe(0);
    expect(reviewDrafts(handle, "w", "head", "other").notes.size).toBe(0);
    expect(reviewDrafts(handle, "other", "head", "main").notes.size).toBe(0);
    expect(reviewDrafts("another-admin", "w", "head", "main").notes.size).toBe(0);
    pp.closePanel(); await settleAll(); await open();
    expect(doc.querySelector(".ws-review-bar").textContent).toContain("2 outside this view");
    expect(doc.querySelector(".ws-send").textContent).toBe("Send comments (4)");
    const state = panel.store.state;
    state.drafts.w = "Unrelated text";
    state.pendingFiles.w = [{ name: "unrelated.txt" }];
    state.replies.w = { boot: "b", id: 1 };
    expect(sent).toHaveLength(0);
    refuse = true;
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent).toHaveLength(1);
    expect(reload().size).toBe(4);
    expect(doc.querySelector(".ws-send").textContent).toBe("Send comments (4)");
    expect(state.outgoing.w).toHaveLength(0);
    refuse = false;
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent).toHaveLength(2);
    expect(reload().size).toBe(0);
    expect([...current!.storage.keys()].some(k => k.startsWith("agend_review_v1:"))).toBe(false);
    const { clientId, ...body } = sent[1];
    expect(clientId).toBeTruthy();
    expect(body).toEqual({ instance: "w", message: expect.stringContaining("[Review · comments · 4 comments · branch main") });
    expect(body.message).toContain("app.js · old line 1 (removed)**\n```\nconst a = 1;\n```\nRestore this");
    expect(body.message).toContain("app.js · line 1 (added)");
    expect(body.message).toContain("big.txt · whole file");
    expect(body.message).toContain("Overall**\nOverall note");
    expect(state.drafts.w).toBe("Unrelated text");
    expect(state.pendingFiles.w[0].name).toBe("unrelated.txt");
    expect(state.replies.w.id).toBe(1);
    expect(doc.querySelector(".ws-send").disabled).toBe(true);
    expect(doc.querySelector(".ws-review").textContent).toContain("Sent to w");
    panel.store.ingest({ boot: "b", id: 3, instance: "w", sender: "me", role: "user", text: body.message, clientId, ts: "2026-01-01T00:00:03Z" });
    await settleAll();
    const card = doc.querySelector(".ws-review-card");
    expect(card.textContent).toContain("Review · 4 comments for w");
    expect(card.textContent).not.toContain("Please address");
    expect(card.querySelectorAll("section")).toHaveLength(4);
    expect(card.querySelector("script")).toBeNull();
    expect(card.textContent).toContain("<script>");
    pp.closePanel(); await settleAll();
    card.querySelector("button").click(); await settleAll();
    expect(doc.querySelector(".ws-send").disabled).toBe(true);
    state.drafts.w = ""; state.pendingFiles.w = []; delete state.replies.w;
  });

  it("retries byte-identically from a pre-opened tab and a reload when insertion orders differ", async () => {
    await chat();
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    // @ts-expect-error app JS
    const { reviewMessage } = await import("../src/ui/workspace-review.js");
    // @ts-expect-error app JS
    const { createChatStore } = await import("../src/ui/chat-store.js");
    const reload = () => reviewDrafts("admin", "w", "head", "main");
    const requests: string[] = [];
    const send = async (drafts: ReturnType<typeof reload>) => {
      const queue = createChatStore({
        t: i18n.t, toast: vi.fn(),
        fetch: async (_url: string, init: RequestInit) => {
          requests.push(String(init.body));
          throw new TypeError("Failed to fetch");
        },
      });
      const format = (rows: unknown[], head: string) => reviewMessage("w", "main", rows, undefined, head);
      expect(await queue.sendReview("w", drafts, format, undefined, requests.length ? "22222222" : "11111111")).toBe(false);
    };
    const x = { path: "X" }, y = { path: "Y" };
    const first = reload();
    first.edit(x, "");
    first.edit(y, "Second");
    first.edit(x, "First");
    const openedBeforeSend = reload();
    expect([...openedBeforeSend.notes.values()]).toEqual([{ ...y, text: "Second" }, { ...x, text: "First" }]);
    await send(first);
    await send(openedBeforeSend);
    await send(reload());
    expect(requests).toHaveLength(3);
    const original = JSON.parse(requests[0]!);
    expect(original.message).toContain("**1. X · whole file**");
    expect(original.message).toContain("working folder on 11111111");
    expect(original.clientId).toBeTruthy();
    expect(requests.slice(1)).toEqual([requests[0], requests[0]]);

    // A stale tab with the same anchors must not adopt or overwrite a different batch.
    requests.length = 0;
    const stale = reload(), newer = reload();
    stale.edit(y, "Stale");
    newer.edit(y, "Newer");
    await send(newer);
    await send(stale);
    await send(reload());
    expect(JSON.parse(requests[1]!).clientId).not.toBe(JSON.parse(requests[0]!).clientId);
    expect(requests[2]).toBe(requests[0]);
  });

  it("restores edits after reload, clears deleted comments and preserves newer edits from another tab", async () => {
    await chat();
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const reload = () => reviewDrafts("admin", "w", "head");
    const file = { path: "a.js" };
    const before = reload();
    before.edit(file, "First");
    const sending = [...before.notes.values()];
    const id = "c" + "a".repeat(24), next = "c" + "b".repeat(24);
    expect(before.begin(id).clientId).toBe(id);
    const after = reload();
    expect(after.begin(next).clientId).toBe(id);
    expect([...after.notes.values()]).toEqual([{ ...file, text: "First" }]);
    after.edit(file, "Edited");
    expect(after.begin(next).clientId).toBe(next);
    before.sent(sending);
    expect([...reload().notes.values()]).toEqual([{ ...file, text: "Edited" }]);
    after.edit(file, null);
    expect(reload().notes.size).toBe(0);
    expect([...current!.storage.keys()].some(k => k.startsWith("agend_review_v1:"))).toBe(false);
    const missing = reviewDrafts(null, "w", "head");
    missing.edit(file, "Page only");
    expect(missing.notes.size).toBe(1);
    expect(reviewDrafts(null, "w", "head").notes.size).toBe(0);
  });

  it("opening an empty editor and deleting from a stale tab both preserve another tab's newer text", async () => {
    await chat();
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const reload = () => reviewDrafts("admin", "w", "head", "main");
    const a = reload(), b = reload(), file = { path: "a.js" };
    b.edit(file, "First");
    a.edit(file, "");
    expect([...reload().notes.values()]).toEqual([{ ...file, text: "First" }]);
    a.edit(file, null);
    const stale = reload();
    b.edit(file, "Newer");
    stale.edit(file, null);
    expect([...reload().notes.values()]).toEqual([{ ...file, text: "Newer" }]);
    stale.edit(file, "Old");
    b.edit(file, "Newest");
    stale.edit(file, "");
    expect([...reload().notes.values()]).toEqual([{ ...file, text: "Newest" }]);
  });

  it("a roster removal after reload purges unopened branches before the name is reused", async () => {
    await chat();
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const storage = current!.storage;
    vi.stubGlobal("localStorage", { ...localStorage, get length() { return storage.size; },
      key: (i: number) => [...storage.keys()][i] ?? null });
    const load = (name: string, branch: string) => reviewDrafts("admin", name, "head", branch);
    const w = { name: "w", status: "running" }, old = { name: "old", status: "running" };
    store.appStore.set({ instances: [w, old] });
    load("old", "a").edit({}, "Private A");
    load("old", "b").edit({ path: "x" }, "Private B");
    load("other", "a").edit({}, "Keep");
    // No open panel or live review map for old on this page.
    store.appStore.set({ instances: [w] });
    store.appStore.set({ instances: [w, { ...old }] });
    expect(load("old", "a").notes.size).toBe(0);
    expect(load("old", "b").notes.size).toBe(0);
    expect(load("other", "a").notes.size).toBe(1);
    store.appStore.set({ instances: [w] });
  });

  it.each(["retry", "late echo", "edit"])("reconciles an accepted POST with a lost response and %s", async mode => {
    const changes = { ...CHANGES, branch: "topic-" + mode.replace(" ", "-") };
    serve({ "changes:": [200, changes] });
    const doc = await chat();
    panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace").onSelect();
    await settleAll();
    const type = async (value: string) => {
      const field = doc.querySelector(".ws-editor textarea");
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true })); await settleAll();
    };
    const start = sent.length;
    await type("First");
    loseResponse = true;
    doc.querySelector(".ws-send").click(); await settleAll();
    const first = sent[start];
    expect(first.clientId).toBeTruthy();
    expect(doc.querySelector(".ws-editor textarea").value).toBe("First");
    expect(doc.querySelector(".ws-send").disabled).toBe(false);
    const echo = async () => {
      panel.store.ingest({ boot: "b", id: 11, instance: "w", sender: "me", role: "user", text: first.message,
        clientId: first.clientId, ts: "2026-01-01T00:00:11Z" });
      await settleAll();
    };
    loseResponse = false;
    if (mode === "edit") await type("Edited");
    if (mode !== "retry") await echo();
    if (mode === "late echo") {
      expect(doc.querySelector(".ws-editor textarea").value).toBe("");
      expect(doc.querySelector(".ws-send").disabled).toBe(true);
      doc.querySelector(".ws-send").click(); await settleAll();
      expect(sent.length).toBe(start + 1);
      return;
    }
    if (mode === "edit") expect(doc.querySelector(".ws-editor textarea").value).toBe("Edited");
    doc.querySelector(".ws-send").click(); await settleAll();
    const second = sent[start + 1];
    if (mode === "edit") {
      expect(second.clientId).not.toBe(first.clientId);
      expect(second.message).toContain("Edited");
    } else {
      expect(second).toEqual(first);
      await type("Next review");
      await echo();
      expect(doc.querySelector(".ws-editor textarea").value).toBe("Next review");
    }
  });

  it("keeps file, line and overall comments with their original branch across refresh and reopen", async () => {
    const response: [number, unknown] = [200, { ...CHANGES, branch: "topic-a" }];
    serve({ "changes:": response });
    const doc = await chat();
    const workspace = panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace");
    workspace.onSelect(); await settleAll();
    doc.querySelector(".ws-change-head").click(); await settleAll();
    doc.querySelector(".ws-line .ws-comment").click(); await settleAll();
    doc.querySelector(".ws-file-head .ws-comment").click(); await settleAll();
    const type = async (field: any, text: string) => {
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true })); await settleAll();
    };
    for (const [index, field] of [...doc.querySelectorAll(".ws-editor textarea")].entries()) await type(field, "Only A " + index);
    expect(doc.querySelector(".ws-send").textContent).toBe("Send comments (3)");
    response[1] = { ...CHANGES, branch: "topic-b", patch: CHANGES.patch.replace("-const a = 1;", "-different") };
    doc.querySelector(".ws-refresh").click(); await settleAll();
    expect(doc.querySelector(".ws-send").disabled).toBe(true);
    expect(doc.querySelectorAll(".ws-editor textarea")).toHaveLength(1);
    await type(doc.querySelector(".ws-editor textarea"), "Only B");
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent.at(-1).message).toContain("branch topic-b");
    expect(sent.at(-1).message).not.toContain("Only A");
    pp.closePanel(); await settleAll();
    response[1] = { ...CHANGES, branch: "topic-a" };
    workspace.onSelect(); await settleAll();
    expect(doc.querySelector(".ws-send").textContent).toBe("Send comments (3)");
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent.at(-1).message).toContain("branch topic-a");
    expect(sent.at(-1).message.match(/Only A/g)).toHaveLength(3);
    expect(sent.at(-1).message).not.toContain("Only B");
  });

  it.each([1, 2, 3])("uses a longer fence for a closing run indented %i spaces", async spaces => {
    // @ts-expect-error app JS
    const { reviewMessage, reviewCard } = await import("../src/ui/workspace-review.js");
    const code = " ".repeat(spaces) + "```  ";
    const message = reviewMessage("w", "main", [{ path: "a", side: "added", number: 2, code, text: "Fix" }]);
    expect(message).toContain("````\n" + code + "\n````\nFix");
    expect(reviewCard(message, "w", String)).toContain("<code>" + code + "</code>");
  });

  it("defers an incoming revision while editing, then keeps an unseen note editable until deleted", async () => {
    const response: [number, unknown] = [200, CHANGES];
    serve({ "changes:": response });
    const doc = await chat();
    panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace").onSelect();
    await settleAll();
    doc.querySelector(".ws-change-head").click(); await settleAll();
    doc.querySelector(".ws-line .ws-comment").click(); await settleAll();
    const input = doc.querySelector(".ws-change textarea");
    input.value = "Check again";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settleAll();
    input.focus();
    response[0] = 503;
    panel.store.ingest({ boot: "b", id: 4, instance: "w", sender: "w", role: "agent", text: "Updating.", ts: "2026-01-01T00:00:04Z" });
    await new Promise(r => setTimeout(r, 1700)); await settleAll();
    expect(doc.querySelector(".ws-refresh-error")).not.toBeNull();
    expect(doc.querySelector(".ws-change textarea")).toBe(input);
    expect(input.value).toBe("Check again");
    response[0] = 200;
    response[1] = { ...CHANGES, patch: "", files: [] };
    panel.store.ingest({ boot: "b", id: 5, instance: "w", sender: "w", role: "agent", text: "Changed.", ts: "2026-01-01T00:00:05Z" });
    await new Promise(r => setTimeout(r, 1700)); await settleAll();
    expect(doc.querySelector(".ws-refresh-error")).toBeNull();
    expect(doc.querySelector(".ws-stale").textContent).toContain("The agent changed these files");
    expect(doc.querySelector(".ws-change textarea")).toBe(input);
    doc.querySelector(".ws-stale button").click(); await settleAll();
    expect(doc.querySelector(".ws-stale")).toBeNull();
    expect(doc.querySelector(".ws-review-bar").textContent).toContain("1 outside this view");
    expect(doc.querySelector(".ws-editor textarea").value).toBe("Check again");
    doc.querySelector(".ws-editor button").click(); await settleAll();
    expect(doc.querySelector(".ws-send")).toBeNull();
  });

  it("renders fenced source and untrusted names literally, and leaves incomplete reviews alone", async () => {
    // @ts-expect-error app JS
    const { reviewMessage, reviewCard } = await import("../src/ui/workspace-review.js");
    const text = reviewMessage("w", "<branch>", [{ path: "<file>", side: "added", number: 1, code: "```", text: "Hello\nworld" }]);
    const escape = (s: string) => s.replaceAll("<", "&lt;");
    expect(text).toContain("````\n```\n````");
    expect(reviewCard(text, "w", escape)).toContain("Review · 1 comment for w");
    expect(reviewCard(text, "w", escape)).not.toMatch(/<file>|<branch>/);
    expect(reviewCard(text, "z", escape)).toBe("");
    expect(reviewCard(text.slice(0, -1), "w", escape)).toBe("");
    expect(reviewCard(text.replace("1 comment", "2 comments"), "w", escape)).toBe("");
    i18n.setLang("zh-TW", { store: false });
    expect(reviewCard(text, "w", escape)).toContain("第 1 行（新增）");
  });

  it("preserves hunk coordinates for header-like source lines and detects incomplete hunks", () => {
    const lines = wsp.sectionsOf("diff --git a/a b/a\n@@ -8 +9 @@\n--- x\n+++ y\n\\ No newline at end of file\n@@ -14,0 +16 @@\n+x\n").get("a");
    const diff = wsp.numbered(lines);
    expect(diff.complete).toBe(true);
    expect(diff.rows[1]).toMatchObject({ text: "-- x", old: 8 });
    expect(diff.rows[2]).toMatchObject({ text: "++ y", next: 9 });
    expect(diff.rows.at(-1)).toMatchObject({ next: 16 });
    expect(wsp.numbered(lines.slice(0, -1)).complete).toBe(false);
  });

  it("the patch is split per file into lines (headers dropped), as text", () => {
    const s = wsp.sectionsOf(CHANGES.patch);
    expect([...s.keys()]).toEqual(["app.js", "notes.md"]);
    expect(s.get("notes.md")).toEqual([{ t: "@", text: "@@ -0,0 +1 @@" }, { t: "+", text: "# New" }]);
  });

  it("its words come from its own module: an older chat-strings.js (cached by Log or Details) never leaves a raw key", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/ui/shared/chat-strings.js", "utf8")).not.toMatch(/\bws[A-Z]/);
    expect(readFileSync("src/ui/workspace-panel.js", "utf8")).toContain('import "./workspace-strings.js";');
    serve();
    const doc = await chat();
    await openWs();
    expect([...doc.querySelectorAll(".ws-panel .seg-inline button")].map((b: any) => b.textContent)).toEqual(["Changes", "Files"]);
  });

  it("zh-TW", async () => {
    serve();
    i18n.setLang("zh-TW", { store: false });
    const doc = await chat();
    await openWs();
    expect([...doc.querySelectorAll(".ws-panel .seg-inline button")].map((b: any) => b.textContent)).toEqual(["變更", "檔案"]);
    expect(doc.querySelector(".ws-summary").textContent).toBe("5 個檔案有變更（main） · 1 個已隱藏");
  });
});

it("switches comparison, separates drafts and sends the selected task and commit in the review", async () => {
  const comparison = { workspace: "f123456789abcdef", folder: "work", base: "head", sha: "abcd1234", head: "abcd1234", fork: "11111111", task: { code: "M-1", sha: "22222222" } };
  const response: Record<string, [number, unknown]> = { "changes:": [200, { ...CHANGES, comparison }] };
  serve(response);
  const doc = await chat();
  panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace").onSelect();
  await settleAll();
  const field = () => doc.querySelector(".ws-changes > .ws-editor textarea");
  const pick = async (base: string, sha: string, workspace = comparison.workspace) => {
    response["changes:"] = [200, { ...CHANGES, comparison: { ...comparison, base, sha, workspace } }];
    const select = doc.querySelector(".ws-base select");
    select.value = base;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settleAll();
    expect(calls.at(-1)).toContain("&base=" + encodeURIComponent(base));
  };
  expect(doc.querySelector(".ws-base").textContent).toContain("origin/main");
  await pick("task", "22222222");
  field().value = "Task note";
  field().dispatchEvent(new Event("input", { bubbles: true }));
  await settleAll();
  // Same folder name, branch, task and commit in a different worktree.
  await pick("task", "22222222", "abcdef1234567890");
  expect(field().value).toBe("");
  await pick("ref:origin/main", "11111111");
  expect(field().value).toBe("");
  await pick("task", "22222222");
  expect(field().value).toBe("Task note");
  doc.querySelector(".ws-send").click();
  await settleAll();
  expect(sent[0].message).toContain("branch main in w (work · f1234567)");
  expect(sent[0].message).toContain("base #M-1 22222222 → working folder on abcd1234");
  // @ts-expect-error app JS
  const { reviewCard } = await import("../src/ui/workspace-review.js");
  expect(reviewCard(sent[0].message, "w", String)).toContain("Since this task started (#M-1)");
});

it.each([null, { code: "M-2", sha: null }])("explains a missing task baseline (%j) and a missing local fork", async task => {
  serve({ "changes:": [200, { ...CHANGES, comparison: { base: "head", task, fork: null } }] });
  const doc = await chat();
  panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace").onSelect();
  await settleAll();
  const picker = doc.querySelector(".ws-base");
  expect(picker.querySelectorAll("option[disabled]")).toHaveLength(2);
  expect(picker.textContent).toContain(task ? "No starting commit" : "hasn’t claimed a task");
  expect(picker.textContent).toContain("No common starting commit");
});

describe("review next step and moving lines (M-4480 P3)", () => {
  async function start(branch = "next-step", seed?: () => void) {
    // This suite shares a booted page. Start with a fresh agent map before seeding storage.
    store.appStore.set({ instances: [] });
    store.appStore.set({ instances: [{ name: "w", status: "running" }] });
    const comparison = { workspace: "ff11111122222222", folder: "desk", base: "task", head: "12345678abcd", sha: "abcde1234567", task: { code: "S-1" } };
    const body = { ...CHANGES, comparison, branch };
    serve({ "changes:": [200, body] });
    const doc = await chat();
    vi.stubGlobal("AgendAuth", { sessionHandle: async () => "admin" });
    seed?.();
    panel.chatAgentMenuItems({ name: "w", inst: { name: "w" }, wide: true }).find((m: any) => m?.key === "workspace").onSelect();
    await settleAll();
    const type = async (field: any, text: string) => {
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await settleAll();
    };
    return { doc, body, type };
  }

  it("opens the tapped line above the phone keyboard and keeps its text in the review", async () => {
    const { doc, type } = await start("phone");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const view = Object.assign(doc.createElement("div"), { height: 800, offsetTop: 0 });
    Object.defineProperties(window, { visualViewport: { value: view, configurable: true }, innerHeight: { value: 800, configurable: true } });
    const unlisten = vi.spyOn(view, "removeEventListener");
    doc.querySelector(".ws-change-head").click(); await settleAll();
    const tap = async (i: number) => {
      doc.querySelectorAll(".ws-line .ws-comment")[i].click(); await settleAll();
      return doc.querySelector(".ws-sheet");
    };
    const sheet = await tap(1);
    expect(sheet.open).toBe(true);
    expect(sheet.querySelector("code").textContent).toBe("const a = 2;");
    expect(doc.activeElement).toBe(sheet.querySelector("textarea"));
    view.height = 400; view.offsetTop = 24;
    view.dispatchEvent(new Event("resize"));
    expect(sheet.style["--ws-bottom"]).toBe("376px");
    await type(sheet.querySelector("textarea"), "R");
    await type(sheet.querySelector("textarea"), "Review on phone");
    sheet.querySelector("button").click(); await settleAll();
    expect(sheet.open).toBe(false);
    expect(unlisten).toHaveBeenCalledTimes(2);
    expect(doc.querySelector(".ws-editor textarea").value).toBe("Review on phone");
    expect((await tap(0)).querySelector("code").textContent).toBe("const a = 1;");
    expect(sheet.querySelector("textarea").value).toBe("");
    sheet.dispatchEvent(new Event("cancel")); await settleAll();
    expect((await tap(1)).querySelector("textarea").value).toBe("Review on phone");
    await type(sheet.querySelector("textarea"), "Review on phone again");
    sheet.dispatchEvent(new Event("cancel")); await settleAll();
    const inline = doc.querySelectorAll(".ws-line .ws-comment")[1].parentNode.parentNode.querySelector("textarea");
    expect(inline.value).toBe("Review on phone again");
    await type(inline, inline.value + " and inline");
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toContain("line 1 (added)");
    expect(sent[0].message).toContain("Review on phone again and inline");
  });

  it.each([8, 0])("updates both phone labels after editing a restored retry at position %i", async position => {
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const id = "c" + "b".repeat(24);
    const { doc, type } = await start("phone-retry", () => {
      const saved = reviewDrafts("admin", "w", "ff11111122222222:task:S-1:abcde1234567", "phone-retry");
      saved.edit({ path: "app.js", side: "added", code: "const a = 2;", number: 1 }, "Old");
      saved.begin(id, "abcdef01", () => position);
    });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    doc.querySelector(".ws-change-head").click(); await settleAll();
    doc.querySelectorAll(".ws-line .ws-comment")[1].click(); await settleAll();
    const sheet = doc.querySelector(".ws-sheet"), field = sheet.querySelector("textarea");
    const labels = () => [sheet.querySelector("strong").textContent, field.getAttribute("aria-label")];
    for (const label of labels()) expect(label).toContain(position ? "Line 8" : "This line may have moved.");
    await type(field, "Edited");
    expect(labels()).toEqual(["app.js · Line 1 (added)", "app.js · Line 1 (added)"]);
    sheet.querySelector("button").click(); await settleAll();
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent[0].clientId).not.toBe(id);
    expect(sent[0].message).toContain("line 1 (added)**");
    expect(sent[0].message).toContain("Edited");
  });

  it("observes another tab’s comments and checks again at submit before the storage event", async () => {
    const { doc, type } = await start("other-tab");
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const other = reviewDrafts("admin", "w", "ff11111122222222:task:S-1:abcde1234567", "other-tab");
    const change = async () => { window.dispatchEvent(new Event("storage")); await settleAll(); };
    doc.querySelector(".ws-good").click(); await settleAll();
    await type(doc.querySelector(".ws-next input"), "Continue");
    const submit = async () => {
      doc.querySelector(".ws-next").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settleAll();
    };
    other.edit({}, "Hold on");
    await submit();
    expect(sent).toHaveLength(0);
    expect(doc.querySelector(".ws-good").disabled).toBe(true);
    other.edit({}, null); await change();
    expect(doc.querySelector(".ws-next button").disabled).toBe(false);
    other.edit({}, "Still reviewing"); await change();
    expect(doc.querySelector(".ws-next button").disabled).toBe(true);
    await submit();
    expect(sent).toHaveLength(0);
    other.edit({}, null); await change();
    await submit();
    expect(sent).toHaveLength(1);
  });

  it("displays the original retry after reload until an edit uses the live position and a fresh ID", async () => {
    // @ts-expect-error app JS
    const { reviewDrafts } = await import("../src/ui/workspace-review-drafts.js");
    const { doc, type } = await start("restored", () => {
      const saved = reviewDrafts("admin", "w", "ff11111122222222:task:S-1:abcde1234567", "restored");
      saved.edit({ path: "app.js", side: "added", code: "const a = 2;", number: 1 }, "Old");
      saved.begin("c" + "a".repeat(24), "abcdef01", () => 8);
    });
    doc.querySelector(".ws-change-head").click(); await settleAll();
    expect(doc.querySelector(".ws-editor strong").textContent).toContain("Line 8");
    expect(doc.querySelector(".ws-retry code").textContent).toContain("abcdef01");
    loseResponse = true;
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent[0].clientId).toBe("c" + "a".repeat(24));
    expect(sent[0].message).toContain("line 8 (added)");
    expect(sent[0].message).toContain("on abcdef01");
    loseResponse = false;
    await type(doc.querySelector(".ws-editor textarea"), "New");
    expect(doc.querySelector(".ws-editor strong").textContent).toContain("Line 1");
    expect(doc.querySelector(".ws-retry")).toBeNull();
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent[1].message).toContain("line 1 (added)");
    expect(sent[1].clientId).not.toBe(sent[0].clientId);
  });

  it("sends only a scoped next step and preserves its retry ID, with pending comments taking precedence", async () => {
    const { doc, type } = await start();
    const good = () => doc.querySelector(".ws-good");
    await type(doc.querySelector(".ws-editor textarea"), "Wait");
    expect(good().disabled).toBe(true);
    expect(doc.querySelector(".ws-review").textContent).toContain("Send or delete 1 comment first.");
    doc.querySelector(".ws-editor button").click(); await settleAll();
    good().click(); await settleAll();
    expect(sent).toHaveLength(0);
    expect(doc.querySelector(".ws-next button").disabled).toBe(true);
    await type(doc.querySelector(".ws-next input"), "Run <checks>");
    const submit = async () => {
      doc.querySelector(".ws-next").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settleAll();
    };
    loseResponse = true;
    await submit();
    loseResponse = false;
    await submit();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[0].message).toBe("[Review · looks good · branch next-step in w (desk · ff111111) · base #S-1 abcde123 → working folder on 12345678 + uncommitted]\n\nRun <checks>");
    expect(doc.querySelector(".ws-next")).toBeNull();
    // @ts-expect-error app JS
    const { reviewCard } = await import("../src/ui/workspace-review.js");
    const card = reviewCard(sent[0].message, "w", (s: string) => s.replaceAll("<", "&lt;"));
    expect(card).toContain("Looks good");
    expect(card).toContain("Run &lt;checks>");
    expect(card).not.toContain("[Review");
  });

  it.each(["unique", "duplicate", "missing"])("resolves a %s changed line on refresh and freezes the location for retries", async mode => {
    const { doc, body, type } = await start();
    doc.querySelector(".ws-change-head").click(); await settleAll();
    doc.querySelectorAll(".ws-line .ws-comment")[1].click(); await settleAll();
    await type(doc.querySelector(".ws-change textarea"), "Check the value");
    const changed = mode === "missing" ? "+other" : "+const a = 2;";
    body.patch = "diff --git a/app.js b/app.js\n@@ -0,0 +8,2 @@\n" + changed + "\n" + (mode === "duplicate" ? changed : "+second") + "\n";
    doc.querySelector(".ws-refresh").click(); await settleAll();
    const label = doc.querySelector(".ws-editor strong").textContent;
    if (mode === "unique") expect(label).toContain("Line 8 (added)");
    else expect(label).toContain("This line may have moved.");
    loseResponse = true;
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent[0].message).toContain(mode === "unique" ? "line 8 (added)**" : "line 1 (added) (line may have moved)**");
    body.patch = CHANGES.patch;
    body.comparison.head = "99999999abcd";
    doc.querySelector(".ws-refresh").click(); await settleAll();
    expect(doc.querySelector(".ws-editor strong").textContent).toBe(label);
    expect(doc.querySelector(".ws-retry code").textContent).toContain("12345678");
    loseResponse = false;
    doc.querySelector(".ws-send").click(); await settleAll();
    expect(sent[1]).toEqual(sent[0]);
    // @ts-expect-error app JS
    const { reviewCard } = await import("../src/ui/workspace-review.js");
    expect(reviewCard(sent[0].message, "w", String)).toContain(mode === "unique" ? "Line 8" : "This line may have moved.");
  });
});
