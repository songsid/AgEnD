import { expect, it, vi } from "vitest";
import { h, page } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

it("replaces the old preview before confirmation and keeps the fallback after Cancel", async () => {
  const app = page({ storage: { agend_lang: "en" } });
  vi.stubGlobal("confirm", undefined);
  const { OwnerAgentMessages } = await import("/ui/js/panel-hub.js");
  const { answerConfirm, confirmStore } = await import("/assets/ui-confirm.js");
  const metadata = { id: "answer", kind: "answer", agent: "Planning notes", recipient: "Pat Wang", at: Date.now(), conversationKey: "fixture-conversation" };
  const snippet = "The meeting moved to Friday at 2 pm.";
  const fallback = "You can’t read this conversation, so no preview is shown.";
  const client = {
    ownedMessages: vi.fn(async () => ({ ok: true, messages: [{ ...metadata, preview: { kind: "text", text: snippet } }] })),
    ownedMessage: vi.fn(async () => ({ ok: true, message: { ...metadata, preview: { kind: "unavailable" } } })),
    deleteOwnedMessage: vi.fn(),
  };
  try {
    await app.mount(h(OwnerAgentMessages, { client, scope: "fixture", showPreview: true }));
    await vi.waitFor(() => expect(app.root.textContent).toContain(snippet));
    fire(app.root.querySelector('button[aria-haspopup="menu"]'), "click");
    await vi.waitFor(() => expect(app.root.querySelector('[role="menuitem"]')).toBeTruthy());
    fire(app.root.querySelector('[role="menuitem"]'), "click");
    const question = await vi.waitFor(() => {
      const pending = confirmStore.get().queue[0];
      expect(pending).toBeDefined();
      return pending;
    });
    expect(client.ownedMessage).toHaveBeenCalledWith(metadata.id);
    expect(question.message).toContain(fallback);
    expect(question.message).toContain("Conversation 1");
    expect(question.message).not.toContain(snippet);
    // M-4224: the row is redacted too — an unreadable conversation is the head line alone (no preview, no "Conversation N").
    await vi.waitFor(() => expect(app.root.textContent).not.toContain(snippet));
    expect(app.root.querySelector(".hub-owned-message-preview")).toBeNull();
    expect(app.root.textContent).not.toContain(fallback);

    answerConfirm(question.id, false);
    expect(app.root.querySelector(".hub-owned-message-preview")).toBeNull();
    expect(app.root.textContent).not.toContain(fallback);
    expect(app.root.textContent).not.toContain("Conversation 1");
    expect(app.root.textContent).not.toContain(snippet);
    expect(client.deleteOwnedMessage).not.toHaveBeenCalled();
  } finally {
    for (const pending of confirmStore.get().queue) answerConfirm(pending.id, false);
    await app.unmount();
    app.restore();
    vi.unstubAllGlobals();
  }
});
