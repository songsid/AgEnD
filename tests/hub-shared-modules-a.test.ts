/**
 * Hub PR A (#3226): the chat's drawing moves to src/ui/shared/ (served under /assets/ by the fleet and by the Hub listener),
 * with the old /ui/js/ paths re-exporting it for tabs opened before the move.
 * - served: every moved module is in the /assets map and lives under shared/; each old path is only a re-export of it, and
 *   both paths give the same module (one instance: the thread's caches and timers are not doubled); the Hub's own
 *   module list (HUB_UI_MODULES) contains Hub-only modules — it reaches the shared ones through /assets/.
 * - a file's URL: an attachment's own `url` is used only when it is a plain same-origin path (the Hub's room-scoped files);
 *   anything else (another origin, "//", "..", a quote, a space) is the fleet's /ui/file/<id>, for the picture, the link and
 *   the HTML loader alike.
 * - ComposerInput (the composer's row): the box is the IME's while it composes (the draft is handed over once, at
 *   compositionend); Attach only when asked for; Send/Stop as the caller says. RailFrame and PageHead draw what the usage
 *   rail and Settings drew before (the real-Chrome smoke compares the whole DOM with the base).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { isServedAsset } from "../src/auth-api.js";
import { HUB_UI_MODULES } from "../src/hub/http/compose.js";

const MOVED = ["chat-workspace-gestures.js", "chat-thread.js", "chat-render.js", "preview.js", "html-attachment.js", "chat-time.js", "chat-strings.js", "chat-md-strings.js", "chat-msg-actions.js", "image-lightbox.js", "image-zoom.js", "image-annotate.js", "chat-quote.js"];
const NEW = ["chat-composer.js", "side-rail.js", "page-head.js"];
const ui = (...p: string[]) => join(process.cwd(), "src", "ui", ...p);

describe("where the shared chat modules are served (#3226 PR A)", () => {
  it("each moved or new module is under shared/ and in the /assets map; each old path only re-exports it", () => {
    expect(isServedAsset("agend-mark.svg")).toBe(true);
    for (const f of [...MOVED, ...NEW]) expect([f, existsSync(ui("shared", f)), isServedAsset(f)]).toEqual([f, true, true]);
    for (const f of MOVED) {
      const code = readFileSync(ui(f), "utf8").split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"));
      expect(code, f).toEqual([["chat-render.js", "preview.js", "chat-strings.js", "chat-md-strings.js"].includes(f) ? `import "/assets/${f}";` : `export * from "/assets/${f}";`]);
    }
    for (const f of NEW) expect(existsSync(ui(f)), `${f} has no old path`).toBe(false);
  });
  it("the old path and /assets are one module (one instance)", async () => {
    const pairs = [["chat-workspace-gestures.js", "createWorkspaceGestures"], ["chat-thread.js", "createThread"], ["chat-time.js", "chatTime"], ["html-attachment.js", "loadHtmlAttachment"], ["chat-msg-actions.js", "installMessageActions"], ["chat-quote.js", "installQuoteSelection"]] as const;
    for (const [f, name] of pairs) {
      const old = await import(/* @vite-ignore */ `/ui/js/${f}`), shared = await import(/* @vite-ignore */ `/assets/${f}`);
      expect(old[name], f).toBe(shared[name]);
    }
  });
  it("the Hub's own module list holds only Hub modules: it reaches the shared ones through /assets/", () => {
    expect([...HUB_UI_MODULES]).toEqual(["panel-hub.js", "hub-admin-manage.js", "hub-notifications-section.js", "hub-owner-pages.js", "hub-test-question.js", "hub-person.js", "hub-notify-keep.js", "hub-personal-agent-strings.js", "hub-client.js", "hub-strings.js", "hub-chat-store.js", "hub-chat-strings.js", "hub-quota.js", "hub-agent-intro.js", "hub-intro-notice.js", "hub-owner-strings.js", "hub-grant-strings.js", "hub-button-actions.js", "hub-preview.js", "hub-attachments.js",
      "hub-welcome.js", "hub-group-policy.js", "hub-group-strings.js", "hub-read-strings.js", "hub-quick-pairing.js", "hub-quick-strings.js", "hub-company-join.js", "hub-company-join-strings.js", "hub-this-hub.js", "hub-self-update.js", "hub-directory-notices.js", "hub-directory-notice-strings.js", "hub-directory-editor.js", "hub-directory-editor-strings.js",   // #3298 S-89/S-90
      "hub-group-search.js", "hub-join-steps.js", "hub-grant-picker.js", "hub-subject-picker.js", "hub-policy-subjects.js",
      "hub-enrolment-code.js", "hub-enrolment-code-strings.js", "hub-join-queue.js", "hub-join-approval.js", "hub-joincode-flow-strings.js", "hub-direct-regrant-strings.js", "hub-closed-chat-strings.js",   // Hub UX U2 (M-2932)
      "hub-room-strings.js", "hub-room-presence.js",   // Hub rooms §§2,5: words (#3850) + presence helper (pure, no DOM)
      "hub-room-unread.js", "hub-room-notify.js",   // Hub rooms §12
      "hub-room-new.js", "hub-room-purpose.js", "hub-room-new-strings.js", "hub-room-settings.js", "hub-room-owner-requests.js", "hub-room-owner-requests-strings.js", "hub-room-settings-strings.js", "hub-room-members.js", "hub-room-members-strings.js", "hub-invitations.js", "hub-invitations-strings.js", "hub-admin-rooms.js", "hub-admin-rooms-strings.js",   // Hub rooms, track U2
      "hub-room-list.js", "hub-room-thread.js", "hub-room-agent-strings.js", "hub-room-composer.js", "hub-popout.js", "hub-chat-split.js", "hub-assistant-admin.js", "hub-assistant-admin-strings.js", "hub-assistant-usage-strings.js",   // M-3092 (Hub rooms, track U)
      "hub-room-favorites.js",   // M-3092 S-145
      "hub-room-pins.js",        // M-3340
      "hub-room-office.js",      // M-3533 R1
      "hub-room-working.js", "hub-room-current.js", "hub-room-waiting.js", "hub-room-silent.js", "hub-room-status.js", "hub-teams.js", "hub-teams-strings.js", "hub-roles.js", "hub-permissions-summary.js", "hub-ad-groups-note.js", "hub-roles-strings.js", "hub-role-view.js", "hub-role-forms.js", "hub-role-audit.js", "hub-audit-record.js", "hub-audit-words.js", "hub-audit-export.js", "hub-audit-notice.js", "hub-role-notices.js",   // S-148
      "hub-room-search.js",   // M-3127 C: Ctrl K's search dialog
      "hub-fleet-versions.js",   // M-3137: Fleet versions
      "hub-admin-overview.js", "hub-preview-sharing.js", "hub-shared-links.js", "hub-ai-apps.js", "hub-ai-apps-strings.js", "hub-room-source.js", "hub-room-source-strings.js",   // M3256 source badges
      "hub-session-limits.js",   // M-3592: Administration → Sign-in
      "hub-email.js", "hub-email-strings.js", "hub-email-unsubscribe.js",
      "hub-people-index.js", "hub-people-query.js", "hub-people-paste.js",   // M-3975: Administration → People and Fleets → People search; the pickers' search rule
      "hub-people-choices.js",     // M-4147: the people/team/AD-group choices (AD groups a Hub admin's)
      "hub-directory-check.js",   // M-4143: Administration → Check a person with the directory
      "hub-browsers.js", "hub-external-usage.js", "hub-person-permissions.js"]);   // S-300: … and what that person can do, from where
  });
});

