/**
 * M-5775: Guest web view localizes the server resolver's default-model explanations without exposing `model_source`
 * to guests (preserving the M-4936 projection boundary).
 * - `guestStatus()` still omits `model_source`.
 * - `modelText()` translates all known resolver explanations and CLI defaults in zh-TW (leaving EN unchanged),
 *   whether `model_source` is present or omitted on a guest row.
 * - Mounted guest desktop chat header, phone CLI badge popover, and sidebar tooltip all show zh-TW in zh-TW and
 *   keep EN unchanged in EN.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { guestStatus } from "../src/web-guest-access.js";
import { fire } from "./helpers/mini-dom.js";
import { settle, type AppPage } from "./helpers/app-harness.js";

const mounted: AppPage[] = [];
const realFetch = (globalThis as { fetch?: unknown }).fetch;

afterEach(async () => {
  for (const p of mounted.splice(0)) {
    await p.unmount();
    p.restore();
  }
  (globalThis as { fetch?: unknown }).fetch = realFetch;
  vi.resetModules();
});

async function loadNav(lang: "en" | "zh-TW") {
  vi.resetModules();
  const harness = await import("./helpers/app-harness.js");
  const pg = harness.page({ url: "http://127.0.0.1:19280/ui" });
  mounted.push(pg);
  const i18n = await import("/assets/app-i18n.js" as string);
  i18n.setLang(lang, { store: false });
  const nav = await import("/assets/instance-nav.js" as string);
  return { nav, i18n };
}

describe("M-5775 modelText on guest status rows (without model_source)", () => {
  const cases: Array<[string, string, string]> = [
    ["default (detected when it starts)", "default (detected when it starts)", "預設（啟動時偵測）"],
    ["default (this CLI does not report a default)", "default (this CLI does not report a default)", "預設（這個 CLI 不提供預設值）"],
    ["default (saved shared default waits for next restart)", "default (saved shared default waits for next restart)", "預設（已儲存的共用預設，下次重開後生效）"],
    ["default (unresolved)", "default (unresolved)", "預設（尚未確認）"],
    ["default", "default", "預設"],
    ["auto (default)", "auto (default)", "auto（預設）"],
    ["gpt-5.5 (default)", "gpt-5.5 (default)", "gpt-5.5（預設）"],
  ];

  it("zh-TW translates every known default-model explanation and CLI default on guest rows while keeping model_source stripped", async () => {
    const { nav } = await loadNav("zh-TW");
    for (const [raw, , zh] of cases) {
      const projected = guestStatus({
        instances: [{ name: "docs", status: "running", backend: "claude-code", model: raw, model_source: "unresolved" }],
      }, new Set(["docs"])).instances[0]!;
      expect(Object.prototype.hasOwnProperty.call(projected, "model_source")).toBe(false);
      expect(nav.modelText(projected), raw).toBe(zh);
    }
    // Admin rows with explicit model_source still work for new reasons, bare cli-default, and live models.
    expect(nav.modelText({ model: "default (saved shared default waits for next restart)", model_source: "unresolved" })).toBe("預設（已儲存的共用預設，下次重開後生效）");
    expect(nav.modelText({ model: "default (unresolved)", model_source: "unresolved" })).toBe("預設（尚未確認）");
    expect(nav.modelText({ model: "default", model_source: "cli-default" })).toBe("預設");
    expect(nav.modelText({ model: "claude-opus-5-5 (default)", model_source: "live" })).toBe("claude-opus-5-5 (default)");
    // Real model names and unknown parentheticals on guest rows stay untouched.
    expect(nav.modelText({ model: "claude-opus-5-5" })).toBe("claude-opus-5-5");
    expect(nav.modelText({ model: "Opus 5.5 (claude-opus-5-5)" })).toBe("Opus 5.5 (claude-opus-5-5)");
    expect(nav.modelText({ model: "default (custom-tag)" })).toBe("default (custom-tag)");
  });

  it("EN stays unchanged for every guest default-model string", async () => {
    const { nav } = await loadNav("en");
    for (const [raw, en] of cases) {
      const projected = guestStatus({
        instances: [{ name: "docs", status: "running", backend: "claude-code", model: raw, model_source: "unresolved" }],
      }, new Set(["docs"])).instances[0]!;
      expect(nav.modelText(projected), raw).toBe(en);
    }
  });
});

describe("M-5775 mounted guest chat header, phone badge, and sidebar tooltip", () => {
  async function mountGuestChat(opts: { lang: "en" | "zh-TW"; width: number; model: string }) {
    vi.resetModules();
    // @ts-expect-error — JS app module
    await import("../src/ui/chat-render.js");
    const harness = await import("./helpers/app-harness.js");
    const mm = (q: string) => {
      const m = /max-width:\s*(\d+)px/.exec(q);
      return { matches: m ? opts.width <= Number(m[1]) : false, addEventListener() {}, removeEventListener() {} };
    };
    const pg = harness.page({
      url: "http://127.0.0.1:19280/ui/chat/example-docs",
      storage: { agend_tour_done: "1", agend_lang: opts.lang },
    });
    mounted.push(pg);
    (globalThis as any).matchMedia = mm;
    (pg.window as any).matchMedia = mm;
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).startsWith("/ui/history") ? { messages: [] } : {}),
      text: async () => "{}",
    });
    pg.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: { lang: opts.lang } }));
    pg.document.body.setAttribute("data-tier", "guest");
    pg.document.body.setAttribute("data-guest-name", "Example Guest");
    pg.document.body.setAttribute("data-guest-platform", "discord");

    const { setLang } = await import("/assets/app-i18n.js" as string);
    setLang(opts.lang, { store: false });
    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell } = await import("/assets/app-shell.js" as string);
    const chat = await import("/ui/js/panel-chat.js" as string);
    chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: (globalThis as any).fetch } });

    const projected = guestStatus({
      instances: [{
        name: "example-docs",
        display_name: opts.lang === "zh-TW" ? "文件範例" : "Example Docs",
        status: "running",
        state: "idle",
        execution_state: "idle",
        backend: "claude-code",
        model: opts.model,
        model_source: "unresolved",
      }],
    }, new Set(["example-docs"]));

    startRouter(pg.window);
    applyStatus(projected);

    await pg.mount(harness.h(Shell, {
      panels: new Map<string, any>([["chat", { load: async () => chat.ChatPanel }]]),
      onNewInstance: () => {},
    }));
    await settle(8);
    return pg;
  }

  it("zh-TW desktop guest header and sidebar tooltip show 「預設（啟動時偵測）」 with no English explanation", async () => {
    const pg = await mountGuestChat({ lang: "zh-TW", width: 1280, model: "default (detected when it starts)" });
    const cli = pg.root.querySelector(".p-chat > .panel-head .chat-cli");
    const text = cli?.textContent.replace(/\s+/g, " ").trim();
    expect(text).toBe("Claude Code · 預設（啟動時偵測）");
    expect(cli?.getAttribute("aria-label")).toBe("Claude Code · 預設（啟動時偵測）");
    expect(cli?.querySelector(".chat-cli-model")?.getAttribute("data-short")).toBe("預設");
    const rowTip = pg.root.querySelector('[data-agent-row="example-docs"] a.inst')?.getAttribute("title") ?? "";
    expect(rowTip).toContain("模型：預設（啟動時偵測）");
    expect(rowTip).not.toContain("detected when it starts");
  });

  it("zh-TW phone guest CLI badge shows 「Claude Code · 預設（啟動時偵測）」", async () => {
    const pg = await mountGuestChat({ lang: "zh-TW", width: 390, model: "default (detected when it starts)" });
    const badge = pg.root.querySelector(".p-chat > .panel-head .cli-badge-btn");
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute("aria-label")).toContain("Claude Code · 預設（啟動時偵測）");
    fire(badge, "click");
    await settle(4);
    const pop = pg.root.querySelector(".cli-badge-pop");
    expect(pop?.textContent.replace(/\s+/g, " ").trim()).toContain("Claude Code · 預設（啟動時偵測）");
  });

  it("EN desktop guest header and sidebar tooltip stay unchanged", async () => {
    const pg = await mountGuestChat({ lang: "en", width: 1280, model: "default (detected when it starts)" });
    const cli = pg.root.querySelector(".p-chat > .panel-head .chat-cli");
    expect(cli?.textContent.replace(/\s+/g, " ").trim()).toBe("Claude Code · default (detected when it starts)");
    const rowTip = pg.root.querySelector('[data-agent-row="example-docs"] a.inst')?.getAttribute("title") ?? "";
    expect(rowTip).toContain("Model: default (detected when it starts)");
  });
});
