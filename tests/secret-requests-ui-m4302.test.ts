// The chat row passes only the open request to the masked web dialog.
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
  const answers: unknown[] = [];
  const th = createThread(list, doc.createElement("div"), {
    t: i18n.t, tf: i18n.t, isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {},
    ...(opts.answer === undefined ? {} : { openSecretRequest: (request: unknown) => answers.push(request) }),
  });
  th.attach(sc);
  return { th, list, answers, q: (s: string) => list.querySelector(s) as any };
}

describe("an ask for a secret in the web chat", () => {
  it.each(["web", "discord", "telegram"])("opens the web dialog for a %s ask without an inline input", async where => {
    const f = await thread({ answer: async () => ({ ok: true }) });
    const request = ask({ where });
    f.th.render([reply(request)]);
    expect(f.q(".secret-ask input")).toBeNull();
    expect(f.q(".secret-ask .sr-status").textContent).toBe("Only Ann can answer.");
    f.th.onClick({ target: f.q(".secret-ask [data-act=secretAnswer]") });
    expect(f.answers).toEqual([request]);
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
    expect(f.q(".secret-ask [data-act=secretAnswer]").textContent).toBe("傳送機密");
    f.th.dispose(true);
  });
});