describe("a file's URL: the Hub's own room-scoped path, or the fleet's /ui/file/<id>", () => {
  const id = "a".repeat(32);
  let R: any, html: any;
  beforeAll(async () => { await import("/assets/chat-render.js"); R = (globalThis as any).AgendChatRender; html = await import("/assets/html-attachment.js"); });
  it("only a plain same-origin path is taken", () => {
    const hub = `/hub/v1/rooms/0b6e7c2a-1111-4222-8333-444455556666/files/${id}`;
    expect(R.attachmentUrl({ id, url: hub })).toBe(hub);
    for (const bad of ["//evil.example/x", "https://evil.example/x", "/a/../b", "/a/./b", '/x"onerror=1', "/x y", "/", "", undefined, 7])
      expect(R.attachmentUrl({ id, url: bad }), String(bad)).toBe(`/ui/file/${id}`);
  });
  it("the picture, the download link and the HTML loader all read it", async () => {
    const hub = `/hub/v1/rooms/r1/files/${id}`;
    const out = R.attachmentsHtml([{ id, name: "a.png", size: 9, kind: "photo", url: hub }, { id: "b".repeat(32), name: "b.csv", size: 9, url: "//evil.example/b" }]);
    expect(out).toContain(`<img src="${hub}"`);
    expect(out).toContain(`href="/ui/file/${"b".repeat(32)}"`);
    expect(out).not.toContain("evil.example");
    const asked: string[] = [];
    await html.loadHtmlAttachment({ id, name: "p.html", size: 5, url: hub }, async (u: string) => { asked.push(u); return { ok: true, arrayBuffer: async () => new TextEncoder().encode("<p>x</p>").buffer }; });
    await html.loadHtmlAttachment({ id, name: "p.html", size: 5 }, async (u: string) => { asked.push(u); return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) }; });
    expect(asked).toEqual([hub, `/ui/file/${id}`]);
  });
});

