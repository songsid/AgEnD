/**
 * M-4381 PR2 (leader 12-12, the run-4 proposal): the page reloads only when it can't be trusted — a new version, or a gap
 * its catch-up couldn't repair — and never on a timer. A reload never drops what the person was writing: each composer's
 * unsent text crosses it in this tab's sessionStorage, read once as the next page loads and removed at once (no stale
 * draft can come back). With files attached, a reload the person asks for asks first, and a quiet one never happens.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let p: AppPage, R: any, i18n: any;
beforeAll(async () => {
  p = page({ url: "http://localhost/ui/chat/w", storage: { agend_lang: "en" } });
  R = await import("/assets/page-reload.js");
  i18n = await import("/assets/app-i18n.js");
});
afterAll(() => p.restore());

const KEY = "agend.reload.v1";
/** A composer as the chat and the Hub's are, with what it holds now. */
function composer(id: string, held: { text?: string; files?: boolean; saved?: unknown; who?: string | null } = {}) {
  const got: unknown[] = [];
  const src = { id, save: () => held.saved ?? (held.text ? { text: held.text } : null), restore: (v: unknown) => got.push(v),
    unsent: () => ({ text: !!held.text, files: !!held.files }), who: async () => (held.who === undefined ? "session:A" : held.who) };
  return { src, got, held, off: R.registerDraftSource(src) as () => void };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
let offs: Array<() => void> = [];
beforeEach(async () => {
  for (const o of offs) o(); offs = [];
  // The Hub's drafts and session are module state: each test starts with none (a Back test's snapshot would otherwise be
  // restored into a later test's session).
  const hub = await import("/ui/js/hub-room-composer.js") as any;
  hub.forgetHubDrafts(); hub.setHubDraftSession?.(null);
  sessionStorage.removeItem(KEY); R.takeCarried();                   // a clean page each time
  document.querySelectorAll("dialog[open]").forEach((d: any) => d.remove());
  (document.activeElement as any)?.blur?.();
});

describe("M-4381 PR2: unsent text crosses a reload once, and is gone after", () => {
  it("kept before the reload with who it is for, handed back on the next page, and the stored copy removed as it is read", async () => {
    const a = composer("chat", { text: "half a thought" }); offs.push(a.off);
    await tick();                                                      // who the page is signed in as: known
    R.keepForNextPage();
    a.off();
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts).toEqual({ chat: { who: "session:A", v: { text: "half a thought" } } });
    R.takeCarried();                                                   // the next page loads
    expect(sessionStorage.getItem(KEY)).toBeNull();                    // removed at once, before anything is restored
    const b = composer("chat"); offs.push(b.off);
    await tick();
    expect(b.got).toEqual([{ text: "half a thought" }]);
    const c = composer("chat"); offs.push(c.off);                      // the same composer again (a remount): nothing twice
    await tick();
    expect(c.got).toEqual([]);
    R.takeCarried();                                                   // and a later page in this tab: nothing comes back
    const d = composer("chat"); offs.push(d.off);
    await tick();
    expect(d.got).toEqual([]);
  });
  it("#5160 leader: only the same signed-in person gets it back — another sign-in drops it, and an unknown one keeps nothing", async () => {
    const a = composer("chat", { text: "mine", who: "session:A" }); offs.push(a.off);
    await tick();
    R.keepForNextPage(); a.off();
    R.takeCarried();                                                   // the next page: signed in again (a new session)
    const b = composer("chat", { who: "session:B" }); offs.push(b.off);
    await tick();
    expect([b.got, sessionStorage.getItem(KEY)]).toEqual([[], null]); // dropped, and gone from storage
    b.off();
    const c = composer("chat", { who: "session:A" }); offs.push(c.off); // the same one after it: nothing left to come back
    await tick();
    expect(c.got).toEqual([]);
    c.off();
    const u = composer("chat", { text: "nobody known", who: null }); offs.push(u.off);
    await tick();
    R.keepForNextPage();
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts).toEqual({});   // no person: nothing is kept
  });
  it("sent before any reload: nothing was stored, so nothing can come back", async () => {
    const a = composer("chat", { text: "" }); offs.push(a.off);       // the message went: the composer holds nothing
    await tick();
    R.keepForNextPage();
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts).toEqual({});
    R.takeCarried();
    const b = composer("chat"); offs.push(b.off);
    await tick();
    expect(b.got).toEqual([]);
  });
  it("a broken stored copy is dropped, never thrown", () => {
    sessionStorage.setItem(KEY, "{not json");
    expect(R.takeCarried()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});

describe("M-4381 PR2: idle, and the two kinds of reload", () => {
  it("idle only with nothing unsent, no dialog open and no one typing", () => {
    const c = composer("chat"); offs.push(c.off);
    expect(R.pageIdle()).toBe(true);
    c.held.text = "x"; expect(R.pageIdle()).toBe(false);
    c.held.text = ""; c.held.files = true; expect(R.pageIdle()).toBe(false);
    c.held.files = false;
    const dlg = document.createElement("dialog"); dlg.setAttribute("open", ""); document.body.appendChild(dlg);
    expect(R.pageIdle()).toBe(false);
    dlg.remove();
    const box = document.createElement("textarea"); document.body.appendChild(box); box.focus();
    expect(R.pageIdle(document)).toBe(false);
    box.blur(); box.remove();
    expect(R.pageIdle()).toBe(true);
  });
  it("#5160 leader: files a Hub room or a Hub 1:1 question holds count too: never a quiet reload, and Reload asks", async () => {
    const holder = {};
    R.holdFiles(holder, Array.from({ length: 2 }, () => ({})));
    expect(R.pageIdle()).toBe(false);
    expect(R.quietReload("version", { reload: vi.fn() })).toBe(false);
    const asked: any[] = [];
    expect(await R.reloadPage({ reload: vi.fn(), ask: async (q: any) => { asked.push(q.message); return false; } })).toBe(false);
    expect(asked).toEqual(["Reloading removes the files you attached. Reload now?"]);
    R.holdFiles(holder, 0);                                            // sent, removed, or the room left
    expect(R.pageIdle()).toBe(true);
  });
  it("Reload with files attached asks first, in the approved words: Later keeps the page as it is; Reload keeps the text and reloads", async () => {
    const c = composer("chat", { text: "note", files: true }); offs.push(c.off);
    await tick();
    const reload = vi.fn(), asked: any[] = [];
    expect(await R.reloadPage({ reload, ask: async (q: any) => { asked.push(q); return false; } })).toBe(false);
    expect(asked).toEqual([{ message: "Reloading removes the files you attached. Reload now?", confirmLabel: "Reload", cancelLabel: "Later" }]);
    expect([reload.mock.calls.length, sessionStorage.getItem(KEY)]).toEqual([0, null]);
    expect(await R.reloadPage({ reload, ask: async () => true })).toBe(true);
    expect([reload.mock.calls.length, JSON.parse(sessionStorage.getItem(KEY)!).drafts]).toEqual([1, { chat: { who: "session:A", v: { text: "note" } } }]);
    c.held.files = false;
    const quiet = vi.fn(async () => true);
    await R.reloadPage({ reload, ask: quiet });
    expect(quiet).not.toHaveBeenCalled();                              // text only: kept, no question
  });
  it("a quiet reload: never while anything is unsent; when idle, its notice shows once on the next page", () => {
    const c = composer("chat", { text: "typing" }); offs.push(c.off);
    const reload = vi.fn();
    expect(R.quietReload("version", { reload })).toBe(false);
    c.held.text = "";
    expect(R.quietReload("version", { reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    R.takeCarried();
    const shown: string[] = [];
    R.showCarriedNotice((s: string) => shown.push(s)); R.showCarriedNotice((s: string) => shown.push(s));
    expect(shown).toEqual(["Updated to the latest version."]);
  });
  it("a gap: its notice, and a page it reloaded never quietly reloads for a gap again (no loop); Reload stays offered", async () => {
    const reload = vi.fn();
    expect(R.quietReload("gap", { reload })).toBe(true);
    R.takeCarried();
    const shown: string[] = [];
    R.showCarriedNotice((s: string) => shown.push(s));
    expect(shown).toEqual(["Reloaded to catch up on what you missed."]);
    expect(R.quietReload("gap", { reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(R.quietReload("version", { reload })).toBe(true);           // a new version is another reason
  });
  it("zh-TW: the approved words", async () => {
    i18n.setLang("zh-TW");
    try {
      const asked: any[] = [];
      const c = composer("chat", { files: true }); offs.push(c.off);
      await R.reloadPage({ reload: vi.fn(), ask: async (q: any) => { asked.push(q); return false; } });
      expect(asked[0]).toEqual({ message: "重新載入會移除你附加的檔案。要現在重新載入嗎？", confirmLabel: "重新載入", cancelLabel: "稍後" });
      c.held.files = false;
      R.quietReload("version", { reload: vi.fn() }); R.takeCarried();
      const shown: string[] = []; R.showCarriedNotice((s: string) => shown.push(s));
      R.quietReload("gap", { reload: vi.fn() }); R.takeCarried(); R.showCarriedNotice((s: string) => shown.push(s));
      expect(shown).toEqual(["已更新到最新版本。", "已重新載入，補上你錯過的內容。"]);
    } finally { i18n.setLang("en"); }
  });
});

describe("M-4381 PR2: the chat store's unsent work", () => {
  it("drafts and messages not sent yet are kept (as put back); something typed since is never overwritten", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const st = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    expect([st.unsentWork(), st.keptDrafts()]).toMatchObject([{ text: false, files: 0, fileItems: [], sending: false }, null]);
    st.setDraft("w", "draft in w");
    st.state.outgoing.x = [{ text: "failed send", outgoing: { state: "failed" }, files: [] }, { text: "delivered", outgoing: { state: "sent" }, files: [] }];
    st.state.pendingFiles.y = [{ name: "a.txt" }];
    expect(st.unsentWork()).toMatchObject({ text: true, files: 1, sending: false });
    expect(st.keptDrafts()).toEqual({ w: "draft in w", x: "failed send" });
    const next = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    next.setDraft("x", "typed since");
    next.restoreDrafts({ w: "draft in w", x: "failed send" }, "who", "copy-1");
    expect([next.state.drafts.w, next.state.drafts.x]).toEqual(["draft in w", "typed since\n\nfailed send"]);   // both kept
    next.restoreDrafts({ x: "failed send" }, "who", "copy-1");          // the same copy again: not twice
    expect(next.state.drafts.x).toBe("typed since\n\nfailed send");
  });
});

describe("#5160 review: a reload keeps the page when the text can't be committed, and waits for a send", () => {
  it("storage refusing the write (quota, blocked): Reload with unsent text keeps the page and says so; a quiet reload doesn't go (no loop)", async () => {
    const c = composer("chat", { text: "important" }); offs.push(c.off);
    await tick();
    const real = sessionStorage.setItem.bind(sessionStorage);
    (sessionStorage as any).setItem = () => { throw new Error("QuotaExceededError"); };
    try {
      const reload = vi.fn(), said: string[] = [];
      expect(await R.reloadPage({ reload, say: (s: string) => said.push(s) })).toBe(false);
      expect([reload.mock.calls.length, said]).toEqual([0, ["Your unsent text can't be kept right now, so the page wasn't reloaded."]]);
      c.held.text = "";
      expect(R.quietReload("gap", { reload })).toBe(false);           // its loop guard can't be stored: no reload
      expect(reload).not.toHaveBeenCalled();
    } finally { (sessionStorage as any).setItem = real; }
  });
  it("a composer whose save fails, or whose person isn't known, with text in it: the page stays", async () => {
    const c = composer("chat", { text: "x" }); offs.push(c.off);
    await tick();
    (c.src as any).save = () => { throw new Error("broken"); };
    const reload = vi.fn(), said: string[] = [];
    expect(await R.reloadPage({ reload, say: (s: string) => said.push(s) })).toBe(false);
    c.off();
    const u = composer("chat", { text: "y", who: null }); offs.push(u.off);
    await tick();
    expect(await R.reloadPage({ reload, say: (s: string) => said.push(s) })).toBe(false);
    expect([reload.mock.calls.length, said.length, sessionStorage.getItem(KEY)]).toEqual([0, 2, null]);
  });
  it("what a reload carried for a composer not loaded yet goes on with the next reload (the Hub panel loads late)", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr1": { text: "later" } } } } }));
    R.takeCarried();                                                   // this page: the Hub panel never opened
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const reload = vi.fn();
    expect(await R.reloadPage({ reload })).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts.hub).toEqual({ who: "hub-login:ann", v: { "room\nr1": { text: "later" } } });
  });
  it("a send not answered yet: no quiet reload; Reload waits for it — refused (text put back), the text is kept; never answered, the page stays", async () => {
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const hold = {};
    R.holdSend(hold, true);
    expect(R.pageIdle()).toBe(false);
    expect(R.quietReload("version", { reload: vi.fn() })).toBe(false);
    const reload = vi.fn();
    const sleep = async () => { c.held.text = "put back"; R.holdSend(hold, false); };   // the refusal lands while it waits
    expect(await R.reloadPage({ reload, sleep })).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts.chat.v).toEqual({ text: "put back" });
    R.holdSend(hold, true);
    const said: string[] = [];
    expect(await R.reloadPage({ reload, waitMs: 0, say: (s: string) => said.push(s) })).toBe(false);
    expect([reload.mock.calls.length, said]).toEqual([1, ["A message is still sending. Reload once it's sent."]]);
    R.holdSend(hold, false);
  });
  it("the chat store: a message being sent is `sending` (its text is in no draft), not text to keep", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const st = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    st.state.outgoing.w = [{ text: "on its way", outgoing: { state: "sending" }, files: [] }];
    expect([st.unsentWork(), st.keptDrafts()]).toMatchObject([{ text: false, files: 0, sending: true }, null]);
  });
});

describe("#5160 review: only a newer version reloads quietly; going back stays the person's Reload", () => {
  it("hidden and idle: a newer version reloads by itself; an older one (a Go back) does not", async () => {
    const upd = await import("/assets/app-update.js") as any;
    const { h } = await import("./helpers/app-harness.js");
    const doc = document as any, was = Object.getOwnPropertyDescriptor(doc, "hidden");
    Object.defineProperty(doc, "hidden", { configurable: true, get: () => true });
    const reload = vi.fn(), realReload = location.reload;
    try { (location as any).reload = reload; } catch { /* read-only in this DOM */ }
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    try {
      for (const [current, expected] of [["2.4.0", 0], ["2.6.0", 1]] as const) {
        reload.mockClear(); sessionStorage.removeItem(KEY); R.takeCarried();
        upd.updateStore.set({ info: { current, admin: false }, loadedVersion: "2.5.0", skew: 0, reloadDismissed: null, dismissed: null });
        await p.mount(h(upd.UpdateLine, {}));
        await tick();
        expect([current, reload.mock.calls.length]).toEqual([current, expected]);
        await p.unmount();
      }
    } finally {
      if (was) Object.defineProperty(doc, "hidden", was); else delete doc.hidden;
      try { (location as any).reload = realReload; } catch { /* */ }
    }
  });
});

describe("#5160 review round 2", () => {
  it("a file attached while Reload waits for a send is asked about before leaving", async () => {
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const hold = {}, file = {};
    R.holdSend(hold, true);
    const asked: string[] = [], reload = vi.fn();
    const sleep = async () => { R.holdFiles(file, Array.from({ length: 1 }, () => ({}))); R.holdSend(hold, false); };    // attached during the wait
    expect(await R.reloadPage({ reload, sleep, ask: async (q: any) => { asked.push(q.message); return false; } })).toBe(false);
    expect([asked, reload.mock.calls.length]).toEqual([["Reloading removes the files you attached. Reload now?"], 0]);
    R.holdFiles(file, 0);
  });
  it("Prism r3: a file replaced by another during a held send (the same count) is asked about before leaving", async () => {
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const holder = {}, hold = {}, a = { key: "a" }, b = { key: "b" };
    R.holdFiles(holder, [a]);
    R.holdSend(hold, true);
    const asked: number[] = [], reload = vi.fn();
    const sleep = async () => { R.holdFiles(holder, [b]); R.holdSend(hold, false); };   // A removed, B attached: still 1
    expect(await R.reloadPage({ reload, sleep, ask: async () => { asked.push(asked.length + 1); return asked.length === 1; } })).toBe(false);
    expect([asked, reload.mock.calls.length]).toEqual([[1, 2], 0]);   // asked for A, then for B (refused: the page stays)
    R.holdFiles(holder, 0);
  });
  it("a Hub chip that finishes uploading (a new object, the same key) is the file already agreed to", async () => {
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const holder = {}, hold = {};
    R.holdFiles(holder, [{ key: "k1", state: "uploading" }]);
    R.holdSend(hold, true);
    let n = 0;
    const reload = vi.fn();
    const sleep = async () => { R.holdFiles(holder, [{ key: "k1", state: "ready" }]); R.holdSend(hold, false); };
    expect(await R.reloadPage({ reload, sleep, ask: async () => { n++; return true; } })).toBe(true);
    expect([n, reload.mock.calls.length]).toEqual([1, 1]);
    R.holdFiles(holder, 0);
  });
  it("a file attached while the question is open is asked about again", async () => {
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const a1 = {}, a2 = {};
    R.holdFiles(a1, Array.from({ length: 1 }, () => ({})));
    let n = 0;
    const reload = vi.fn();
    expect(await R.reloadPage({ reload, ask: async () => { if (++n === 1) R.holdFiles(a2, Array.from({ length: 1 }, () => ({}))); return true; } })).toBe(true);
    expect([n, reload.mock.calls.length]).toEqual([2, 1]);
    R.holdFiles(a1, 0); R.holdFiles(a2, 0);
  });
  it("text carried for a composer not loaded yet, and storage refusing the next write: Reload keeps the page", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr1": { text: "waiting" } } } } }));
    R.takeCarried();
    const c = composer("chat"); offs.push(c.off);
    await tick();
    const real = sessionStorage.setItem.bind(sessionStorage);
    (sessionStorage as any).setItem = () => { throw new Error("QuotaExceededError"); };
    try {
      const reload = vi.fn(), said: string[] = [];
      expect(await R.reloadPage({ reload, say: (s: string) => said.push(s) })).toBe(false);
      expect([reload.mock.calls.length, said]).toEqual([0, ["Your unsent text can't be kept right now, so the page wasn't reloaded."]]);
    } finally { (sessionStorage as any).setItem = real; }
  });
  it("(#4676) the Hub panel still links against an older composer: the new export is only called through the namespace", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/ui/panel-hub.js", import.meta.url), "utf8");
    const named = [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/hub-room-composer\.js"/g)].flatMap((m) => m[1]!.split(",").map((x) => x.trim()).filter(Boolean));
    expect(named).not.toContain("setHubDraftSession");
    expect(named).not.toContain("hubDraftsSessionChanged");
    expect(src).toMatch(/typeof hubComposer\.hubDraftsSessionChanged === "function"/);
    expect(src).toMatch(/import \* as hubComposer from "\.\/hub-room-composer\.js";/);
    expect(src).toMatch(/hubComposer\.setHubDraftSession\?\.\(/);
  });
});

describe("#5160 Fable: the owner guards, each pinned", () => {
  it("the chat's own source: its owner is the session's handle — another sign-in's page gets nothing, the same session's gets it", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const store = (handle: string | null) => {
      const st = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
      return { st, src: st.draftSource(() => ({ sessionHandle: async () => handle })) };
    };
    const a = store("handle-one"); a.st.setDraft("w", "mine");
    const offA = R.registerDraftSource(a.src); await tick();
    R.keepForNextPage(); offA();
    const stored = sessionStorage.getItem(KEY)!;
    expect(JSON.parse(stored).drafts.chat.who).toBe("fleet-session:handle-one");
    R.takeCarried();
    const b = store("handle-two");                                     // signed in again: a new handle
    const offB = R.registerDraftSource(b.src); await tick(); offB();
    expect(b.st.state.drafts.w).toBeUndefined();
    sessionStorage.setItem(KEY, stored); R.takeCarried();
    const c = store("handle-one");                                     // a plain reload in the same session
    const offC = R.registerDraftSource(c.src); await tick(); offC();
    expect(c.st.state.drafts.w).toBe("mine");
    const none = store(null); none.st.setDraft("w", "x");              // no handle known: nothing kept, the page stays
    const offN = R.registerDraftSource(none.src); await tick();
    expect(await R.reloadPage({ reload: vi.fn(), say: () => {} })).toBe(false);
    offN();
  });
  it("an unknown person on the next page: nothing restored, and the copy is gone", async () => {
    const a = composer("chat", { text: "x", who: "session:A" }); offs.push(a.off);
    await tick();
    R.keepForNextPage(); a.off();
    R.takeCarried();
    const b = composer("chat", { who: null }); offs.push(b.off);
    await tick();
    expect([b.got, sessionStorage.getItem(KEY)]).toEqual([[], null]);
  });
});

describe("#5160 leader (Lumen): a reload the page didn't start, and a Hub sign-in inside the page", () => {
  const fire = (type: string, extra: Record<string, unknown> = {}) => { const e: any = new Event(type); Object.assign(e, extra); (globalThis as any).window.dispatchEvent(e); };
  it("F5 or an app restart: the text is saved as the page goes (pagehide); a page shown again from the back/forward cache drops the copy", async () => {
    const c = composer("chat", { text: "typed, then F5" }); offs.push(c.off);
    await tick();
    fire("pagehide");
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts.chat).toEqual({ who: "session:A", v: { text: "typed, then F5" } });
    fire("pageshow", { persisted: true });                            // the same page, kept and shown again
    expect(sessionStorage.getItem(KEY)).toBeNull();
    fire("pageshow", { persisted: false });
  });
  it("#5163 review: A → B → Back → reload — B's newer snapshot (a Hub draft) is taken in by A and kept through A's reload", async () => {
    const a = composer("chat", { text: "A's chat draft" }); offs.push(a.off);
    await tick();
    fire("pagehide", { persisted: true });                            // A goes into the back/forward cache: still alive
    expect(sessionStorage.getItem(KEY)).toBeNull();                    // so B (a fresh page) can't take A's live draft
    // B, a second document, stores its own unsent Hub draft as it goes (its own write id).
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr1": { text: "B's Hub draft" } } } }, w: "b-write" }));
    fire("pageshow", { persisted: true });                             // Back: A is shown again and takes B's snapshot in
    expect(R.keepForNextPage()).toBe(true);                            // A reloads
    const kept = JSON.parse(sessionStorage.getItem(KEY)!).drafts;
    expect(kept).toEqual({ chat: { who: "session:A", v: { text: "A's chat draft" } }, hub: { who: "hub-login:ann", v: { "room\nr1": { text: "B's Hub draft" } } } });
    sessionStorage.removeItem(KEY);
  });
  it("#5163 review 3: the same chat in A and B — A comes back holding its own draft: both drafts kept, and through A's next reload", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const st = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    st.setDraft("x", "draft A");
    const off = R.registerDraftSource(st.draftSource(() => ({ sessionHandle: async () => "h1" }))); offs.push(off);
    await tick();
    fire("pagehide", { persisted: true });                            // A kept by the browser, with draft A
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { chat: { who: "fleet-session:h1", v: { x: "draft B" } } }, w: "b-write" }));
    fire("pageshow", { persisted: true });                             // Back to A
    await tick();
    expect(st.state.drafts.x).toBe("draft A\n\ndraft B");
    expect(R.keepForNextPage()).toBe(true);                            // A's next reload keeps both
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts.chat.v).toEqual({ x: "draft A\n\ndraft B" });
    sessionStorage.removeItem(KEY);
  });
  it("#5163 review 4: a distinct draft that is part of the other (\"plan\" and \"planning\") is kept, not taken for it", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const st = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    st.setDraft("x", "planning");
    st.restoreDrafts({ x: "plan" }, "who", "copy-1");
    expect(st.state.drafts.x).toBe("planning\n\nplan");
    st.restoreDrafts({ x: "plan" }, "who", "copy-1");                  // the same stored copy again: not twice
    expect(st.state.drafts.x).toBe("planning\n\nplan");
    // #5163 review 5: sent (or cleared), then a later page's copy with the same words: a new draft, and it comes back.
    st.setDraft("x", "");
    st.restoreDrafts({ x: "plan" }, "who", "copy-2");
    expect(st.state.drafts.x).toBe("plan");
  });
  it("M-4461 retains a bounded set of write IDs, without room text or session keys", async () => {
    const C = await import("/ui/js/hub-room-composer.js") as any;
    C.setHubDraftSession("ann\ncsrf-churn");
    await tick();
    const original = Set.prototype.add;
    let marks: Set<string> | undefined;
    try {
      Set.prototype.add = function(this: Set<string>, value: string) {
        if (typeof value === "string" && value.startsWith("churn-copy-")) marks = this;
        return original.call(this, value);
      } as typeof original;
      for (let i = 0; i < 80; i++) {
        sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr": { text: "unsent " + i } } } }, w: "churn-copy-" + i }));
        fire("pageshow", { persisted: true });
        await tick();
        expect(C.hubDraft("room\nann\ncsrf-churn\nr")?.text).toBe("unsent " + i);
        C.keepHubDraft("room\nann\ncsrf-churn\nr", null);
      }
    } finally { Set.prototype.add = original; }
    expect(marks?.size).toBe(64);
    expect([...marks!].every(id => /^churn-copy-\d+$/.test(id))).toBe(true);
  });
  it("M-4461 #5163 review 5: a Hub draft restored, then sent, comes back again from a later page's copy with the same words", async () => {
    const C = await import("/ui/js/hub-room-composer.js") as any;
    C.setHubDraftSession("ann\ncsrf-5");
    await tick();
    const back = async (w: string) => {
      sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr5": { text: "plan" } } } }, w }));
      fire("pageshow", { persisted: true }); await tick(); await tick();
    };
    await back("copy-1");
    expect(C.hubDraft("room\nann\ncsrf-5\nr5")).toEqual({ text: "plan" });
    C.keepHubDraft("room\nann\ncsrf-5\nr5", null);                    // sent: the room's draft is empty
    await back("copy-1");
    expect(C.hubDraft("room\nann\ncsrf-5\nr5")).toBeNull();
    await back("copy-2");                                              // a later page wrote "plan" again
    expect(C.hubDraft("room\nann\ncsrf-5\nr5")).toEqual({ text: "plan" });
  });
  it("#5163 review 4: a Hub room's box already on screen shows the merged text after Back, and keeps it through an edit and a save", async () => {
    const C = await import("/ui/js/hub-room-composer.js") as any;
    const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
    C.forgetHubDrafts();
    C.setHubDraftSession("ann\ncsrf-m4");
    const key = "room\nann\ncsrf-m4\nroom-weekly";
    await p.mount(h(C.RoomComposer, { draftKey: key, store: { send: async () => ({ ok: true }) }, detail })); await settle(5);
    const box = p.root.querySelector("#msgIn") as any;
    const input = (v: string) => { box.value = v; box.dispatchEvent(new Event("input", { bubbles: true })); };
    input("draft A"); await settle(5);
    expect(C.hubDraft(key)?.text).toBe("draft A");
    fire("pagehide", { persisted: true });
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nroom-weekly": { text: "draft B" } } } }, w: "b-write" }));
    fire("pageshow", { persisted: true });                             // Back: the same mounted page
    await tick(); await settle(5);
    expect(box.value).toBe("draft A\n\ndraft B");                    // the box on screen, not only the map
    input("draft A\n\ndraft B!"); await settle(5);                   // the next edit keeps both
    expect(R.keepForNextPage()).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts.hub.v["room\nroom-weekly"].text).toBe("draft A\n\ndraft B!");
    sessionStorage.removeItem(KEY);
    await p.unmount(); await settle(5);
    C.forgetHubDrafts(); sessionStorage.removeItem(KEY);
  });
  it("#5163 review 3: an older page's snapshot (#5160's format, no write id) is taken in on Back, not thrown away", async () => {
    const a = composer("chat"); offs.push(a.off);
    await tick();
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr3": { text: "older page" } } } } }));
    fire("pageshow", { persisted: true });
    expect(R.keepForNextPage()).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(KEY)!).drafts.hub).toEqual({ who: "hub-login:ann", v: { "room\nr3": { text: "older page" } } });
    sessionStorage.removeItem(KEY);
  });
  it("#5163 review: authorship is the write id, not the content — the same content written by another document is taken in", async () => {
    const a = composer("chat"); offs.push(a.off);
    await tick();
    expect(R.keepForNextPage()).toBe(true);                            // A's own write: { drafts: {} , w: <A's id> }
    sessionStorage.setItem(KEY, JSON.stringify({ drafts: { hub: { who: "hub-login:ann", v: { "room\nr2": { text: "x" } } } }, w: "another" }));
    fire("pageshow", { persisted: true });
    expect(R.keepForNextPage()).toBe(true);
    expect(Object.keys(JSON.parse(sessionStorage.getItem(KEY)!).drafts)).toEqual(["hub"]);
    sessionStorage.removeItem(KEY);
  });
  it("#5163 review: a page shown again from the cache takes back the copy it stored itself", async () => {
    const a = composer("chat", { text: "mine" }); offs.push(a.off);
    await tick();
    expect(R.keepForNextPage()).toBe(true);                            // a reload of its own, then undone (Back)
    fire("pageshow", { persisted: true });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
  it("#5163 review (Fable): after sign-out (or a session that ended) the page goes keeping nothing, and any copy is removed", async () => {
    const a = composer("chat", { text: "private words" }); offs.push(a.off);
    await tick();
    expect(R.keepForNextPage()).toBe(true);                            // an earlier copy, from before the sign-out
    const w = (globalThis as any).window, had = w.AgendAuth;
    w.AgendAuth = { ...(had || {}), sessionEnded: () => true };        // AgendAuth.signOut ends the session first
    try {
      fire("pagehide");                                                // location.href = "/signin"
      expect(sessionStorage.getItem(KEY)).toBeNull();
    } finally { w.AgendAuth = had; }
  });
  it("a quiet reload's notice survives the pagehide save that follows it", async () => {
    const c = composer("chat"); offs.push(c.off);
    await tick();
    expect(R.quietReload("version", { reload: () => fire("pagehide") })).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(KEY)!).notice).toBe("version");
    fire("pageshow", { persisted: true });                            // (resets the module's going-for state for later tests)
  });
  it("the Hub session ends and the same login signs in again in this page: its drafts come back; another login's never do", async () => {
    const C = await import("/ui/js/hub-room-composer.js") as any;
    C.forgetHubDrafts();
    C.keepHubDraft("room\nann\ncsrf-1\nr1", { text: "ann's draft" });
    C.hubDraftsSessionChanged("ann\ncsrf-1", null);                   // signed out (the session ended), no reload
    expect(C.hubDraft("room\nann\ncsrf-1\nr1")).toBeNull();
    C.hubDraftsSessionChanged(null, "ann\ncsrf-2");                   // Ann again
    expect(C.hubDraft("room\nann\ncsrf-2\nr1")).toEqual({ text: "ann's draft" });
    C.hubDraftsSessionChanged("ann\ncsrf-2", "ann\ncsrf-3");         // a new CSRF in the same page
    expect(C.hubDraft("room\nann\ncsrf-3\nr1")).toEqual({ text: "ann's draft" });
    C.hubDraftsSessionChanged("ann\ncsrf-3", null);
    C.hubDraftsSessionChanged(null, "bob\ncsrf-4");                   // someone else signs in
    expect(C.hubDraft("room\nbob\ncsrf-4\nr1")).toBeNull();
    C.hubDraftsSessionChanged("bob\ncsrf-4", null);
    C.hubDraftsSessionChanged(null, "ann\ncsrf-5");                   // Ann after Bob: hers went when Bob signed in
    expect(C.hubDraft("room\nann\ncsrf-5\nr1")).toBeNull();
    C.forgetHubDrafts();
  });
});

