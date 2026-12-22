/**
 * M-4856: on phone widths the chat top bar shrinks the #5567 CLI marker to a small backend logo beside the name
 * and status dot so the name isn't truncated; tapping (or keyboard-activating) it shows the full "CLI · model".
 * Desktop (e.g. 1228 px) stays unchanged. Works for regular chats and sub-topic chats.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" });
const base = {
  name: "web-dev",
  display_name: "AgEnD Developer",
  status: "running",
  backend: "claude-code",
  model: "claude-opus-5-5",
  effort: "high",
  context_pct: 56,
};

let chat: any;
beforeAll(async () => {
  // @ts-expect-error — JS app module
  await import("../src/ui/chat-render.js");
  const dom = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  // @ts-expect-error — JS app module
  chat = await import("../src/ui/panel-chat.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: () => new Promise(() => {}) } });
  dom.restore();
});

afterEach(async () => {
  for (const p of mounted.splice(0)) {
    await p.unmount();
    p.restore();
  }
});

const PANELS = () => new Map<string, any>([
  ["chat", { load: async () => chat.ChatPanel }],
  ...["view", "fleet", "settings", "needs", "details", "log"].map((k) => [k, { Component: () => h("div", { class: `stub-${k}` }, k) }] as [string, any]),
]);

function windowOf(width: number) {
  const queries = new Map<string, { matches: boolean; listeners: Set<() => void> }>();
  const matches = (q: string, w: number) => {
    const m = /max-width:\s*(\d+)px/.exec(q);
    return m ? w <= Number(m[1]) : false;
  };
  const mm = (q: string) => {
    let e = queries.get(q);
    if (!e) {
      e = { matches: matches(q, width), listeners: new Set() };
      queries.set(q, e);
    }
    const entry = e;
    return {
      get matches() { return entry.matches; },
      addEventListener: (_: string, f: () => void) => entry.listeners.add(f),
      removeEventListener: (_: string, f: () => void) => entry.listeners.delete(f),
    };
  };
  return {
    mm,
    resize(w: number) {
      width = w;
      for (const [q, e] of queries) {
        const now = matches(q, w);
        if (now !== e.matches) {
          e.matches = now;
          for (const f of e.listeners) f();
        }
      }
    },
  };
}

async function openChat(
  width: number,
  instances: Record<string, unknown>[] = [base],
  target = "web-dev",
  opts: { lang?: string; guest?: boolean } = {},
) {
  const win = windowOf(width);
  const pg = page({
    url: `http://127.0.0.1:19280/ui/chat/${encodeURIComponent(target)}`,
    storage: { agend_tour_done: "1", ...(opts.lang ? { agend_lang: opts.lang } : {}) },
  });
  mounted.push(pg);
  (globalThis as any).matchMedia = win.mm;
  (pg.window as any).matchMedia = win.mm;
  (globalThis as any).fetch = fakeFetch;
  const { setLang } = await import("/assets/app-i18n.js");
  setLang(opts.lang || "en");
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  if (opts.guest) pg.document.body.dataset.tier = "guest";
  else delete pg.document.body.dataset.tier;
  startRouter(pg.window);
  applyStatus({ instances });
  await pg.mount(h(Shell, { panels: PANELS(), onNewInstance() {} }));
  await settle(8);
  return { pg, win };
}

describe("M-4856: phone chat top-bar compact CLI logo", () => {
  it("at 390 px renders only the small CLI logo beside the name/dot and reveals full 'CLI · model' on tap", async () => {
    const { pg } = await openChat(390);
    const head = pg.root.querySelector(".p-chat > .panel-head");
    expect(head.querySelector(".chat-cli")).toBeNull();
    expect(head.querySelector(".chat-model-entry")).toBeNull();

    const btn = head.querySelector(".cli-badge-btn") as any;
    expect(btn).not.toBeNull();
    expect(btn.querySelector(".cli-product-mark")?.getAttribute("data-cli")).toBe("claude-code");
    expect(btn.getAttribute("aria-label")).toBe("CLI and model: Claude Code · claude-opus-5-5");
    expect(btn.getAttribute("title")).toBe("Claude Code · claude-opus-5-5");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(head.querySelector(".cli-badge-pop")).toBeNull();

    fire(btn, "click");
    await settle(4);

    expect(btn.getAttribute("aria-expanded")).toBe("true");
    const popId = btn.getAttribute("aria-controls");
    const pop = head.querySelector(".cli-badge-pop") as any;
    expect(pop).not.toBeNull();
    expect(pop.getAttribute("id")).toBe(popId);
    expect(pop.getAttribute("role")).toBe("status");
    expect(pop.textContent.replace(/\s+/g, " ").trim()).toBe("Claude Code · claude-opus-5-5");

    // Clicking the button again toggles it closed
    fire(btn, "click");
    await settle(4);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(head.querySelector(".cli-badge-pop")).toBeNull();
  });

  it("closes on Escape (restoring focus without bubbling), Tab, and outside pointerdown", async () => {
    const { pg } = await openChat(390);
    const head = pg.root.querySelector(".p-chat > .panel-head");
    const btn = head.querySelector(".cli-badge-btn") as any;

    // Open and dismiss via Escape
    fire(btn, "click");
    await settle(4);
    expect(head.querySelector(".cli-badge-pop")).not.toBeNull();

    let bubbled = false;
    const onBubble = () => { bubbled = true; };
    document.addEventListener("keydown", onBubble);
    try {
      const esc = new Event("keydown", { bubbles: true, cancelable: true }) as any;
      esc.key = "Escape";
      document.dispatchEvent(esc);
      await settle(4);
      expect(head.querySelector(".cli-badge-pop")).toBeNull();
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect(bubbled).toBe(false);
    } finally {
      document.removeEventListener("keydown", onBubble);
    }

    // Open and dismiss via outside pointerdown
    fire(btn, "click");
    await settle(4);
    expect(head.querySelector(".cli-badge-pop")).not.toBeNull();
    const h1 = head.querySelector("h1");
    fire(h1, "pointerdown");
    await settle(4);
    expect(head.querySelector(".cli-badge-pop")).toBeNull();

    // Open and dismiss via Tab
    fire(btn, "click");
    await settle(4);
    expect(head.querySelector(".cli-badge-pop")).not.toBeNull();
    const tab = new Event("keydown", { bubbles: true, cancelable: true }) as any;
    tab.key = "Tab";
    document.dispatchEvent(tab);
    await settle(4);
    expect(head.querySelector(".cli-badge-pop")).toBeNull();
  });

  it("works on sub-topic chats at 390 px and keeps desktop 1228 px unchanged", async () => {
    const parent = { ...base, name: "atlas", display_name: "Atlas", backend: "codex", model: "gpt-6.3" };
    const child = {
      ...base,
      name: "atlas-sub-1",
      backend: "codex",
      model: "gpt-6.3",
      parent: "atlas",
      sub_topic: { title: "Mobile header layout", state: "open" },
    };

    const { pg, win } = await openChat(390, [parent, child], "atlas-sub-1");
    const head = pg.root.querySelector(".p-chat > .panel-head");
    expect(head.querySelector("h1")?.textContent).toBe("Mobile header layout");
    expect(head.querySelector(".chat-cli")).toBeNull();
    const btn = head.querySelector(".cli-badge-btn");
    expect(btn?.querySelector(".cli-product-mark")?.getAttribute("data-cli")).toBe("codex");
    fire(btn, "click");
    await settle(4);
    expect(head.querySelector(".cli-badge-pop")?.textContent.replace(/\s+/g, " ").trim()).toBe("Codex · gpt-6.3");

    // Resize to desktop 1228 px: switches back to desktop .chat-cli strip and removes .cli-badge
    win.resize(1228);
    await settle(6);
    expect(head.querySelector(".cli-badge")).toBeNull();
    expect(head.querySelector(".chat-cli")?.textContent.replace(/\s/g, "")).toBe("Codex·gpt-6.3");
    expect(head.querySelector(".sub-topic-of a")?.getAttribute("href")).toBe("/ui/chat/atlas");
  });

  it("handles missing model with zh-TW CLI-only label", async () => {
    const { pg } = await openChat(390, [{ ...base, model: "" }], "web-dev", { lang: "zh-TW" });
    const btn = pg.root.querySelector(".p-chat .cli-badge-btn");
    expect(btn?.getAttribute("aria-label")).toBe("CLI：Claude Code");
    fire(btn, "click");
    await settle(4);
    expect(pg.root.querySelector(".p-chat .cli-badge-pop")?.textContent.trim()).toBe("Claude Code");
  });

  it("shows read-only CLI, model, effort and context on guest phone badge with no picker", async () => {
    const { pg } = await openChat(390, [{ ...base, effort: "high", context_pct: 42 }], "web-dev", { lang: "zh-TW", guest: true });
    const gBtn = pg.root.querySelector(".p-chat .cli-badge-btn");
    expect(gBtn?.getAttribute("aria-label")).toBe("CLI 與模型：Claude Code · claude-opus-5-5 · high · 42%");
    expect(gBtn?.getAttribute("title")).toBe("Claude Code · claude-opus-5-5 · high · 42%");
    fire(gBtn, "click");
    await settle(4);
    const pop = pg.root.querySelector(".p-chat .cli-badge-pop");
    expect(pop?.textContent.replace(/\s+/g, " ").trim()).toBe("Claude Code · claude-opus-5-5 · high · 42%");
    expect(pop?.querySelectorAll("button").length).toBe(0);
    expect(pg.root.querySelector(".p-chat .panel-head button.hd-chip")).toBeNull();
  });

  it("scopes compact CLI badge styles out of split and pop-out headers", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/model-picker.css"), "utf8");
    expect(css).toContain(".ws-pane-head .panel-sub .cli-badge { display: none; }");
    const lines = css.split("\n").filter((l) => l.includes(".cli-badge") && !l.startsWith(".ws-pane-head"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain(".panel-head:not(.ws-pane-head)");
  });
});
