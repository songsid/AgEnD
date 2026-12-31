/**
 * M-5678 (M-5626 UI/UX batch B, 7 items):
 * 1. p1 Sign-in hint mentions both 6-digit authenticator code and 8-character device sign-in code.
 * 2. p2 Chat activity summary wraps metadata onto line 2 on narrow/phone widths so the action name keeps line 1.
 * 3. p3 Needs you renders PersonalRead ("Mark as read" / "Got it") inside each card instead of floating outside.
 * 4. p9 Windows agent page labels read-only file access, clarifies composer tasks, and places the 5-minute limit beside Send.
 * 5. p10 Setup wizard step 1 & step 4 name the selected agent and separate kept settings from the changed chat connection.
 * 6. p18 Settings / Notifications quota notices split thresholds & periods into Same as default / Off / Custom with localized period checkboxes while preserving stored config values.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const ROOT = process.cwd();
const CSS = readFileSync(join(ROOT, "src/ui/shared/app.css"), "utf8");

let pg: AppPage | null = null;
const realFetch = globalThis.fetch;
afterEach(async () => {
  if (pg) {
    (await import("/assets/app-i18n.js")).setLang("en", { persist: false });
    await pg.unmount();
    pg.restore();
    pg = null;
  }
  globalThis.fetch = realFetch;
});

describe("M-5678 p1: sign-in hint mentions both 6-digit and 8-character codes", () => {
  it("static HTML and signin.js copy mention both code formats in EN and zh-TW", () => {
    const html = readFileSync(join(ROOT, "src/ui/signin.html"), "utf8");
    const js = readFileSync(join(ROOT, "src/ui/shared/signin.js"), "utf8");
    expect(html).toContain('data-i18n="hint">Enter a 6-digit authenticator code or paste an 8-character device sign-in code</div>');
    expect(js).toContain('hint: "Enter a 6-digit authenticator code or paste an 8-character device sign-in code"');
    expect(js).toContain('hint: "可輸入 6 位數驗證碼，或貼上 8 字元裝置登入碼"');
  });
});

describe("M-5678 p2: chat activity summary keeps action name on row 1 on phone widths", () => {
  it("wraps .act-meta onto a full-width second line under @media (max-width: 720px)", () => {
    const media = CSS.slice(CSS.indexOf("@media (max-width: 720px)"), CSS.indexOf("@media (max-width: 720px)") + 420);
    expect(media).toContain(".act-block .act-sum { flex-wrap: wrap;");
    expect(media).toContain(".act-block .act-title { flex: 1 1 0; }");
    expect(media).toContain(".act-block .act-meta { order: 3; flex: 0 0 100%;");
  });
});

describe("M-5678 p3: Needs you places PersonalRead inside each card", () => {
  it("renders Mark as read / Got it inside .n-item for standard, contact-verify, and suggestion cards", async () => {
    pg = page({ url: "http://127.0.0.1:19280/ui/needs" });
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ epoch: "e1", reads: {} }) })) as any;
    const { appStore } = await import("/assets/app-store.js");
    const { installNeedsReads } = await import("/assets/needs-read.js");
    (await import("/assets/app-nav.js")).startRouter(pg.window);
    const { NeedsPanel } = await import("/ui/js/panel-needs.js");
    const danger = { id: "awaiting:a:1", type: "awaiting_input", reason: "dangerous_command", instance: "alpha", since: Date.now() - 60_000, detail: "Check command" };
    const verify = { id: "contact-verify:1", type: "contact", reason: "contact_verify_needed", since: Date.now() - 30_000, contactVerify: { count: 2, revision: "r1" } };
    const suggestion = { id: "contact-sug:room1", type: "contact", reason: "contact_restricted_suggestion", instance: "room1", since: Date.now() - 20_000, contactSuggestion: { instance: "room1" } };
    appStore.set({ ready: true, needsLoaded: true, proposals: [], needs: [danger, verify, suggestion] });
    installNeedsReads(appStore, { document: { documentElement: { dataset: { prefs: '{"ownerEpoch":"e1"}' } } }, fetch: globalThis.fetch, addEventListener() {} } as any);
    await pg.mount(h(NeedsPanel, { navKey: "needs:m5678|en" }));
    await settle(6);

    const personalRows = [...pg.root.querySelectorAll(".n-personal")];
    expect(personalRows.length).toBe(3);
    for (const row of personalRows) {
      let cur = row.parentElement;
      let insideCard = false;
      while (cur) {
        if (cur.classList?.contains("n-item") || cur.classList?.contains("request-context-need") || cur.classList?.contains("n-update-wrap")) {
          insideCard = true;
          break;
        }
        cur = cur.parentElement;
      }
      expect(insideCard, "every .n-personal must be inside its card container").toBe(true);
    }
  });
});

describe("M-5678 p9: legacy Windows agent page clarifies read-only file access and 5-minute limit near Send", () => {
  it.each([
    ["en", "Files: read-only", "Send a task to inspect files (files won't be edited)", "Up to 5 min per turn · 1 task at a time"],
    ["zh-TW", "檔案唯讀", "傳送任務給 Windows Agent（可讀取與檢查檔案，不會修改檔案）", "每次最多 5 分鐘 · 同時執行 1 個任務"],
  ] as const)("%s: read-only pill, read-only composer placeholder, and 5-min limit inside composer action bar", async (language, pill, placeholder, limit) => {
    pg = page({ url: "http://127.0.0.1:19280/ui/windows-agent/win-1" });
    globalThis.fetch = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ agent: { id: "win-1", name: "Win Helper", cli: "codex", cwd: "C:\\work", sandbox: "read-only", turns: [] } }),
    })) as any;
    (await import("/assets/app-i18n.js")).setLang(language, { persist: false });
    (await import("/assets/app-nav.js")).startRouter(pg.window);
    const { WindowsAgentPanel } = await import("/ui/js/panel-windows-agent.js");
    await pg.mount(h(WindowsAgentPanel, { route: { panel: "windows-agent", instance: "win-1" }, navKey: `wa:${language}` }));
    await settle(6);

    expect(pg.root.querySelector(".windows-agent-identity .pill")?.textContent).toBe(pill);
    const ta = pg.root.querySelector(".windows-agent-input textarea");
    expect(ta?.getAttribute("placeholder")).toBe(placeholder);
    const bar = pg.root.querySelector(".windows-agent-input .windows-agent-bar");
    expect(bar?.querySelector(".windows-agent-limit")?.textContent).toBe(limit);
    expect(bar?.querySelector('button[type="submit"]')).not.toBeNull();
    expect(pg.root.querySelector(".windows-agent-composer > .note")).toBeNull();
  });
});

describe("M-5678 p10: setup wizard step 1 names the selected agent and splits kept vs changed", () => {
  it.each([
    ["en", "Kept settings: ", "design-bot keeps its working directory, CLI, and settings.", "Changed chat connection: ", "Only design-bot's chat connection moves to the new bot"],
    ["zh-TW", "保留的設定：", "design-bot 的工作目錄、CLI 和設定都會保留。", "變更的聊天連線：", "只有 design-bot 的聊天連線會改接到這次新增的機器人"],
  ] as const)("%s: names the selected existing agent and updates when another agent is selected", async (language, keptLabel, keptBody, changedLabel, changedSnippet) => {
    pg = page({ url: "http://127.0.0.1:19280/settings/general" });
    globalThis.fetch = vi.fn(async (url: string) => ({
      ok: true, status: 200,
      json: async () => (url === "/api/settings/quickstart/environment"
        ? { backends: ["codex"], channels: [], has_fleet: true, agents: [{ name: "design-bot", working_directory: "/w/d", backend: "codex" }, { name: "ops-bot", working_directory: "/w/o", backend: "codex" }] }
        : {}),
    })) as any;
    (await import("/assets/app-i18n.js")).setLang(language, { persist: false });
    await import("/ui/js/settings-strings.js");
    const { SetupWizard } = await import("/ui/js/settings-wizard.js");
    await pg.mount(h(SetupWizard, { onClose() {} }));
    await vi.waitFor(() => expect(pg!.root.querySelector("#wz-agent")).not.toBeNull());

    const note = pg.root.querySelector(".wz-existing-note");
    expect(note?.textContent).toContain(keptLabel);
    expect(note?.textContent).toContain(keptBody);
    expect(note?.textContent).toContain(changedLabel);
    expect(note?.textContent).toContain(changedSnippet);

    const sel = pg.root.querySelector("#wz-agent") as any;
    sel.value = "ops-bot";
    fire(sel, "change");
    await settle(4);
    expect(pg.root.querySelector(".wz-existing-note")?.textContent).toContain("ops-bot");
    expect(pg.root.querySelector(".wz-existing-note")?.textContent).not.toContain("design-bot");
  });
});

describe("M-5678 p18: quota notice Same as default / Off / Custom mode controls & localized period checkboxes", () => {
  it("hides custom controls for Same as default/Off, shows localized checkboxes for Custom, keeps stored format, and flags empty custom", async () => {
    pg = page({ url: "http://127.0.0.1:19280/settings/notifications" });
    (await import("/assets/app-i18n.js")).setLang("zh-TW", { persist: false });
    const { QuotaNoticeSettings } = await import("/ui/js/settings-quota-notice.js");
    const staged = new Map<string, any>();
    const ctx: any = {
      schema: { impacts: { "instance.quota_notice": "now" } },
      drafts: new Map(),
      fleet: { defaults: { quota_notice: { thresholds: [10], periods: ["weekly"] } }, instances: { worker: { backend: "codex" } } },
      classic: { channels: {} },
      stage: (k: string, v: any) => staged.set(k, v),
      unstage: (k: string) => staged.delete(k),
    };
    await pg.mount(h(QuotaNoticeSettings, { ctx }));
    await settle(4);

    // S-1553: "Same as default", not "Inherit"
    expect(pg.root.querySelector("#qn-thresholds-mode option")!.textContent).toBe("與預設相同"); expect(pg.root.textContent).not.toContain("繼承");
    // Defaults start in Custom mode with [10] and ["weekly"]
    expect((pg.root.querySelector("#qn-thresholds-mode") as any).value).toBe("custom");
    expect((pg.root.querySelector("#qn-thresholds") as any).value).toBe("10");
    expect((pg.root.querySelector("#qn-periods-mode") as any).value).toBe("custom");
    const periodLabels = [...pg.root.querySelectorAll(".s-quota-period span")].map((s: any) => s.textContent);
    expect(periodLabels).toEqual(["工作階段", "每小時", "每日", "每週", "每月"]);
    expect((pg.root.querySelector("#qn-period-weekly") as any).checked).toBe(true);
    expect((pg.root.querySelector("#qn-period-daily") as any).checked).toBe(false);

    // Checking daily stores canonical English keys ["daily", "weekly"]
    const daily = pg.root.querySelector("#qn-period-daily") as any;
    daily.checked = true; fire(daily, "change"); await settle(4);
    expect(staged.get("quota:defaults").request.body.quota_notice.periods).toEqual(["daily", "weekly"]);

    // Switching periods to Off hides checkboxes and stores []
    const pMode = pg.root.querySelector("#qn-periods-mode") as any;
    pMode.value = "off"; fire(pMode, "change"); await settle(4);
    expect(pg.root.querySelector(".s-quota-periods")).toBeNull();
    expect(staged.get("quota:defaults").request.body.quota_notice.periods).toEqual([]);

    // Switching thresholds to Inherit hides input and omits thresholds
    const tMode = pg.root.querySelector("#qn-thresholds-mode") as any;
    tMode.value = "inherit"; fire(tMode, "change"); await settle(4);
    expect(pg.root.querySelector("#qn-thresholds")).toBeNull();
    expect(staged.get("quota:defaults").request.body.quota_notice.thresholds).toBeUndefined();

    // Switching thresholds to Custom prefills and clearing it stays in Custom mode with validation error
    tMode.value = "custom"; fire(tMode, "change"); await settle(4);
    const tInput = pg.root.querySelector("#qn-thresholds") as any;
    expect(tInput).not.toBeNull();
    tInput.value = ""; fire(tInput, "input"); await settle(4);
    expect((pg.root.querySelector("#qn-thresholds-mode") as any).value).toBe("custom");
    expect(pg.root.querySelector("#qn-thresholds")).not.toBeNull();
    expect(staged.get("quota:defaults").invalid).toBeTruthy();
  });
});
