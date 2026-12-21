/**
 * M-4302 P1: the agent page's Secrets card and its send dialog, through the real components with fetch answered here:
 * the list (names and times only), Add (a masked value, never spell-checked, POSTed once to /ui/secrets), Replace from
 * the list (replace: true, the name fixed), a refusal said in words (never a raw code), and zh-TW.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

type Answer = { status?: number; body: unknown };
const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } delete (globalThis as any).fetch; });

async function fixture(opts: { language?: string; list?: Answer; save?: (body: any) => Answer } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/agents/alpha?cat=work", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const calls: Array<{ path: string; method: string; body: any }> = [];
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method ?? "GET", body });
    const a: Answer = options.method === "POST" ? (opts.save ?? ((b) => ({ body: { saved: true, name: b.name, level: "top_secret", told: true } })))(body)
      : (opts.list ?? { body: { secrets: [{ name: "gh-token", savedAt: "2026-12-10T01:00:00.000Z" }] } });
    return { ok: (a.status ?? 200) < 300, status: a.status ?? 200, json: async () => a.body };
  };
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(opts.language ?? "en", { store: false });
  const mod = await import("/ui/js/agent-secrets.js");
  await pg.mount(h(mod.AgentSecrets, { name: "alpha" })); await settle(6);
  const q = (s: string) => pg.root.querySelector(s) as any;
  const button = (text: string) => (Array.from(pg.root.querySelectorAll("button")) as any[]).find((b) => b.textContent.trim() === text);
  const type = async (el: any, v: string) => { el.value = v; fire(el, "input"); await settle(); };
  const text = () => pg.root.textContent ?? "";
  return { pg, calls, q, button, type, text };
}

describe("the agent page's Secrets card", () => {
  it("lists saved names and explains the private store", async () => {
    const f = await fixture();
    expect(f.calls[0]).toMatchObject({ path: "/ui/secrets?instance=alpha", method: "GET" });
    expect(f.q(".agent-secrets-list").textContent).toContain("gh-token");
    expect(f.text()).toContain("AgEnD encrypts secrets outside the agent's workspace.");
  });
  it("Add: a masked value, not spell-checked; Save sends name and value once, replace off", async () => {
    const f = await fixture();
    fire(f.button("Add a secret"), "click"); await settle(4);
    const [name, value] = [f.q(".secret-dialog input"), f.q(".secret-dialog textarea")];
    expect(value.classList.contains("masked")).toBe(true);
    expect(value.getAttribute("spellcheck")).toBe("false");
    expect(value.getAttribute("autocomplete")).toBe("off");
    await f.type(name, "api-key"); await f.type(value, "s3cr3t");
    fire(f.button("Save"), "click"); await settle(8);
    const posts = f.calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ path: "/ui/secrets", body: { instance: "alpha", name: "api-key", value: "s3cr3t", level: "top_secret", replace: false } });
    expect(typeof posts[0]!.body.clientId).toBe("string");
    expect(f.q(".secret-dialog")).toBeNull();                       // closed after the save
  });
  it("Replace from the list: the name is fixed and replace is on", async () => {
    const f = await fixture();
    fire(f.button("Replace"), "click"); await settle(4);
    const [name, value] = [f.q(".secret-dialog input"), f.q(".secret-dialog textarea")];
    expect(name.value).toBe("gh-token");
    expect(name.disabled).toBe(true);
    await f.type(value, "new");
    fire(f.button("Save"), "click"); await settle(8);
    expect(f.calls.find((c) => c.method === "POST")!.body).toMatchObject({ name: "gh-token", value: "new", replace: true });
  });
  it("a refusal is said in words, and the dialog stays open", async () => {
    const f = await fixture({ save: () => ({ status: 403, body: { error: "secret_not_verified" } }) });
    fire(f.button("Add a secret"), "click"); await settle(4);
    const [name, value] = [f.q(".secret-dialog input"), f.q(".secret-dialog textarea")];
    await f.type(name, "k"); await f.type(value, "v");
    fire(f.button("Save"), "click"); await settle(8);
    expect(f.q(".secret-dialog .feedback").textContent).toBe("Only a verified administrator can send or manage secrets.");
  });
  for (const language of ["en", "zh-TW"]) {
    const zh = language === "zh-TW";
    const folder = zh ? "AgEnD 無法使用 Agent 的機密儲存空間。" : "AgEnD couldn't use its private secret store for this agent.";
    const refused = zh ? "AgEnD 無法取代這項機密。請到 Agent 頁面查看最新版本與等級。"
      : "AgEnD couldn’t replace this secret. Check its latest version and level on the agent’s page.";
    const write = zh ? "AgEnD 無法確認機密是否已儲存。再次傳送前，請先到 Agent 頁面查看機密清單。"
      : "AgEnD couldn’t confirm the save. Check the agent’s secrets before sending again.";
    it.each([
      ["secret_no_folder", 404, folder], ["secret_folder", 500, folder], ["secret_request_folder", 500, folder],
      ["secret_refused", 403, refused], ["secret_write", 500, write], ["secret_request_write", 500, write],
      ["unknown", 500, zh ? "無法儲存機密，請再試一次。" : "Couldn't save the secret. Try again."],
    ] as const)(`${language} save feedback for %s`, async (error, status, expected) => {
      const f = await fixture({ language, save: () => ({ status, body: { error, message: "private detail" } }) });
      const { SecretDialog } = await import("/ui/js/agent-secrets.js");
      const request = error.startsWith("secret_request_") ? { id: "a".repeat(32), name: "api", purpose: "Upload" } : undefined;
      await f.pg.mount(h(SecretDialog, { instance: "alpha", fixedName: "api", request, onClose() {} }));
      await settle(5);
      await f.type(f.q("textarea"), "synthetic");
      fire(f.button(zh ? "儲存" : "Save"), "click"); await settle(8);
      expect(f.calls.filter(c => c.method === "POST").map(c => c.path)).toEqual([request ? "/ui/secret-request" : "/ui/secrets"]);
      expect(f.q(".secret-dialog .feedback").textContent).toBe(expected);
    });
  }
  it("does not apply replacement advice to a list failure", async () => {
    const f = await fixture({ list: { status: 403, body: { error: "secret_refused" } } });
    expect(f.text()).not.toContain("replace this secret");
  });
  it("Save waits for a valid name and a value", async () => {
    const f = await fixture();
    fire(f.button("Add a secret"), "click"); await settle(4);
    const [name, value] = [f.q(".secret-dialog input"), f.q(".secret-dialog textarea")];
    expect(f.button("Save").disabled).toBe(true);
    await f.type(name, ".hidden"); await f.type(value, "v");
    expect(f.button("Save").disabled).toBe(true);
    await f.type(name, "ok");
    expect(f.button("Save").disabled).toBe(false);
  });
  it("an unverified reader sees why, not a list", async () => {
    const f = await fixture({ list: { status: 403, body: { error: "secret_not_verified" } } });
    expect(f.q(".agent-secrets-list")).toBeNull();
    expect(f.text()).toContain("Only a verified administrator can send or manage secrets.");
  });
  it("suggests access without selecting it and sends only to the answer endpoint", async () => {
    const f = await fixture();
    const mod = await import("/ui/js/agent-secrets.js");
    await f.pg.mount(h(mod.SecretDialog, { instance: "alpha", onClose() {}, request: {
      id: "a".repeat(32), name: "api", purpose: "Upload", expects: ["Account ID"], reason: "fill the form",
    } }));
    await settle(5);
    expect(f.text()).toContain("Upload");
    expect(f.text()).toContain("Account ID");
    expect(f.text()).toContain("alpha wants to read this value because fill the form");
    const field = f.q("textarea");
    await f.type(field, "one\ntwo");
    fire(f.q(".secret-value button"), "click"); await settle();
    expect(field.classList.contains("masked")).toBe(false);
    fire(f.button("Save"), "click"); await settle(6);
    expect(f.calls.filter(c => c.method === "POST")).toEqual([{
      method: "POST", path: "/ui/secret-request", body: { id: "a".repeat(32), instance: "alpha", value: "one\ntwo", level: "top_secret" },
    }]);
  });
  it("zh-TW", async () => {
    const f = await fixture({ language: "zh-TW" });
    expect(f.text()).toContain("AgEnD 會加密機密，並存放在 Agent 工作區之外。");
    expect(f.button("新增機密")).toBeTruthy();
  });
});

it("offers only proven Hub reception modes and submits the displayed generation and version", async () => {
  const policy = { mode: "off", generation: "displayed", version: 5 };
  const f = await fixture({ list: { body: { secrets: [], hubReception: { policy, directProof: true, roomProof: false } } } });
  expect(f.text()).toContain("Accept secrets from the Hub");
  expect(f.text()).toContain("so it can't receive secrets in rooms.");
  const options = [...f.pg.root.querySelectorAll("input")] as any[];
  expect(options).toHaveLength(3);
  expect(options[0].checked).toBe(true);
  expect(options[2].disabled).toBe(true);
  fire(options[1], "change");
  await settle(6);
  expect(f.calls[1]).toEqual({ method: "POST", path: "/ui/secrets/hub-mode",
    body: { instance: "alpha", policy: { ...policy, mode: "direct" } } });
});

it.each([false, true])("explains the disabled room option in zh-TW only when needed (proof %s)", async (roomProof) => {
  const policy = { mode: "direct", generation: "displayed", version: 5 };
  const f = await fixture({ language: "zh-TW", list: { body: { secrets: [],
    hubReception: { policy, directProof: true, roomProof },
  } } });
  expect(f.text().includes("所以不能在房間接收機密。")).toBe(!roomProof);
});

it("hides unsupported controls", async () => {
  const off = await fixture({ list: { body: { secrets: [] } } });
  expect(off.text()).not.toContain("Accept secrets from the Hub");
});

it("lets the owner turn off a previously enabled setting", async () => {
  const f = await fixture({ language: "zh-TW", list: { body: { secrets: [], hubReception: {
    policy: { mode: "rooms", generation: "old", version: 9 }, directProof: false, roomProof: false,
  } } } });
  expect(f.text()).toContain("接受來自 Hub 的機密");
  expect(f.text()).toContain("已停止接收機密");
  const options = [...f.pg.root.querySelectorAll("input")] as any[];
  expect(options[0].disabled).toBeFalsy();
  expect(options[1].disabled).toBe(true);
  expect(options[2].disabled).toBe(true);
});

it("offers only deletion for a Hub sender, separately from local management", async () => {
  const row = { segment: "a".repeat(32), display: "Alice", name: "gh", reference: "agent-secrets/alpha/hub/r/Alice/gh",
    revision: "rev", savedAt: "2026-12-10T01:00:00.000Z" };
  const f = await fixture({ list: { body: { secrets: [], hubSecrets: [row] } } });
  expect(f.text()).toContain("Top secrets from the Hub");
  expect(f.text()).toContain(row.reference);
  expect(f.q("section strong").textContent).toBe("Alice");
  expect(f.q("section").querySelectorAll("button")).toHaveLength(1);
  expect(f.q("section button").textContent).toBe("Delete");
  const dialog = await import("/assets/ui-confirm.js");
  (globalThis as any).confirm = undefined;
  for (const confirmed of [false, true]) {
    fire(f.q("section button"), "click");
    await settle(4);
    const question = dialog.confirmStore.get().queue[0];
    expect(question.message).toContain(row.reference);
    expect(f.calls).toHaveLength(1);
    dialog.answerConfirm(question.id, confirmed);
    await settle(6);
  }
  expect(f.calls[1]).toEqual({ method: "POST", path: "/ui/secrets/hub-delete",
    body: { instance: "alpha", name: row.name, segment: row.segment, revision: row.revision } });
  expect(f.calls[2].method).toBe("GET");
});
