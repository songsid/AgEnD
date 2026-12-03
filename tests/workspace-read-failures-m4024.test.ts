/**
 * M-4024 / M-4025: Files & changes over a faked /ui/workspace (the real modules).
 * - M-4024: a 200 whose body breaks off after the headers is a failed read in Changes, Files and the viewer (never a
 *   crash on the missing body), and Refresh then reads it again.
 * - Prism on #4701: a whole 200 body without the shape its view reads ({}, [], a repo without files, a file without
 *   kind) is a failed read too.
 * - M-4025: a failed first listing of Files shows the failure, not loading rows forever, and Refresh lists the folder.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

let panel: any, pp: any, i18n: any, store: any;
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
  i18n = await import("/assets/app-i18n.js");
  store = await import("/assets/app-store.js");
  panel.boot({ stream: { on() {} }, boot: { dashboardOrigin: "http://127.0.0.1:19280", previewOrigin: "", previewBoot: "", previewReason: "" }, deps: { fetch: () => new Promise(() => {}) } });
  store.appStore.set({ ready: true, instances: [{ name: "w", status: "running" }] });
  base.restore();
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  pp.closePanel();
  await current?.unmount();
  panel.store.state.msgs.w = [];
  i18n.setLang("en", { store: false });
  current?.restore();
  current = null;
});

const CHANGES = { repo: true, branch: "main", hiddenCount: 0, cut: { files: false, bytes: false }, files: [{ path: "src/a.ts", status: "M", adds: 1, dels: 0 }], patch: "" };
const LIST = { path: "", cut: false, entries: [{ name: "a.ts", type: "file", size: 6, hidden: false }] };
const FILE = { kind: "text", path: "a.ts", size: 6, text: "hello\n" };
/** A real 200 Response whose body stream errors after part of the JSON: the connection dropped mid-body. */
function broken(): Response {
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"repo":true,"fi')); c.error(new Error("socket hang up")); } });
  return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
}
type Mode = "ok" | "broken" | 503 | { body: unknown };
const modes: Record<string, Mode> = {};
function serve() {
  globalThis.fetch = vi.fn(async (url: string) => {
    const op = new URL(url, "http://x").searchParams.get("op") ?? "";
    const mode = modes[op] ?? "ok";
    if (mode === "broken") return broken();
    if (mode === 503) return new Response(JSON.stringify({ error: "failed" }), { status: 503 });
    if (typeof mode === "object") return new Response(JSON.stringify(mode.body), { status: 200 });
    const body = op === "changes" ? CHANGES : op === "list" ? LIST : op === "file" ? FILE : op === "follow" ? { supported: true, running: true, turn: 1, steps: [], last: 0 } : null;
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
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
const settleAll = async () => { for (let i = 0; i < 12; i++) { await new Promise((r) => setTimeout(r, 0)); await settle(); } };
async function openWs() { pp.openWorkspace({ key: "ws:w", instance: "w" }); await settleAll(); }
const alertText = (doc: any) => doc.querySelector(".ws-body [role=alert]")?.textContent ?? null;
const tabs = (doc: any) => [...doc.querySelectorAll(".ws-panel [role=tab]")] as any[];
const refresh = async (doc: any) => { doc.querySelector(".ws-panel .ws-refresh").click(); await settleAll(); };
const FAILED = "Couldn't read it. Try Refresh.";
const NO_REPO = "This folder is not a git repository, so there are no changes to show. Files still works.";

describe("Workspace read failures (M-4024, M-4025)", () => {
  it("M-4024: a 200 whose body breaks off fails Changes, Files and the viewer recoverably; Refresh reads them again", async () => {
    for (const k of Object.keys(modes)) delete modes[k];
    serve(); modes.changes = "broken";
    const doc = await chat();
    await openWs();
    expect(alertText(doc)).toBe(FAILED);
    modes.changes = "ok"; await refresh(doc);
    expect(alertText(doc)).toBeNull();
    expect(doc.querySelector(".ws-summary").textContent).toBe("1 changed files on main");

    modes.list = "broken";
    tabs(doc)[1].click(); await settleAll();
    expect(alertText(doc)).toBe(FAILED);
    modes.list = "ok"; await refresh(doc);
    expect([...doc.querySelectorAll(".ws-entry .ws-name")].map((e: any) => e.textContent)).toEqual(["a.ts"]);

    modes.file = "broken";
    doc.querySelector(".ws-entry .ws-entry-btn").click(); await settleAll();
    expect(doc.querySelector(".ws-viewer-head .ws-path").textContent).toBe("a.ts");
    expect(alertText(doc)).toBe(FAILED);
    modes.file = "ok"; await refresh(doc);
    expect(alertText(doc)).toBeNull();
    expect(doc.querySelector(".ws-text").textContent).toContain("hello");
  });

  it("M-4025: a refused first listing shows the failure instead of loading rows; Refresh then lists the folder", async () => {
    for (const k of Object.keys(modes)) delete modes[k];
    serve(); modes.list = 503;
    const doc = await chat();
    await openWs();
    expect(doc.querySelector(".ws-summary").textContent).toBe("1 changed files on main");
    tabs(doc)[1].click(); await settleAll();
    expect(alertText(doc)).toBe(FAILED);
    expect(doc.querySelector(".ws-body .skeleton, .ws-body [aria-busy=true]")).toBeNull();
    modes.list = "ok"; await refresh(doc);
    expect(alertText(doc)).toBeNull();
    expect([...doc.querySelectorAll(".ws-entry .ws-name")].map((e: any) => e.textContent)).toEqual(["a.ts"]);
  });

  it("a complete 200 body without the shape its view reads ({} or [] for a folder, a repo without files, a file without kind) fails; Refresh recovers", async () => {
    const entries = (doc: any) => [...doc.querySelectorAll(".ws-entry .ws-name")].map((e: any) => e.textContent);
    for (const bad of [{}, []]) {
      for (const k of Object.keys(modes)) delete modes[k];
      serve(); modes.list = { body: bad }; modes.changes = { body: bad };
      const doc = await chat();
      await openWs();
      expect(alertText(doc), JSON.stringify(bad)).toBe(FAILED);
      modes.changes = "ok"; await refresh(doc);
      expect(doc.querySelector(".ws-summary").textContent).toBe("1 changed files on main");
      tabs(doc)[1].click(); await settleAll();
      expect(alertText(doc), JSON.stringify(bad)).toBe(FAILED);
      modes.list = "ok"; await refresh(doc);
      expect(entries(doc)).toEqual(["a.ts"]);
      modes.list = { body: bad }; await refresh(doc);                  // a later bad listing replaces it with the failure
      expect(alertText(doc), JSON.stringify(bad)).toBe(FAILED);
      modes.list = "ok"; await refresh(doc);
      expect(entries(doc)).toEqual(["a.ts"]);
      modes.file = { body: bad };
      doc.querySelector(".ws-entry .ws-entry-btn").click(); await settleAll();
      expect(alertText(doc), JSON.stringify(bad)).toBe(FAILED);
      modes.file = "ok"; await refresh(doc);
      expect(doc.querySelector(".ws-text").textContent).toContain("hello");
      pp.closePanel(); await current?.unmount(); current?.restore(); current = null;
    }
  });

  it("Changes: a literal {} or a repo without files fails; an explicit repo:false still says there is no repository", async () => {
    for (const k of Object.keys(modes)) delete modes[k];
    serve(); modes.changes = { body: { repo: true } };
    const doc = await chat();
    await openWs();
    expect(alertText(doc)).toBe(FAILED);
    modes.changes = { body: { repo: false } }; await refresh(doc);
    expect(alertText(doc)).toBeNull();
    expect(doc.querySelector(".ws-body .pv-note").textContent).toBe(NO_REPO);
    modes.changes = { body: {} }; await refresh(doc);
    expect(alertText(doc)).toBe(FAILED);
    modes.changes = "ok"; await refresh(doc);
    expect(doc.querySelector(".ws-summary").textContent).toBe("1 changed files on main");
  });
});
