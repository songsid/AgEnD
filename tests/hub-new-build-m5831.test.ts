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
  const at = { now: 0, hidden: false, live: true, url: "/ui/hub?view=a" }, reload = vi.fn();
  const w = N.createBuildWatch({ own, now: () => at.now, random: () => 0, isHidden: () => at.hidden, isLive: () => at.live, address: () => at.url, doc: document, reload });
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

describe("choices not saved yet", () => {
  const hiddenTab = () => { const t = tab(); t.at.hidden = true; t.w.hear(B); return t; };
  const add = (tag: string, props: Record<string, any> = {}, into: any = document.body) => { const e = document.createElement(tag) as any; for (const [k, v] of Object.entries(props)) if (k === "class") e.className = v; else if (k.startsWith("data-") || k === "type") e.setAttribute(k, v); else e[k] = v; into.appendChild(e); return e; };
  it("a switch, a radio, a list or a date somebody changed keeps the page until it is gone and the person elsewhere; one only shown doesn't", () => {
    for (const [tag, type] of [["input", "checkbox"], ["input", "radio"], ["input", "date"], ["select", ""]] as const) {
      const t = tab(), el = add(tag, type ? { type } : {});
      fire(el, "change"); t.at.hidden = true; t.w.hear(B); t.run(20 * MIN);
      expect([type || tag, t.reload.mock.calls.length, t.w.waiting()]).toEqual([type || tag, 0, true]);
      t.at.url = "/ui/hub?view=b"; t.run(MIN); expect(t.reload).not.toHaveBeenCalled();       // elsewhere, but still on the page
      el.remove(); t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
      t.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
      const shown = add(tag, type ? { type } : {}), u = hiddenTab(); u.run(31_000); shown.remove();
      expect(u.reload).toHaveBeenCalledTimes(1);
      u.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
    }
  });
  it("anything done in a form counts for the whole form: a name emptied, someone picked with a button, a step whose field is gone", () => {
    for (const act of [
      (f: any) => fire(add("input", { type: "text", value: "" }, f), "input"),
      (f: any) => fire(add("button", { type: "button" }, f), "click"),
      (f: any) => { const c = add("input", { type: "checkbox" }, f); fire(c, "change"); c.remove(); },
    ]) {
      const t = tab(), form = add("form"); act(form); t.at.hidden = true; t.w.hear(B); t.run(20 * MIN);
      expect(t.reload).not.toHaveBeenCalled();
      form.remove(); t.run(20 * MIN); expect(t.reload).not.toHaveBeenCalled();                 // a later step may hold its draft
      t.at.url = "/ui/hub?view=b"; t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
      t.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
    }
  });
  it("what isn't a choice waiting for Save doesn't: a click outside a form, a search emptied again, the message box's own controls", () => {
    const t = tab(), box = add("div", { class: "composer-field" }), els = [add("button", { type: "button" }), add("input", { type: "search", value: "" }), box, add("input", { type: "file" })];
    fire(els[0], "click"); fire(els[1], "input"); fire(els[3], "change"); fire(add("input", { type: "checkbox" }, box), "change");
    t.at.hidden = true; t.w.hear(B); t.run(31_000); for (const e of els) e.remove();
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("a form that knows says it exactly: held while it has something to save, free once it has not", () => {
    const t = tab(), form = add("form", { "data-unsaved": "true" }); add("input", { type: "text", value: "smtp.example" }, form);
    fire(add("input", { type: "checkbox" }, form), "change"); t.at.hidden = true; t.w.hear(B); t.run(20 * MIN);
    expect(t.reload).not.toHaveBeenCalled();
    form.setAttribute("data-unsaved", "false"); t.run(1000); form.remove();
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("text typed outside a form counts like a choice: its step can be gone while its words are not sent", () => {
    const t = tab(), words = add("textarea", { value: "Mei, Alex" }); fire(words, "input"); words.remove();
    t.at.hidden = true; t.w.hear(B); t.run(20 * MIN); expect(t.reload).not.toHaveBeenCalled();
    t.at.url = "/ui/hub?view=b"; t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("signing in doesn't hold the tab afterwards, at the address where people stay: both sign-in forms say when they are empty", () => {
    for (const file of ["panel-hub.js", "hub-company-join.js"]) {
      const forms = readFileSync(join(import.meta.dirname, "..", "src/ui", file), "utf8").match(/<form class="hub-signin-form"[^>]*>/g) ?? [];
      expect(forms.length, file).toBeGreaterThan(0); for (const f of forms) expect(f, file).toContain("data-unsaved=${String(!!(form.login || form.password))}");
    }
  });
  it("in a dialog it counts while that is open; closed, the tab is free", () => {
    const t = tab(), dialog = add("dialog"); dialog.setAttribute("open", ""); fire(add("input", { type: "checkbox" }, add("form", {}, dialog)), "change");
    t.at.hidden = true; t.w.hear(B); t.run(20 * MIN); expect(t.reload).not.toHaveBeenCalled();
    dialog.remove(); t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("nothing keeps a form that left the page: weeks without an update don't add up", () => {
    const kept: any[] = [], RealSet = globalThis.Set;
    (globalThis as any).Set = class extends RealSet<any> { add(v: any) { if (v?.nodeType) kept.push(v); return super.add(v); } };
    try { tab(); for (let i = 0; i < 5; i++) { const form = add("form"); fire(add("input", { type: "checkbox" }, form), "change"); form.remove(); } } finally { globalThis.Set = RealSet; }
    expect(kept).toEqual([]);
  });
  it("a new role in three steps: its draft holds the tab after its first form is gone, until it is cancelled", async () => {
    const { RoleWizard } = await import("/ui/js/hub-role-forms.js") as any;
    const view = { policy: { state: "enabled", rolesActive: true, roles: [], assignments: [], denies: [] } }, role = { id: "r1", kind: "custom", name: "", description: "", permissions: [], defaultMaxFleets: 0 };
    const wizard = (checked: any = null) => h(RoleWizard, { view, role, checked, busy: false, onCheck: () => {}, onApply: () => {}, onBack: () => {}, onCancel: () => {} });
    const t = tab(); await p.mount(wizard()); await settle();
    const name = p.root.querySelector("input") as any; name.value = "Room helper"; fire(name, "input"); await settle();
    fire(p.root.querySelector("form") as any, "submit"); await settle();
    expect(p.root.querySelector("form")).toBeNull(); expect(p.root.querySelector(".hub-role-editor")).not.toBeNull();
    t.at.hidden = true; t.w.hear(B); t.run(20 * MIN); expect(t.reload, "permissions").not.toHaveBeenCalled();
    t.at.url = "/ui/hub?view=roles&step=2"; t.run(MIN); expect(t.reload, "another address").not.toHaveBeenCalled();
    await p.mount(wizard({ policy: { ...view.policy, roles: [{ ...role, name: "Room helper" }] }, impact: {} })); await settle();
    expect(p.root.querySelector("[data-role-review]")).not.toBeNull(); t.run(20 * MIN); expect(t.reload, "review").not.toHaveBeenCalled();
    await p.unmount(); t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("cancelled at the address where it was begun, a role's draft frees the tab at once", async () => {
    const { RoleWizard } = await import("/ui/js/hub-role-forms.js") as any;
    const view = { policy: { state: "enabled", rolesActive: true, roles: [], assignments: [], denies: [] } }, role = { id: "r1", kind: "custom", name: "", description: "", permissions: [], defaultMaxFleets: 0 };
    const t = tab(); await p.mount(h(RoleWizard, { view, role, checked: null, busy: false, onCheck: () => {}, onApply: () => {}, onBack: () => {}, onCancel: () => {} })); await settle();
    const name = p.root.querySelector("input") as any; name.value = "Room helper"; fire(name, "input"); await settle();
    await p.unmount(); t.at.hidden = true; t.w.hear(B); t.run(31_000); expect(t.reload).toHaveBeenCalledTimes(1);
  });
  it("Settings → Email: a switch changed holds the tab; put back, or saved, it goes; a save that failed still holds it", async () => {
    const { HubEmailPreferences } = await import("/ui/js/hub-email.js") as any;
    for (const end of ["put back", "saved", "failed"]) {
      let stored: any = { ok: true, enabled: true, mention: true, direct: true, answer: true };
      const client = { emailPreferences: async () => stored, saveEmailPreferences: async (_s: string, v: any) => (end === "failed" ? { ok: false } : (stored = { ...stored, ...v, ok: true })) };
      const t = tab(); await p.mount(h(HubEmailPreferences, { client, scope: "s" })); await settle();
      const sw = () => p.root.querySelectorAll("input")[1] as any, flip = async (on: boolean) => { sw().checked = on; fire(sw(), "change"); await settle(); };
      expect(p.root.querySelectorAll("input")).toHaveLength(4);
      await flip(false); t.at.hidden = true; t.w.hear(B); t.run(20 * MIN);
      expect(t.reload, end).not.toHaveBeenCalled();
      if (end === "put back") await flip(true); else { fire(p.root.querySelector("form") as any, "submit"); await settle(); }
      t.run(1000); expect(t.reload.mock.calls.length, end).toBe(end === "failed" ? 0 : 1);
      await p.unmount(); t.w.stop(); sessionStorage.removeItem(KEY); R.takeCarried();
    }
  });
});

it("who may use AI apps: somebody taken out with a button and not saved holds the tab; saved, it is free", async () => {
  const { AudienceAdminCard, linkHubAppsCss } = await import("/ui/js/hub-ai-apps.js") as any;
  let view: any = { ok: true, revision: 1, enabled: true, everyone: false, subjects: [{ kind: "person", id: "r/1", name: "Mei" }, { kind: "person", id: "r/2", name: "Alex" }] };
  const client = { aiAppsScope: () => "s", aiAppsSettings: async () => view, saveAiAppsSettings: async (_s: string, d: any) => (view = { ...view, ...d, revision: 2 }), searchAiAppSubjects: async () => ({ ok: true, rows: [] }), resolveAiAppPeople: async () => ({ ok: true, rows: [] }) };
  linkHubAppsCss(document); for (const l of document.querySelectorAll("link") as any) fire(l, "load");
  const t = tab(); await p.mount(h(AudienceAdminCard, { client })); await settle(20); for (const l of document.querySelectorAll("link") as any) fire(l, "load"); await settle(20);
  const out = p.root.querySelectorAll(".hub-app-list button") as any[]; expect(out).toHaveLength(2);
  fire(out[0], "click"); await settle(); t.at.hidden = true; t.w.hear(B); t.run(20 * MIN);
  expect(t.reload).not.toHaveBeenCalled();
  fire(p.root.querySelector(".hub-app-actions button") as any, "click"); await settle(20); expect(view.subjects).toHaveLength(1);
  t.run(1000); expect(t.reload).toHaveBeenCalledTimes(1); await p.unmount();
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
    expect(bar().textContent).toContain("Hub 已更新，請重新載入以使用新版。");
    expect(bar().querySelectorAll("button").map((b: any) => b.textContent.trim())).toEqual(["重新載入"]);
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
  it("no stream, no live build: closed with its last listener, or replaced, the page waits for the next stream to say it", async () => {
    const { createHubWebClient } = await import("/ui/js/hub-client.js") as any;
    const fx = createHubRoomsFixture() as any, Real = fx.EventSource, all: any[] = []; let features: string[] = [];
    const was = (globalThis as any).EventSource;
    (globalThis as any).EventSource = class extends Real { constructor(url: string) { super(url); all.push(this); } };
    const say = (s: any, v: string) => { for (const fn of s.listeners.get("build")) fn({ data: JSON.stringify({ v }) }); };
    const live = () => N.hubBuildStore.get().live;
    try {
      const c = createHubWebClient({ fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ signedIn: true, displayName: "Mei", login: "mei", admin: false, csrf: "c".repeat(64), features }) }) });
      await c.session();
      const listen = () => c.subscribePairingNotices(() => {}, () => {}, 2);
      const one = listen(), two = listen(); expect(all).toHaveLength(1);
      say(all[0], B); expect(live()).toBe(true);
      const t = tab(); const w = N.createBuildWatch({ own: A, now: () => t.at.now, random: () => 0, isHidden: () => true, doc: document, reload: t.reload }); offs.push(w.stop); w.hear(B);
      one(); expect(live()).toBe(true);                                         // somebody still listens
      two(); expect(N.hubBuildStore.get()).toEqual({ build: B, live: false });
      const run = (ms: number) => { for (const end = t.at.now + ms; t.at.now < end;) { t.at.now += 1000; w.check(); } };
      run(20 * MIN); expect(t.reload).not.toHaveBeenCalled();
      const three = listen(); expect(all).toHaveLength(2); expect(live()).toBe(false); run(MIN); expect(t.reload).not.toHaveBeenCalled();
      say(all[0], B); expect(live()).toBe(false);                               // the closed one's late word
      say(all[1], A); say(all[1], B); expect(live()).toBe(true);
      features = ["rooms-v1"]; await c.session();                               // another address: the stream is replaced
      const four = listen(); expect(all).toHaveLength(3); expect(live()).toBe(false); run(MIN); expect(t.reload).not.toHaveBeenCalled();
      say(all[2], B); expect(live()).toBe(true); run(1000); expect(t.reload).toHaveBeenCalledTimes(1);
      three(); four();
    } finally { (globalThis as any).EventSource = was; }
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
