/**
 * M-4302 P2 (docs/design/agent-secrets.md §4.2): an agent's ask for a secret in the web chat's thread. Asked here: a
 * masked field (a password field: never spell-checked; never autofilled) and Save, which hands the value to the chat once and empties the
 * field; the server's refusal said in words. Asked in Discord, or a page that can't answer: who it waits for. Ended:
 * how. The strings are panel-chat.js's (its consumer), in English and zh-TW; a Hub thread draws none.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });

const ID = "a".repeat(32);
const ask = (over: Record<string, unknown> = {}) => ({ id: ID, name: "gh", for: "Ann", replaces: false, state: "open", where: "web", ...over });
const reply = (secretRequest: unknown) => ({ boot: "b", id: 1, instance: "w", role: "agent", sender: "w", ts: "2026-12-10T00:00:00Z", text: "I need a token.", secretRequest });

async function thread(opts: { language?: string; answer?: (id: string, value: string) => unknown } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const i18n = await import("/assets/app-i18n.js");
  await import("/ui/js/panel-chat.js");
  i18n.setLang(opts.language ?? "en", { store: false });
  const { createThread } = await import("/assets/chat-thread.js");
  const doc = pg.document;
  const list = doc.createElement("div"), sc = doc.createElement("div"); sc.append(list); doc.body.append(sc);
  const answers: Array<[string, string]> = [];
  const th = createThread(list, doc.createElement("div"), {
    t: i18n.t, tf: i18n.t, isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {},
    ...(opts.answer === undefined ? {} : { answerSecretRequest: (id: string, value: string) => { answers.push([id, value]); return opts.answer!(id, value); } }),
  });
  th.attach(sc);
  return { th, list, answers, q: (s: string) => list.querySelector(s) as any };
}

describe("an ask for a secret in the web chat", () => {
  it("asked here: a masked field and Save; Save sends the value once and empties the field", async () => {
    const f = await thread({ answer: async () => ({ ok: true }) });
    f.th.render([reply(ask())]);
    const field = f.q(".secret-ask .sr-value");
    expect(field.getAttribute("type")).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.getAttribute("aria-label")).toBe("Secret value for gh");
    expect(f.q(".secret-ask .sr-status").textContent).toBe("Only Ann can answer.");
    f.th.onClick({ target: f.q(".secret-ask [data-act=secretAnswer]") });
    expect(f.answers, "an empty field sends nothing").toEqual([]);
    field.value = "tok-123";
    f.th.onClick({ target: f.q(".secret-ask [data-act=secretAnswer]") });
    await settle(4);
    expect(f.answers).toEqual([[ID, "tok-123"]]);
    expect(field.value).toBe("");
    expect(f.q(".secret-ask .sr-status").textContent).toBe("Saved. The agent was told how to use it.");
    expect(f.list.innerHTML).not.toContain("tok-123");
    f.th.dispose(true);
  });
  it("a refusal is said in words; the field keeps the value to try again", async () => {
    const f = await thread({ answer: async () => ({ error: "secret_request_not_for_you" }) });
    f.th.render([reply(ask())]);
    f.q(".secret-ask .sr-value").value = "tok";
    f.th.onClick({ target: f.q(".secret-ask [data-act=secretAnswer]") });
    await settle(4);
    expect(f.q(".secret-ask .sr-status").textContent).toBe("This ask is for someone else.");
    expect(f.q(".secret-ask [data-act=secretAnswer]").disabled).toBe(false);
    f.th.dispose(true);
  });
  it("asked in Discord: who it waits for, no field", async () => {
    const f = await thread({ answer: async () => ({ ok: true }) });
    f.th.render([reply(ask({ where: "discord" }))]);
    expect(f.q(".sr-value")).toBeNull();
    expect(f.q(".secret-ask").textContent).toBe("Waiting for Ann to answer in Discord.");
    f.th.dispose(true);
  });
  it("asked in Telegram (P3): who it waits for, no field", async () => {
    const f = await thread({ answer: async () => ({ ok: true }) });
    f.th.render([reply(ask({ where: "telegram" }))]);
    expect(f.q(".sr-value")).toBeNull();
    expect(f.q(".secret-ask").textContent).toBe("Waiting for Ann to answer in Telegram.");
    f.th.dispose(true);
  });
  it("a page that can't answer (a guest's): who it waits for, no field", async () => {
    const g = await thread();
    g.th.render([reply(ask())]);
    expect(g.q(".sr-value")).toBeNull();
    expect(g.q(".secret-ask").textContent).toBe("Only Ann can answer.");
    g.th.dispose(true);
  });
  it("ended: saved, or ended unanswered", async () => {
    const f = await thread({ answer: async () => ({ ok: true }) });
    f.th.render([reply(ask({ state: "saved" }))]);
    expect(f.q(".secret-ask").textContent).toBe("Ann saved \"gh\".");
    expect(f.q(".sr-value")).toBeNull();
    f.th.render([reply(ask({ state: "expired" }))]);
    expect(f.q(".secret-ask").textContent).toBe("This ask ended.");
    f.th.dispose(true);
  });
  it("zh-TW", async () => {
    const f = await thread({ language: "zh-TW", answer: async () => ({ ok: true }) });
    f.th.render([reply(ask())]);
    expect(f.q(".secret-ask .sr-status").textContent).toBe("只有 Ann 可以回覆。");
    expect(f.q(".secret-ask [data-act=secretAnswer]").textContent).toBe("儲存");
    f.th.dispose(true);
  });
});
