/**
 * M-5831 (#6102): an open Hub tab follows a Hub update. The Hub says its build as each live stream opens; the tab compares
 * it with its own. Hidden or unused, it reloads by itself, once per build, and only when nothing would be lost; in use, a
 * bar offers Reload.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { assetVersion, resetAssetVersion } from "../src/web-asset-version.js";

const A = "aaaaaaaaaaaa", B = "bbbbbbbbbbbb", C = "cccccccccccc", KEY = "agend.reload.v1";
let p: AppPage, R: any, N: any, S: any, i18n: any, composer: any;
beforeAll(async () => {
  p = page({ url: "http://localhost/ui/hub", storage: { agend_lang: "en" } });
  R = await import("/assets/page-reload.js"); N = await import("/assets/hub-build.js"); S = await import("/assets/hub-shell.js");
  i18n = await import("/assets/app-i18n.js"); composer = await import("/ui/js/hub-room-composer.js");
});
afterAll(() => p.restore());
let offs: Array<() => void> = [];
beforeEach(() => { sessionStorage.removeItem(KEY); R.takeCarried(); composer.forgetHubDrafts(); composer.setHubDraftSession(null); });
afterEach(() => { for (const off of offs.splice(0)) off(); N.hubBuildStore.set({ build: null, live: false }); i18n.setLang("en", { store: false }); });

/** A tab on build `own`: its clock, whether it is hidden, and its reloads are the test's. */
function tab(own: string | null = A) {
  const at = { now: 0, hidden: false, live: true }, reload = vi.fn();
  const w = N.createBuildWatch({ own, now: () => at.now, random: () => 0, isHidden: () => at.hidden, isLive: () => at.live, doc: document, reload });
  offs.push(w.stop);
  return { w, at, reload, run: (ms: number) => { for (const end = at.now + ms; at.now < end;) { at.now += 1000; w.check(); } } };
}
const MIN = 60_000;

