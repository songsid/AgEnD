/**
 * M-4350 (sub-topic chats §3): the chat's Delete dialog asks the agent's worktree first, says what the delete would
 * discard, and sends discard_changes only when it said so. A refusal for changes made meanwhile shows them.
 * Mounted production Preact with a stubbed fetch: no server.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let chat: any, wd: any, i18n: any, toasts: any;
const pages: AppPage[] = [];
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19280/ui/chat/dev", storage: { agend_lang: "en" } });
  chat = await import("/ui/js/panel-chat.js"); wd = await import("/ui/js/worktree-delete.js"); i18n = await import("/assets/app-i18n.js"); toasts = await import("/assets/ui-toast.js");
  p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); i18n.setLang("en"); });

/** fetch: the worktree answers `changes` (or a sequence), the delete answers `deleteStatus` with `deleteBody`. */
function server(changes: Array<number | null | "none">, deleteStatus = 200, deleteBody: unknown = { deleted: "dev" }) {
  const posts: any[] = []; let asked = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
    const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => null } });
    if (url.endsWith("/worktree-changes")) {
      const c = changes[Math.min(asked++, changes.length - 1)];
      return json(200, c === "none" ? { worktree: false, changes: 0 } : { worktree: true, changes: c, preview: c ? "a".repeat(64) : undefined });
    }
    if (url.endsWith("/delete") && init.method === "POST") { posts.push(JSON.parse(init.body || "{}")); return json(deleteStatus, deleteBody); }
    return json(404, {});
  }));
  return { posts, asked: () => asked };
}
async function dialog() {
  const p = page({ url: "http://127.0.0.1:19280/ui/chat/dev", storage: { agend_lang: "en" } }); pages.push(p);
  const closed = vi.fn(), deleted = vi.fn();
  await p.mount(h("div", {}, h(chat.DeleteDialog, { name: "dev", inst: {}, onClose: closed, onDeleted: deleted }), h(toasts.Toasts, {}))); await settle(20);
  const go = async () => {
    const input = p.root.querySelector("input"); input.value = "delete dev"; fire(input, "input"); await settle(5);
    fire([...p.root.querySelectorAll("button")].find((b: any) => b.className.includes("btn-danger")), "click"); await settle(30);
  };
  return { p, go, closed, deleted, warning: () => p.root.querySelector("[data-worktree-changes]")?.textContent ?? null,
    toasts: () => [...p.root.querySelectorAll(".toast")].map((t: any) => t.textContent) };
}

