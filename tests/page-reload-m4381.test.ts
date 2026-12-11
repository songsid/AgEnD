/**
 * M-4381 PR2 (leader 12-12, the run-4 proposal): the page reloads only when it can't be trusted — a new version, or a gap
 * its catch-up couldn't repair — and never on a timer. A reload never drops what the person was writing: each composer's
 * unsent text crosses it in this tab's sessionStorage, read once as the next page loads and removed at once (no stale
 * draft can come back). With files attached, a reload the person asks for asks first, and a quiet one never happens.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, type AppPage } from "./helpers/app-harness.js";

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
beforeEach(() => {
  for (const o of offs) o(); offs = [];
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
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ drafts: { chat: { who: "session:A", v: { text: "half a thought" } } } });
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
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ drafts: {} });   // no person: nothing is kept
  });
  it("sent before any reload: nothing was stored, so nothing can come back", async () => {
    const a = composer("chat", { text: "" }); offs.push(a.off);       // the message went: the composer holds nothing
    await tick();
    R.keepForNextPage();
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ drafts: {} });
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
    R.holdFiles(holder, 2);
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
    expect([st.unsentWork(), st.keptDrafts()]).toEqual([{ text: false, files: false }, null]);
    st.setDraft("w", "draft in w");
    st.state.outgoing.x = [{ text: "failed send", outgoing: { state: "failed" }, files: [] }, { text: "delivered", outgoing: { state: "sent" }, files: [] }];
    st.state.pendingFiles.y = [{ name: "a.txt" }];
    expect(st.unsentWork()).toEqual({ text: true, files: true });
    expect(st.keptDrafts()).toEqual({ w: "draft in w", x: "failed send" });
    const next = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    next.setDraft("x", "typed since");
    next.restoreDrafts({ w: "draft in w", x: "failed send" });
    expect([next.state.drafts.w, next.state.drafts.x]).toEqual(["draft in w", "typed since"]);
  });
});