describe("when a tab reloads by itself", () => {
  it("hidden: after its wait, once", () => {
    const t = tab(); t.at.hidden = true; t.w.hear(B);
    expect(t.w.waiting()).toBe(true);
    t.run(29_000); expect(t.reload).not.toHaveBeenCalled();
    t.run(5_000); expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("a quick look at another tab is not enough: the wait starts when this one is hidden", () => {
    const t = tab(); t.w.hear(B); t.run(5 * MIN);
    t.at.hidden = true; t.run(10_000); t.at.hidden = false; t.run(MIN);
    expect(t.reload).not.toHaveBeenCalled();
  });
  it("on screen: after 10 minutes without typing, a click or a scroll; each of them starts the time again", () => {
    for (const type of ["keydown", "pointerdown", "touchmove", "wheel"]) {
      const t = tab(); t.w.hear(B); t.run(9 * MIN);
      fire(document as any, type); t.run(9 * MIN);
      expect(t.reload, type).not.toHaveBeenCalled();
      t.run(MIN + 1000); expect(t.reload, type).toHaveBeenCalledTimes(1);
      t.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
    }
  });
  it("a chat that scrolls by itself as messages arrive is not someone using it", () => {
    const t = tab(); t.w.hear(B); t.run(9 * MIN); fire(document as any, "scroll"); t.run(MIN + 1000);
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("the same build, no build of its own, and an unreadable one: nothing", () => {
    for (const [own, heard] of [[A, A], [null, B], [A, ""], [A, "<b>"], [A, null]] as const) {
      const t = tab(own); t.at.hidden = true; t.w.hear(heard); t.run(20 * MIN);
      expect([t.w.waiting(), t.reload.mock.calls.length]).toEqual([false, 0]);
    }
  });
  it("back on this tab's own build (the update was undone): nothing to do any more", () => {
    const t = tab(); t.w.hear(B); t.w.hear(A); t.at.hidden = true; t.run(20 * MIN);
    expect([t.w.waiting(), t.reload.mock.calls.length]).toEqual([false, 0]);
  });
});

it("the Hub gone again (its connection dropped): no reload into an error page; once it is back, as before", () => {
  const t = tab(); t.at.hidden = true; t.w.hear(B); t.at.live = false; t.run(20 * MIN);
  expect([t.reload.mock.calls.length, t.w.waiting()]).toEqual([0, true]);
  t.at.live = true; t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
});

describe("nothing is lost", () => {
  const hiddenTab = () => { const t = tab(); t.at.hidden = true; t.w.hear(B); return t; };
  it("files attached or uploading, a send not answered, a message that failed: it waits, then goes", () => {
    const holder = {};
    for (const [hold, free] of [
      [() => R.holdFiles(holder, [{ key: "f" }]), () => R.holdFiles(holder, 0)],
      [() => R.holdSend(holder, true), () => R.holdSend(holder, false)],
      [() => R.holdMessages(holder, ["m"]), () => R.holdMessages(holder, 0)],
    ]) {
      const t = hiddenTab(); hold(); t.run(20 * MIN);
      expect([t.reload.mock.calls.length, t.w.waiting()]).toEqual([0, true]);
      free(); t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
      t.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
    }
  });
  it("files kept with the draft of a room that is not on screen count too", () => {
    composer.setHubDraftSession("mei\ncsrf"); composer.noteHubDraftFiles("room\nmei\ncsrf\nr1", 1);
    const t = hiddenTab(); t.run(20 * MIN);
    expect(t.reload).not.toHaveBeenCalled();
    composer.noteHubDraftFiles("room\nmei\ncsrf\nr1", 0); t.run(1000);
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("a draft in a message box doesn't hold it back: kept for the same person", () => {
    composer.setHubDraftSession("mei\ncsrf"); composer.keepHubDraft("room\nmei\ncsrf\nr1", { text: "half a thought", bindings: [] });
    const t = hiddenTab(); t.run(31_000);
    expect(t.reload).toHaveBeenCalledTimes(1);
    const kept = JSON.parse(sessionStorage.getItem(KEY)!);
    expect(kept.drafts.hub).toMatchObject({ who: "hub-login:mei", v: { "room\nr1": { text: "half a thought" } } });
  });
  it("text in any other field, or an open dialog, keeps the page; the message box's own field doesn't", () => {
    const put = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; document.body.appendChild(d); return d; };
    const field = (tag: string, value: string, cls = "") => { const d = document.createElement("div"); d.className = cls; const f = document.createElement(tag) as any; f.value = value; d.appendChild(f); document.body.appendChild(d); return d; };
    for (const make of [() => field("textarea", "why I need it"), () => field("input", "a name"), () => put("<dialog open></dialog>")]) {
      const el = make(), t = hiddenTab(); t.run(20 * MIN);
      expect(t.reload).not.toHaveBeenCalled();
      el.remove(); t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
      t.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
    }
    const box = field("textarea", "a draft", "composer-field"), t = hiddenTab(); t.run(31_000); box.remove();
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
});

describe("no loop", () => {
  it("still on the old build after the reload: the bar, not another reload; the next build reloads again", () => {
    const first = tab(); first.at.hidden = true; first.w.hear(B); first.run(31_000);
    expect(first.reload).toHaveBeenCalledTimes(1);
    first.w.stop(); R.takeCarried();                                    // the next page: a cache gave the old one
    const said: string[] = []; R.showCarriedNotice((s: string) => said.push(s), A); expect(said).toEqual([]);   // not updated: not said
    const again = tab(); again.at.hidden = true; again.w.hear(B); again.run(30 * MIN);
    expect([again.reload.mock.calls.length, again.w.waiting()]).toEqual([0, true]);
    again.w.hear(C); again.run(31_000);
    expect(again.reload).toHaveBeenCalledTimes(1);
  });
  it("a tab that followed one update follows the next", () => {
    const first = tab(); first.at.hidden = true; first.w.hear(B); first.run(31_000); first.w.stop(); R.takeCarried();
    const said: string[] = []; R.showCarriedNotice((s: string) => said.push(s), B); expect(said).toEqual(["Updated to the latest version."]);
    const next = tab(B); next.at.hidden = true; next.w.hear(B); next.run(MIN); expect(next.reload).not.toHaveBeenCalled();
    next.w.hear(C); next.run(31_000); expect(next.reload).toHaveBeenCalledTimes(1);
  });
  it("the reason survives the page's own save as it goes; the Fleet's reload is as it was", () => {
    expect(R.quietReload("version", { build: B, reload: () => R.keepForNextPage() })).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toMatchObject({ notice: "version", build: B });
    R.takeCarried();
    expect(R.quietReload("version", { build: B, reload: vi.fn() })).toBe(false);
    sessionStorage.removeItem(KEY); R.takeCarried();
    expect(R.quietReload("version", { reload: vi.fn() })).toBe(true); R.takeCarried();
    expect(R.quietReload("version", { reload: vi.fn() })).toBe(false);
  });
});

describe("the bar", () => {
  const mount = async () => { await p.mount(h(S.HubBuildBar, { own: A })); await settle(); };
  const bar = () => p.root.querySelector(".hub-build-bar") as any;
  it("in use: the words and Reload, in both languages; gone when there is nothing new", async () => {
    await mount(); expect(bar()).toBeNull();
    N.hubBuildStore.set({ build: B }); await settle();
    expect(bar().getAttribute("role")).toBe("status");
    expect(bar().textContent).toContain("The Hub has been updated. Reload to get the new version.");
    expect(bar().querySelectorAll("button").map((b: any) => b.textContent.trim())).toEqual(["Reload"]);
    i18n.setLang("zh-TW", { store: false }); await mount();
    expect(bar().textContent).toContain("Hub 已更新，請重新整理以使用新版。");
    expect(bar().querySelectorAll("button").map((b: any) => b.textContent.trim())).toEqual(["重新整理"]);
    N.hubBuildStore.set({ build: A }); await settle(); expect(bar()).toBeNull();
    await p.unmount();
  });
});

it("on a phone the bar's button is beside its words, and the room under the status bar is left once, not by the header below too", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "src/ui/shared/app.css"), "utf8"), phone = css.slice(css.indexOf("  .update-line { justify-content: flex-start; }"));
  expect(phone.slice(0, 700)).toMatch(/\.hub-build-bar \{ flex-wrap: nowrap; \}\s*\.hub-build-bar \.update-text \{ flex: 1 1 auto; \}/);
  expect(css).toMatch(/\.main > \.hub-build-bar ~ \* :is\(\.panel-head, \.hub-chat-head\) \{ padding-top: var\(--s-1\); \}/);
});
describe("how the build gets here", () => {
  it("the page's client asks for it and passes it on, on whichever stream is open", async () => {
    const { createHubWebClient } = await import("/ui/js/hub-client.js") as any;
    for (const features of [["rooms-v1"], []]) {
      const fx = createHubRoomsFixture() as any, urls: string[] = [], Real = fx.EventSource; let last: any;
      const was = (globalThis as any).EventSource;
      (globalThis as any).EventSource = class extends Real { constructor(url: string) { super(url); urls.push(url); last = this; } };
      try {
        const c = createHubWebClient({ fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ signedIn: true, displayName: "Mei", login: "mei", admin: false, csrf: "c".repeat(64), features }) }) });
        await c.session();
        const off = c.subscribePairingNotices(() => {}, () => {}, 2);
        expect(urls).toHaveLength(1); expect(urls[0]).toMatch(/[?&]build=1(&|$)/);
        const say = (data: string) => { for (const fn of last.listeners.get("build")) fn({ data }); };
        say(JSON.stringify({ v: B })); expect(N.hubBuildStore.get().build).toBe(B);
        say("not json"); expect(N.hubBuildStore.get()).toEqual({ build: B, live: true });
        last.readyState = 0;                                                    // the browser is reconnecting
        for (const fn of last.listeners.get("error")) fn({}); expect(N.hubBuildStore.get()).toEqual({ build: B, live: false });   // dropped: known, not live
        say(JSON.stringify({ v: B })); expect(N.hubBuildStore.get().live).toBe(true);
        off(); N.hubBuildStore.set({ build: null, live: false });
      } finally { (globalThis as any).EventSource = was; }
    }
  });
  it("the Hub says its build once as a stream opens, only to a page that asks", async () => {
    const r = await s3bRig();
    try {
      r.addPerson("mei", "Mei"); const { cookie } = await r.signIn("mei");
      const open = async (path: string) => {
        const stop = new AbortController(), res = await fetch(r.base + path, { headers: { Cookie: cookie }, signal: stop.signal });
        const reader = res.body!.getReader(); let wire = "";
        const timer = setTimeout(() => stop.abort(), 400);
        try { for (;;) { const { value, done } = await reader.read(); if (done) break; wire += new TextDecoder().decode(value); } } catch { /* stopped */ }
        clearTimeout(timer); return { status: res.status, builds: [...wire.matchAll(/^event: build\ndata: (.+)$/gm)].map((m) => JSON.parse(m[1]!)) };
      };
      expect(await open("/hub/v1/rooms/events?postUnread=1&build=1")).toEqual({ status: 200, builds: [{ v: assetVersion() }] });
      expect(await open("/hub/v1/rooms/events?postUnread=1")).toEqual({ status: 200, builds: [] });
      resetAssetVersion(B);
      expect((await open("/hub/v1/rooms/events?postUnread=1&build=1")).builds).toEqual([{ v: B }]);
    } finally { resetAssetVersion(); await r.close(); }
  });
});
