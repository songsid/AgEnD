/**
 * M-4224 (user 12-07): Messages from your agents is a compact log. Each row is one head line — time · agent · kind · the room or the
 * person — then at most one clipped preview line, then the delete menu. A conversation the owner can't read is the head line alone:
 * no preview line, no "Conversation N" (the delete confirmation still names it). Paging (Show more) works as before. The head line
 * and the preview clip with an ellipsis at any width, so a phone gets no overflow.
 */
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { h, page } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const at = new Date(2026, 11, 7, 9, 5).getTime();
type Row = { id: string; kind: string; agent: string; at: number; recipient?: string; roomTitle?: string; conversationKey?: string; preview: { kind: string; text?: string } };
const rows: Row[] = [
  { id: "a", kind: "answer", agent: "Planning notes", recipient: "Pat Wang", at, preview: { kind: "text", text: "The meeting moved to Friday at 2 pm.\nBring the draft." } },
  { id: "b", kind: "room-post", agent: "Release bot", roomTitle: "Weekly lead meeting", at, preview: { kind: "attachment" } },
  { id: "c", kind: "answer", agent: "Planning notes", recipient: "Lee Chen", at, conversationKey: "k1", preview: { kind: "unavailable" } },
  { id: "d", kind: "room-answer", agent: "Release bot", at, conversationKey: "k2", preview: { kind: "unavailable" } },
];
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

async function mount(lang: "en" | "zh-TW", list: Row[] = rows, next: string | null = null, more: Row[] = []) {
  const app = page({ storage: { agend_lang: lang } });
  const { OwnerAgentMessages } = await import("/ui/js/panel-hub.js");
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang(lang, { store: false });
  const client = {
    ownedMessages: vi.fn(async (cursor: string | null) => (cursor ? { ok: true, messages: more, next: null } : { ok: true, messages: list, next })),
    ownedMessage: vi.fn(), deleteOwnedMessage: vi.fn(),
  };
  await app.mount(h(OwnerAgentMessages, { client, scope: "fixture", showPreview: true }));
  await vi.waitFor(() => expect(app.root.querySelectorAll(".hub-owned-message").length).toBe(list.length));
  const row = (i: number) => app.root.querySelectorAll(".hub-owned-message")[i]!;
  const done = async () => { i18n.setLang("en", { store: false }); await app.unmount(); app.restore(); };
  return { app, client, row, done };
}

it("each row: a head line, at most one preview line, then the delete menu", async () => {
  const { app, row, done } = await mount("en");
  try {
    for (let i = 0; i < rows.length; i++) {
      const r = row(i), body = r.querySelector(".hub-row-text")!;
      expect([...body.children].map((c) => c.className)).toEqual(i < 2 ? ["hub-owned-message-head", expect.stringContaining("hub-owned-message-preview")] : ["hub-owned-message-head"]);
      const kids = [...r.children];
      expect(kids).toHaveLength(2);
      expect(kids[0]!.className).toBe("hub-row-text");
      expect(kids[1]!.querySelector('button[aria-haspopup="menu"]')).toBeTruthy();     // the delete menu, on the right
    }
    const head = (i: number) => text(row(i).querySelector(".hub-owned-message-head"));
    expect(head(0)).toMatch(/^\S.* · Planning notes · One-to-one answer · Pat Wang$/);
    expect(row(0).querySelector(".hub-owned-message-head strong")!.textContent).toBe("Planning notes");
    expect(row(0).querySelector(".hub-owned-message-head")!.getAttribute("title")).toBe(head(0));
    expect(head(1)).toMatch(/ · Release bot · Message in a room · Weekly lead meeting$/);
    expect(text(row(0).querySelector(".hub-owned-message-preview"))).toBe("The meeting moved to Friday at 2 pm. Bring the draft.");
    expect(text(row(1).querySelector(".hub-owned-message-preview"))).toBe("No text (attachment only)");
    // Unreadable: the head line alone. A direct one still names the person; a room one without a title names nothing more.
    expect(head(2)).toMatch(/ · Planning notes · One-to-one answer · Lee Chen$/);
    expect(head(3)).toMatch(/ · Release bot · Answer in a room$/);
    expect(text(app.root)).not.toMatch(/Conversation \d|You can’t read this conversation|Answers a question asked/);
  } finally { await done(); }
});

it("繁體中文: the same row, with the shipped labels", async () => {
  const { app, row, done } = await mount("zh-TW");
  try {
    expect(text(row(0).querySelector(".hub-owned-message-head"))).toMatch(/ · Planning notes · 一對一回答 · Pat Wang$/);
    expect(text(row(1).querySelector(".hub-owned-message-head"))).toMatch(/ · Release bot · 房間裡的訊息 · Weekly lead meeting$/);
    expect(text(row(1).querySelector(".hub-owned-message-preview"))).toBe("只有附件，沒有文字");
    expect(row(2).querySelector(".hub-owned-message-preview")).toBeNull();
    expect(text(app.root)).not.toMatch(/對話 \d/);
  } finally { await done(); }
});

it("Show more still pages, in the same row shape", async () => {
  const older: Row[] = [{ id: "e", kind: "post", agent: "Planning notes", recipient: "Pat Wang", at: at - 86_400_000, preview: { kind: "empty" } }];
  const { app, client, row, done } = await mount("en", rows.slice(0, 1), "cursor-1", older);
  try {
    const more = [...app.root.querySelectorAll("button")].find((b) => b.textContent === "Show more")!;
    fire(more, "click");
    await vi.waitFor(() => expect(app.root.querySelectorAll(".hub-owned-message")).toHaveLength(2));
    expect(client.ownedMessages).toHaveBeenLastCalledWith("cursor-1");
    expect(text(row(1).querySelector(".hub-owned-message-head"))).toMatch(/ · Planning notes · One-to-one message · Pat Wang$/);
    expect(text(row(1).querySelector(".hub-owned-message-preview"))).toBe("No text to preview");
  } finally { await done(); }
});

it("a phone gets no overflow: the head line and the preview clip with an ellipsis at every width", () => {
  const css = readFileSync("src/ui/shared/hub-owner.css", "utf8");
  const rule = css.match(/\.hub-owned-message-head, \.hub-owned-message-preview \{([^}]*)\}/)?.[1] ?? "";
  for (const decl of ["display: block", "min-width: 0", "overflow: hidden", "text-overflow: ellipsis", "white-space: nowrap"]) expect(rule).toContain(decl);
  // No narrow-width rule turns the wrapping back on (the old cards wrapped the heading under 600px).
  expect(css).not.toMatch(/hub-owned-message[^{]*\{[^}]*white-space: normal/);
});