describe("ComposerInput, RailFrame and PageHead", () => {
  let p: AppPage, C: any, Rail: any, Head: any;
  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19283/ui", storage: { agend_tour_done: "1" } });
    C = await import("/assets/chat-composer.js"); Rail = await import("/assets/side-rail.js"); Head = await import("/assets/page-head.js");
  });
  afterAll(() => p.restore());
  const props = (over: Record<string, unknown> = {}) => {
    const got: string[] = [];
    return { got, props: { value: "", placeholder: "Ask Alpha", onValue: (v: string) => got.push(v), onKeyDown: () => {}, onPaste: () => {},
      stop: { hidden: true, disabled: false, title: "Stop", label: "Stop", onClick: () => {} },
      send: { hidden: false, disabled: true, label: "Send", onClick: () => {} }, ...over } };
  };
  it("the box is the IME's while composing: the draft is handed over once, at compositionend", async () => {
    const { got, props: pr } = props();
    await p.mount(h(C.ComposerInput, pr)); await settle(2);
    const box = p.root.querySelector("#msgIn");
    fire(box, "compositionstart", {});
    box.value = "ㄋ"; fire(box, "input", { isComposing: true });
    box.value = "你"; fire(box, "input", { isComposing: true });
    expect(got).toEqual([]);
    fire(box, "compositionend", {});
    expect(got).toEqual(["你"]);
    box.value = "你好"; fire(box, "input", {});
    expect(got).toEqual(["你", "你好"]);
    expect([box.getAttribute("aria-label"), p.root.querySelector(".composer-ph").textContent]).toEqual(["Ask Alpha", "Ask Alpha"]);
    await p.unmount();
  });
  it("Attach only when asked for; its files go to the caller", async () => {
    const files: unknown[] = [];
    const { props: none } = props();
    await p.mount(h(C.ComposerInput, none)); await settle(2);
    expect([p.root.querySelector("#attachBtn"), p.root.querySelector('input[type="file"]')]).toEqual([null, null]);
    await p.unmount();
    const { props: withAttach } = props({ attach: { title: "Attach a file", onFiles: (l: unknown) => files.push(l) } });
    await p.mount(h(C.ComposerInput, withAttach)); await settle(2);
    expect(p.root.querySelector("#attachBtn").getAttribute("aria-label")).toBe("Attach a file");
    const input = p.root.querySelector('input[type="file"]'); (input as any).files = ["f1"]; fire(input, "change", {});
    expect(files).toEqual([["f1"]]);
    // M-2904: the composer row has no Stop (it is WorkBarView's), so its width never changes with the agent's state.
    expect([p.root.querySelector("#sendBtn").disabled, p.root.querySelector("#stopBtn")]).toEqual([true, null]);
    await p.unmount();
  });
  it("M-2904 (Fable #3653): panel-chat still hands ComposerInput a hidden stop — an older chat-composer.js (kept by a tab that loaded the Hub panel first) reads stop.* with no default", () => {
    const src = readFileSync(ui("panel-chat.js"), "utf8");
    expect(src).toMatch(/const HIDDEN_STOP = Object\.freeze\(\{ hidden: true, disabled: true, title: "", label: "", onClick: \(\) => \{\} \}\);/);
    const at = src.indexOf("<${ComposerInput}");
    expect(src.slice(at, src.indexOf("/>", at))).toContain("stop=${HIDDEN_STOP}");
  });
  it("M-2904: WorkBarView draws Stop only when given one, beside what it stops", async () => {
    let stopped = 0;
    await p.mount(h(C.WorkBarView, { kind: "working", label: "Alpha is working…", elapsed: "3s", elapsedTitle: "t" })); await settle(2);
    expect(p.root.querySelector("#stopBtn")).toBeNull();
    await p.unmount();
    await p.mount(h(C.WorkBarView, { kind: "working", label: "Alpha is working…", elapsed: "3s", elapsedTitle: "t", stop: { disabled: false, title: "Stop the reply", label: "停止回覆", onClick: () => { stopped++; } } })); await settle(2);
    const stop = p.root.querySelector(".work-bar #stopBtn");
    expect([stop.getAttribute("aria-label"), stop.textContent]).toEqual(["停止回覆", "停止回覆"]);
    fire(stop, "click", {});
    expect(stopped).toBe(1);
    await p.unmount();
  });
  it("RailFrame: the usage rail's frame; × is the caller's", async () => {
    let closed = 0;
    await p.mount(h(Rail.RailFrame, { trust: "hub-context", label: "About this chat", title: "Info", closeLabel: "Hide", onClose: () => { closed++; } }, h("p", null, "body")));
    await settle(2);
    const aside = p.root.querySelector("aside.u-rail");
    expect([aside.getAttribute("data-trust"), aside.getAttribute("aria-label"), aside.querySelector(".u-rail-head h2").textContent, aside.querySelector(".u-rail-body p").textContent])
      .toEqual(["hub-context", "About this chat", "Info", "body"]);
    fire(aside.querySelector(".u-rail-head button"), "click", {});
    expect(closed).toBe(1);
    await p.unmount();
  });
  it("PageHead: Settings' page head (title, scope, lead, actions only when there are some)", async () => {
    await p.mount(h(Head.PageHead, { title: "My shared agents", scope: "You", lead: "Who may ask them" })); await settle(2);
    const head = p.root.querySelector("header.s-page-head");
    expect([head.querySelector("h2").textContent, head.querySelector(".s-scope").textContent, head.querySelector(".s-page-lead").textContent, head.querySelector(".s-page-actions")])
      .toEqual(["My shared agents", "You", "Who may ask them", null]);
    await p.unmount();
  });
});