// Last: it loads fresh modules (vi.resetModules), as the next page does.
describe("#5160 review: the Hub's drafts are carried with no credential, for the same login only", () => {
  let C: any;
  beforeAll(async () => { C = await import("/ui/js/hub-room-composer.js"); });
  it("stored without the session's CSRF; the same login after a new sign-in gets it under its new key; another login: dropped", async () => {
    C.forgetHubDrafts();
    C.setHubDraftSession("ann\ncsrf-one");
    C.keepHubDraft("room\nann\ncsrf-one\nr1", { text: "for the team" });
    await tick();
    expect(R.keepForNextPage()).toBe(true);
    const stored = sessionStorage.getItem(KEY)!;
    expect(stored).not.toContain("csrf-one");
    expect(JSON.parse(stored).drafts.hub).toEqual({ who: "hub-login:ann", v: { "room\nr1": { text: "for the team" } } });
    // The next page: fresh modules, as a reload loads them (the carried copy read as page-reload.js loads).
    const next = async (signedIn: string) => {
      sessionStorage.setItem(KEY, stored);
      vi.resetModules();
      const R2 = await import("/assets/page-reload.js"), C2 = await import("/ui/js/hub-room-composer.js") as any;
      expect(sessionStorage.getItem(KEY)).toBeNull();
      C2.setHubDraftSession(signedIn);
      await tick(); await tick();
      void R2;
      return C2;
    };
    // Fable: signed in as Ann, then as Bob in the same page, Bob types, then a reload: Bob's draft is Bob's.
    {
      sessionStorage.removeItem(KEY);
      vi.resetModules();
      const R3 = await import("/assets/page-reload.js") as any, C3 = await import("/ui/js/hub-room-composer.js") as any;
      C3.setHubDraftSession("ann\ncsrf-a"); await tick();
      C3.forgetHubDrafts(); C3.setHubDraftSession("bob\ncsrf-b");
      C3.keepHubDraft("room\nbob\ncsrf-b\nr2", { text: "bob's" });
      expect(R3.keepForNextPage()).toBe(true);
      const bobs = sessionStorage.getItem(KEY)!;
      expect(JSON.parse(bobs).drafts.hub.who).toBe("hub-login:bob");
      const ann = await (async () => { sessionStorage.setItem(KEY, bobs); vi.resetModules(); await import("/assets/page-reload.js"); const m = await import("/ui/js/hub-room-composer.js") as any; m.setHubDraftSession("ann\ncsrf-c"); await tick(); await tick(); return m; })();
      expect(ann.hubDraft("room\nann\ncsrf-c\nr2")).toBeNull();
      const bob = await (async () => { sessionStorage.setItem(KEY, bobs); vi.resetModules(); await import("/assets/page-reload.js"); const m = await import("/ui/js/hub-room-composer.js") as any; m.setHubDraftSession("bob\ncsrf-d"); await tick(); await tick(); return m; })();
      expect(bob.hubDraft("room\nbob\ncsrf-d\nr2")).toEqual({ text: "bob's" });
    }
    // #5163 review: the Hub session ends (drafts parked), then F5 or a quiet reload before Ann signs in again.
    {
      sessionStorage.removeItem(KEY);
      vi.resetModules();
      const R4 = await import("/assets/page-reload.js") as any, C4 = await import("/ui/js/hub-room-composer.js") as any;
      C4.setHubDraftSession("ann\ncsrf-x"); await tick();
      C4.keepHubDraft("room\nann\ncsrf-x\nr9", { text: "parked text" });
      C4.hubDraftsSessionChanged("ann\ncsrf-x", null); C4.setHubDraftSession(null);   // the session ended in the page
      expect(R4.pageIdle()).toBe(false);                               // parked text: no quiet reload
      expect(R4.keepForNextPage()).toBe(true);
      const parkedCopy = sessionStorage.getItem(KEY)!;
      expect(parkedCopy).not.toContain("csrf-x");
      expect(JSON.parse(parkedCopy).drafts.hub).toEqual({ who: "hub-login:ann", v: { "room\nr9": { text: "parked text" } } });
      const load = async (signedIn: string) => { sessionStorage.setItem(KEY, parkedCopy); vi.resetModules(); await import("/assets/page-reload.js"); const m = await import("/ui/js/hub-room-composer.js") as any; m.setHubDraftSession(signedIn); await tick(); await tick(); return m; };
      expect((await load("ann\ncsrf-y")).hubDraft("room\nann\ncsrf-y\nr9")).toEqual({ text: "parked text" });
      expect((await load("bob\ncsrf-z")).hubDraft("room\nbob\ncsrf-z\nr9")).toBeNull();
    }
    // #5163 review 3: the Hub room's draft is already being typed when the kept one comes: both, the kept one below.
    {
      sessionStorage.setItem(KEY, stored);
      vi.resetModules();
      await import("/assets/page-reload.js");
      const m = await import("/ui/js/hub-room-composer.js") as any;
      m.keepHubDraft("room\nann\ncsrf-m\nr1", { text: "typed here" });
      m.setHubDraftSession("ann\ncsrf-m"); await tick(); await tick();
      expect(m.hubDraft("room\nann\ncsrf-m\nr1")).toEqual({ text: "typed here\n\nfor the team" });
    }
    const same = await next("ann\ncsrf-two");                            // the same person, signed in again
    expect(same.hubDraft("room\nann\ncsrf-two\nr1")).toEqual({ text: "for the team" });
    // #5160 review: the session switches after the owner was found and before the restore runs: nothing lands anywhere.
    sessionStorage.setItem(KEY, stored);
    vi.resetModules();
    await import("/assets/page-reload.js");
    const sw = await import("/ui/js/hub-room-composer.js") as any;
    sw.setHubDraftSession("ann\ncsrf-four");                            // who() answers "ann"…
    sw.setHubDraftSession("bob\ncsrf-five");                            // …and Bob signs in before the restore runs
    await tick(); await tick();
    expect([sw.hubDraft("room\nbob\ncsrf-five\nr1"), sw.hubDraft("room\nann\ncsrf-four\nr1")]).toEqual([null, null]);
    const other = await next("bob\ncsrf-three");                         // another person in this tab
    expect([other.hubDraft("room\nbob\ncsrf-three\nr1"), other.hubDraft("room\nann\ncsrf-three\nr1")]).toEqual([null, null]);
  });
});