describe("the chat's Delete dialog and the agent's worktree", () => {
  it("M-4459 uncommitted changes: says how many and that the branch stays; Delete sends discard_changes", async () => {
    const s = server([2]); const d = await dialog();
    expect(d.warning()).toBe("Its worktree has 2 uncommitted changes. Deleting the agent discards them. Its branch and commits stay.");
    await d.go();
    expect(s.posts).toEqual([{ confirm: "delete dev", discard_changes: true, worktree_preview: "a".repeat(64) }]);
    expect(d.deleted).toHaveBeenCalledOnce();
  });
  it("does not close or notify an unmounted standalone dialog when its immediate delete finishes", async () => {
    let finish!: () => void;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/delete")) {
        await new Promise<void>(resolve => { finish = resolve; });
        return { ok: true, status: 200, json: async () => ({ deleted: "dev" }) };
      }
      return { ok: true, status: 200, json: async () => ({ worktree: false, changes: 0 }) };
    }));
    const d = await dialog();
    await d.go();
    await d.p.unmount();
    finish(); await settle();
    expect(d.closed).not.toHaveBeenCalled();
    expect(d.deleted).not.toHaveBeenCalled();
  });
  it.each([0, "none"] as const)("a clean worktree (%s), or none: no line, and the delete never asks to discard", async (c) => {
    const s = server([c]); const d = await dialog();
    expect(d.warning()).toBeNull();
    await d.go();
    expect(s.posts).toEqual([{ confirm: "delete dev" }]);
  });
  it("M-4459 cannot grant discard when a worktree could not be read", async () => {
    const s = server([null]); const d = await dialog();
    expect(d.warning()).toContain("couldn't check all the changes");
    await d.go();
    expect(s.posts[0].discard_changes).toBeUndefined();
  });
  it("#5082 review: the refusal's own count shows at once and stays when the re-read fails; Delete is held until it answers", async () => {
    let release!: () => void; let asked = 0; const posts: any[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
      const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => null } });
      if (url.endsWith("/worktree-changes")) {
        if (asked++ === 0) return json(200, { worktree: true, changes: 0 });
        await new Promise<void>((r) => { release = r; });
        return json(500, { error: "boom" });
      }
      if (url.endsWith("/delete")) { posts.push(JSON.parse(init.body || "{}")); return json(409, { error: "uncommitted_changes", code: "uncommitted_changes", changes: 4 }); }
      return json(404, {});
    }));
    const d = await dialog();
    await d.go();
    expect(posts).toEqual([{ confirm: "delete dev" }]);
    expect(d.warning(), "the refusal's count, before the re-read answers").toBe("Its worktree has 4 uncommitted changes. Deleting the agent discards them. Its branch and commits stay.");
    const del = () => [...d.p.root.querySelectorAll("button")].find((b: any) => b.className.includes("btn-danger")) as any;
    expect(del().disabled, "held until the re-read answers").toBe(true);
    release(); await settle(30);
    expect(d.warning(), "a failed re-read keeps it").toBe("Its worktree has 4 uncommitted changes. Deleting the agent discards them. Its branch and commits stay.");
    expect(del().disabled).toBe(false);
  });
  it("#5082 review r2: a slow first read answering after the refusal's re-read never replaces the newer count", async () => {
    let first!: () => void; let asked = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method?: string } = {}) => {
      const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => null } });
      if (url.endsWith("/worktree-changes")) {
        if (asked++ === 0) { await new Promise<void>((r) => { first = r; }); return json(200, { worktree: true, changes: 0 }); }
        return json(200, { worktree: true, changes: 5 });
      }
      if (url.endsWith("/delete") && init.method === "POST") return json(409, { error: "uncommitted_changes", code: "uncommitted_changes", changes: 5 });
      return json(404, {});
    }));
    const d = await dialog();
    await d.go();
    expect(d.warning()).toBe("Its worktree has 5 uncommitted changes. Deleting the agent discards them. Its branch and commits stay.");
    first(); await settle(30);
    expect(d.warning(), "the old answer (clean) is retired").toBe("Its worktree has 5 uncommitted changes. Deleting the agent discards them. Its branch and commits stay.");
  });
  it("changed while open: the refusal keeps the dialog, asks again and shows what is there now", async () => {
    const s = server([0, 3], 409, { error: "uncommitted_changes", code: "uncommitted_changes", changes: 3 }); const d = await dialog();
    expect(d.warning()).toBeNull();
    await d.go();
    expect(s.posts).toEqual([{ confirm: "delete dev" }]);
    expect(d.deleted).not.toHaveBeenCalled();
    expect(s.asked()).toBe(2);
    expect(d.warning()).toBe("Its worktree has 3 uncommitted changes. Deleting the agent discards them. Its branch and commits stay.");
  });
  it("#5082 r4: open in a shell or editor: the dialog stays, nothing is re-read (closing it is the step), and it says so", async () => {
    const s = server([0], 409, { error: "worktree_in_use", code: "worktree_in_use" }); const d = await dialog();
    await d.go();
    expect(d.deleted).not.toHaveBeenCalled();
    expect(d.closed).not.toHaveBeenCalled();
    expect(s.asked()).toBe(1);
    expect(d.toasts().some((x: string) => x.includes("The agent wasn't deleted: a shell or editor has its worktree open. Close it, then try again."))).toBe(true);
    expect(d.toasts().some((x: string) => x.includes("worktree_in_use"))).toBe(false);
    expect(wd.refusedInUse({ code: "worktree_in_use" })).toBe(true);
    expect(wd.refusedInUse({ code: "uncommitted_changes" })).toBe(false);
    expect(wd.inUseText()).toBe("The agent wasn't deleted: a shell or editor has its worktree open. Close it, then try again.");
    i18n.setLang("zh-TW");
    expect(wd.inUseText()).toBe("Agent 沒有刪除：有終端機或編輯器開著它的 worktree。關掉後再試一次。");
  });
  it("#5082 r6: one of its processes still running: the dialog says that (not the raw code), in en and zh-TW", async () => {
    const s = server([0], 409, { error: "agent_process_running", code: "agent_process_running" }); const d = await dialog();
    await d.go();
    expect(d.deleted).not.toHaveBeenCalled();
    expect(s.asked()).toBe(1);
    expect(d.toasts().some((x: string) => x.includes("The agent wasn't deleted: one of its processes is still running. Stop it, then try again."))).toBe(true);
    expect(d.toasts().some((x: string) => x.includes("agent_process_running"))).toBe(false);
    i18n.setLang("zh-TW");
    expect(wd.runningText()).toBe("Agent 沒有刪除：它還有一個程序在執行。停止那個程序後再試一次。");
  });
  it("#5082 r6: Settings' apply list words the same refusals (en and zh-TW)", async () => {
    const ps = await import("/ui/js/panel-settings.js");
    expect(ps.applyErrorText("agent_process_running")).toBe("the agent wasn't deleted: one of its processes is still running. Stop it, then try again");
    expect(ps.applyErrorText("worktree_in_use")).toBe("the agent wasn't deleted: a shell or editor has its worktree open. Close it, then try again");
    i18n.setLang("zh-TW");
    expect(ps.applyErrorText("agent_process_running")).toBe("Agent 沒有刪除：它還有一個程序在執行。停止那個程序後再試一次");
  });
  it("the words in zh-TW, one change and several", () => {
    i18n.setLang("zh-TW");
    expect(wd.discardWarning({ changes: 1 })).toBe("它的 worktree 有 1 項未提交的變更。刪除這個 Agent 會捨棄這項變更，分支和已提交的內容會保留。");
    expect(wd.discardWarning({ changes: 4 })).toBe("它的 worktree 有 4 項未提交的變更。刪除這個 Agent 會捨棄這些變更，分支和已提交的內容會保留。");
    expect(wd.discardWarning({ changes: 0 })).toBeNull();
    expect(wd.discardWarning(null)).toBeNull();
  });
});
