/**
 * M-5889: Fleet phone chat polish (M-5874 findings 6, 7, 8, and small finding 9 items):
 *  - Finding 6: 44 px (`var(--tap)`) phone tap areas across Fleet chat, file cards, code blocks,
 *    question answers, filter box/clear, attached file chip ×, reply cancel ×, and picture viewer.
 *  - Finding 7: shared `::placeholder` contrast >= 4.5:1 in light and dark themes across all palettes.
 *  - Finding 8: stopping toast matches status line ("Stopping…" / "正在停止…" while busy; "Stopped" / "已停止"
 *    when idle) and zh-TW stop wording consistently uses 停止 (no 中止).
 *  - Finding 9: quick-reply form label/placeholder, localized non-duplicate model menu descriptions,
 *    wide table scroll shadows, wrapped attached file chips on phone, and picture viewer filename visible.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const readUi = (rel: string) => readFileSync(join(process.cwd(), "src/ui", rel), "utf8");

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Expected 6-digit hex, got ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(m[1]!.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("M-5889 Finding 6: 44 px phone tap targets in Fleet chat", () => {
  it("sizes all Fleet chat controls under @media (max-width: 899px), (pointer: coarse) to var(--tap)", () => {
    const css = readUi("shared/app.css");
    const blockStart = css.indexOf("/* M-5889 (style guide rule 7):");
    expect(blockStart).toBeGreaterThan(-1);
    const block = css.slice(blockStart);
    for (const rule of [
      ".msg-tools .chip-btn { min-width: var(--tap); min-height: var(--tap);",
      ".codeblock > .cb-head { padding-block: 0; }",
      ".codeblock > .cb-head .chip-btn { min-width: var(--tap); min-height: var(--tap);",
      ".codeblock .cb-more { min-height: var(--tap); }",
      ".text-card .tc-head { flex-wrap: wrap; }",
      ".text-card .tc-head :is(.btn, a.btn), .text-card .tc-more { min-width: var(--tap); min-height: var(--tap); }",
      ".html-card .pv-head :is(.btn, a.btn), .html-card .pv-menu > summary, .html-card .pv-menu[open] > .chip-btn {",
      ".prompt .acts .btn, .prompt .prompt-text .btn, .rb-row .rb-btn, .rb-row.secret-ask .btn,",
      ".perm-card .perm-actions .btn, .sub-topic-actions .btn { min-width: var(--tap); min-height: var(--tap); }",
      ".v-filter-box { min-height: var(--tap); }",
      ".v-filter-clear { min-width: var(--tap); min-height: var(--tap); }",
      ".file-chip .chip-x { min-width: var(--tap); min-height: var(--tap);",
      ".reply-bar .reply-cancel { min-width: var(--tap); min-height: var(--tap); }",
      ".lb .lb-bar .icon-btn, .lb .lb-bar .btn, .lb .lb-nav, .lb .lb-trouble .btn { min-width: var(--tap); min-height: var(--tap);",
    ]) {
      expect(block).toContain(rule);
    }
    const annotate = readUi("shared/image-annotate.css");
    expect(annotate).toContain("@media (max-width: 899px), (pointer: coarse)");
    const bar = readUi("shared/chat-work-bar.css");
    expect(bar).toContain(".chat-meta { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); height: 36px;");
    expect(bar).toContain(".chat-meta-right .focus-switch { min-height: var(--tap); min-width: var(--tap); }");
    expect(bar).toContain(".chat-meta-right .webauth-row :is(button, a) { min-height: var(--tap); min-width: var(--tap);");
    expect(bar).toContain(".chat-meta-stop { min-height: var(--tap); min-width: var(--tap);");
  });
});

describe("M-5889 Finding 7: placeholder contrast >= 4.5:1 in light and dark", () => {
  it("defines shared ::placeholder with var(--text-3) and opacity: 1, plus dark lightbox override", () => {
    const app = readUi("shared/app.css");
    expect(app).toContain("input::placeholder, textarea::placeholder { color: var(--text-3); opacity: 1; }");
    expect(app).toContain(".composer textarea::placeholder { color: var(--text-3); opacity: 1; }");
    expect(app).toContain(".v-filter-box input::placeholder { color: var(--text-3); opacity: 1; }");
    expect(app).toContain(".p-windows-cli .windows-cli-field ::placeholder { color: var(--text-3); opacity: 1; }");
    const tb = readUi("shared/task-board.css");
    expect(tb).toContain(".cmd-ask-reply input::placeholder { color: var(--text-3); opacity: 1; }");
    expect(tb).toContain(".cmd-peek-foot input::placeholder { color: var(--text-3); opacity: 1; }");
    const annotate = readUi("shared/image-annotate.css");
    expect(annotate).toContain(".lb .an-text input::placeholder { color: color-mix(in srgb, var(--media-ink) 75%, transparent); opacity: 1; }");
  });

  it("var(--text-3) achieves >= 4.5:1 against --bg, --surface, and --surface-2 in default dark and light themes", () => {
    const tokens = readUi("shared/tokens.css");
    const darkStart = tokens.indexOf(":root {");
    const darkBlock = tokens.slice(darkStart, tokens.indexOf("\n}", darkStart));
    const lightStart = tokens.indexOf(':root[data-theme="light"] {');
    const lightBlock = tokens.slice(lightStart, tokens.indexOf("\n}", lightStart));
    const pick = (css: string, name: string) => {
      const m = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css);
      expect(m, `${name} in tokens.css`).toBeTruthy();
      return m![1]!;
    };
    for (const [label, block] of [["dark", darkBlock], ["light", lightBlock]] as const) {
      const fg = pick(block, "--text-3");
      for (const bgName of ["--bg", "--surface", "--surface-2"]) {
        const ratio = contrast(fg, pick(block, bgName));
        expect(ratio, `${label} --text-3 (${fg}) on ${bgName}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("M-5889 Finding 8: stopping toast/status consistency & zh-TW 停止 unity", () => {
  it("toasts Stopping… while busy and Stopped when idle, and uses 停止 (no 中止) across zh-TW stop strings", async () => {
    const dom = installDom({ storage: { agend_lang: "en" } });
    try {
      const i18n = await import("/assets/app-i18n.js");
      await import("/assets/chat-strings.js" as string);
      await import("/assets/chat-render.js" as string);
      const { createChatStore } = await import("../src/ui/chat-store.js" as string);
      const toasts: string[] = [];
      const store = createChatStore({
        t: i18n.t,
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ cancelled: "w" }), text: async () => '{"cancelled":"w"}' }),
        toast: (msg: string) => { toasts.push(msg); },
        setTimeout: () => 1,
      });

      // Busy: toast must say Stopping…, matching status line
      i18n.setLang("en", { store: false });
      store.state.exec.w = "working";
      await store.cancelReply("w");
      expect(store.state.stopping.w).toBe(true);
      expect(toasts.at(-1)).toBe("w: Stopping…");

      // Idle: toast says Stopped
      delete store.state.stopping.w;
      store.state.exec.w = "idle";
      await store.cancelReply("w");
      expect(store.state.stopping.w).toBeFalsy();
      expect(toasts.at(-1)).toBe("w: Stopped");

      // zh-TW: consistently 停止, zero 中止
      i18n.setLang("zh-TW", { store: false });
      store.state.exec.w = "working";
      await store.cancelReply("w");
      expect(toasts.at(-1)).toBe("w: 正在停止…");

      delete store.state.stopping.w;
      store.state.exec.w = "idle";
      await store.cancelReply("w");
      expect(toasts.at(-1)).toBe("w: 已停止");

      for (const [key, expected] of [
        ["chat.stopping", "正在停止 {0}…"],
        ["chat.metaStopping", "停止中…"],
        ["chat.stopReply", "停止回覆"],
        ["chat.stopRequested", "正在停止…"],
        ["chat.stopSent", "已停止"],
        ["chat.tick_cancelled", "按下停止後已取消"],
      ] as const) {
        const val = key === "chat.stopping" ? i18n.t(key, "{0}") : i18n.t(key);
        expect(val, key).toBe(expected);
        expect(val, `${key} should not contain 中止`).not.toContain("中止");
      }
      i18n.setLang("en", { store: false });
    } finally {
      dom.restore();
    }
  });
});

describe("M-5889 Finding 9: quick-reply form, model list, tables, attached files, picture viewer", () => {
  let pg: AppPage | null = null;
  afterEach(async () => {
    if (pg) { await pg.unmount(); pg.restore(); pg = null; }
    vi.unstubAllGlobals();
  });

  it("9.1 quick-reply editor shows a visible label (distinct for add vs edit) and placeholder in EN and zh-TW", async () => {
    pg = page({ storage: { agend_lang: "en" } });
    const view = { rev: 1, values: { "chat.quickReplies": { "agent:a": ["First reply"] } } };
    pg.document.documentElement.setAttribute("data-prefs", JSON.stringify(view));
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("en", { store: false });
    const ui = await import("/ui/js/quick-replies.js" as string);
    function View() {
      const data = ui.useReplyLists();
      return h(ui.QuickReplies, { lists: data, scope: "agent:a", store: { sendQuickReply: vi.fn() }, target: "a", insert: vi.fn(), draft: "" });
    }
    await pg.mount(h(View, {}));

    // Add mode
    fire(pg.root.querySelector(".qr-add"), "click");
    await settle();
    const addLabel = pg.root.querySelector(".qr-edit .qr-edit-label");
    const addArea = pg.root.querySelector(".qr-edit textarea");
    expect(addLabel?.textContent?.trim()).toBe("Save a quick reply");
    expect(addLabel?.getAttribute("for")).toBe(addArea?.getAttribute("id"));
    expect(addArea?.getAttribute("placeholder")).toBe("Type a message you send often…");
    expect(addArea?.getAttribute("aria-label")).toBe("Save a quick reply");

    // Cancel, then open Edit mode on existing item
    fire(pg.root.querySelector(".qr-edit button"), "click");
    await settle();
    fire(pg.root.querySelector(".qr-chip"), "contextmenu");
    await settle();
    fire(pg.root.querySelectorAll(".qr-menu button")[0], "click");
    await settle();
    const editLabel = pg.root.querySelector(".qr-edit .qr-edit-label");
    const editArea = pg.root.querySelector(".qr-edit textarea");
    expect(editLabel?.textContent?.trim()).toBe("Edit quick reply");
    expect(editArea?.getAttribute("aria-label")).toBe("Edit quick reply");

    // zh-TW (re-render open editor with zh-TW language)
    i18n.setLang("zh-TW", { store: false });
    await pg.mount(h(View, {}));
    await settle();
    expect(pg.root.querySelector(".qr-edit .qr-edit-label")?.textContent?.trim()).toBe("編輯常用訊息");
    expect(pg.root.querySelector(".qr-edit textarea")?.getAttribute("placeholder")).toBe("輸入常傳的訊息…");
    i18n.setLang("en", { store: false });
  });

  it("9.2 modelRowCopy localizes default/opusplan/[1m] in zh-TW and avoids duplicate subtitles", async () => {
    const dom = installDom({ storage: { agend_lang: "en", agend_tour_done: "1" } });
    try {
      const i18n = await import("/assets/app-i18n.js");
      const { modelRowCopy } = await import("../src/ui/panel-chat.js" as string);

      i18n.setLang("en", { store: false });
      expect(modelRowCopy({ id: "default", label: "default — account default" })).toMatchObject({ title: "Default", desc: "Account default" });
      expect(modelRowCopy({ id: "opusplan", label: "opusplan — opus plans, sonnet executes" })).toMatchObject({ title: "Opus Plan", desc: "Opus plans, Sonnet executes" });
      expect(modelRowCopy({ id: "opus", label: "opus" })).toMatchObject({ title: "Opus", desc: "Most capable, for complex and long work" });
      expect(modelRowCopy({ id: "Fable", label: "Fable — Claude Fable 5" })).toMatchObject({ title: "Fable", desc: "Claude Fable 5" });
      expect(modelRowCopy({ id: "claude-opus-4-6[1m]", label: "claude-opus-4-6[1m] — 1M context — plan-dependent" })).toMatchObject({ title: "Opus 4.6", desc: "1M context (plan-dependent)" });
      expect(modelRowCopy({ id: "claude-opus-4-6", label: "claude-opus-4-6" })).toMatchObject({ title: "Opus 4.6", desc: "claude-opus-4-6" });

      i18n.setLang("zh-TW", { store: false });
      expect(modelRowCopy({ id: "default", label: "default — account default" })).toMatchObject({ title: "預設", desc: "帳號預設" });
      expect(modelRowCopy({ id: "opusplan", label: "opusplan — opus plans, sonnet executes" })).toMatchObject({ title: "Opus Plan", desc: "Opus 規劃，Sonnet 執行" });
      expect(modelRowCopy({ id: "opus", label: "opus" })).toMatchObject({ title: "Opus", desc: "最強，適合複雜、長時間的工作" });
      expect(modelRowCopy({ id: "claude-opus-4-6[1m]", label: "claude-opus-4-6[1m] — 1M context — plan-dependent" })).toMatchObject({ title: "Opus 4.6", desc: "1M 上下文（視方案而定）" });
      i18n.setLang("en", { store: false });
    } finally {
      dom.restore();
    }
  });

  it("9.3–9.5 wide table scroll shadows (--tbl-bg for bubbles), wrapped phone file chips, and narrow-only wrapped lightbox bar", () => {
    const app = readUi("shared/app.css");
    const bar = readUi("shared/chat-work-bar.css");
    expect(app).toContain(".msg.user .body { --tbl-bg: var(--user-bubble);");
    expect(app).toContain(".p-chat.th-agent-bubble .msg.agent .body { --tbl-bg: var(--agent-bubble);");
    expect(app).toContain(".msg .md .tbl, .text-card .tc-table-wrap {");
    expect(app).toContain("linear-gradient(to right, var(--tbl-bg, var(--bg)), var(--tbl-bg, var(--bg)))");
    expect(app).toContain("background-attachment: local, local, scroll, scroll;");
    expect(bar).toContain(".p-chat .composer-box .pending-files { flex-wrap: wrap; overflow-x: hidden; overflow-y: auto; }");
    expect(app).toContain(".file-chip { max-width: 100%; }");
    const narrowAnchor = app.indexOf("/* M-5889: wrap .lb-bar");
    expect(narrowAnchor).toBeGreaterThan(-1);
    const narrowStart = app.indexOf("@media (max-width: 600px) {", narrowAnchor);
    expect(narrowStart).toBeGreaterThan(-1);
    const narrowBlock = app.slice(narrowStart, app.indexOf("\n}", narrowStart));
    expect(narrowBlock).toContain(".lb-bar { flex-wrap: wrap; }");
    expect(narrowBlock).toContain(".lb-name { order: -3; flex: 1 1 calc(100% - 8rem); min-width: 0; }");
    expect(narrowBlock).toContain(".lb-close { order: -1; flex: none; }");
    expect(narrowBlock).toContain(".lb-stage { padding-top: calc(var(--tap) * 2 + var(--s-4)); }");
  });
});
