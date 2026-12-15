// M-4521 (Neon on #5294): Agent details imports sub-topics.js, so a tab opened before an upgrade can keep the OLD
// sub-topics.js and then load the new panel-chat.js. The old module has none of M-4521's exports (isSubTopicMenuItem,
// subTopicFirstLine, subTopicMenuItems); a named import of them failed to link and Chat stayed blank. Here the module is
// the old one (a missing name on a vitest mock throws when read), and a parent's and a child's chats still render.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

vi.mock("../src/ui/sub-topics.js", async (original) => {
  const { isSubTopicMenuItem: _a, subTopicFirstLine: _b, subTopicMenuItems: _c, refusalText: _d, shownAs: _e, closeSubTopic: _f, ...old } = await original<Record<string, unknown>>();
  return old;
});

let p: AppPage, app: any, chat: any;
const realFetch = globalThis.fetch, listeners = new Map<string, Array<(value: any) => void>>();
const emit = (event: string, value: any) => { for (const listener of listeners.get(event) || []) listener(value); };
const fetchFake = async () => ({ ok: true, status: 200, json: async () => ({}) });
const row = (name: string, extra: Record<string, unknown> = {}) => ({ name, status: "running", state: "idle", execution_state: "idle", backend: "claude-code", model: "sonnet", ...extra });
beforeAll(async () => {
  p = page({ url: "http://localhost/ui", storage: { agend_lang: "en", agend_tour_done: "1" } });
  globalThis.fetch = fetchFake as any;
  const { setLang } = await import("/assets/app-i18n.js"); setLang("en", { store: false });
  app = await import("/assets/app-store.js"); chat = await import("/ui/js/panel-chat.js");
  chat.boot({ stream: { on(event: string, listener: (value: any) => void) { const rows = listeners.get(event) || []; rows.push(listener); listeners.set(event, rows); return () => {}; } }, boot: null, deps: { fetch: fetchFake } });
});
afterEach(async () => { await p.unmount(); chat.forgetKeptThreads(); });
afterAll(() => { p.restore(); globalThis.fetch = realFetch; });

describe("Chat with a sub-topics.js from before M-4521 (stale tab)", () => {
  it("the stale module really lacks the new exports", async () => {
    // @ts-expect-error — a JS module of the app, with no types
    const sub = await import("../src/ui/sub-topics.js");
    expect(["isSubTopicMenuItem", "subTopicFirstLine", "subTopicMenuItems"].some((k) => k in sub)).toBe(false);
  });
  it.each([["a parent", "atlas"], ["a sub-topic", "atlas-sub1"]])("still renders the chat of %s", async (_label, name) => {
    const status = { instances: [row("atlas"), row("atlas-sub1", { parent: "atlas", sub_topic: { title: "Plan", state: "open", started_at: "2026-12-14T00:00:00Z" } })], uptime: 1 };
    app.applyStatus(status); emit("status", status);
    await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: name }, navKey: `chat:${name}` })); await settle(8);
    expect(p.root.querySelector(".p-chat")).not.toBeNull();
  });
  it("panel-chat.js names only pre-M-4521 exports of sub-topics.js; the new ones go through the namespace", () => {
    const src = readFileSync(join(process.cwd(), "src", "ui", "panel-chat.js"), "utf8");
    const named = /import \{([^}]*)\} from "\.\/sub-topics\.js"/.exec(src)![1].split(",").map((s) => s.trim()).filter(Boolean);
    expect(named.filter((n) => ["isSubTopicMenuItem", "subTopicFirstLine", "subTopicMenuItems", "refusalText", "shownAs", "closeSubTopic"].includes(n))).toEqual([]);
    expect(src).toContain('import * as subTopics from "./sub-topics.js";');
    // A Split Chat pane (or a pop-out) hides the header's chip, as a narrow screen does: its ⋯ gets the sub-topic items.
    expect(src).toContain("narrow: chipHidden(pane)");
    expect(src).toContain('export const chipHidden = (pane) => narrowScreen() || !!pane || new URLSearchParams(location.search).get("presentation") === "popout";');
  });
});
