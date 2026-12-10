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
    const a: Answer = options.method === "POST" ? (opts.save ?? ((b) => ({ body: { saved: true, name: b.name, path: `/w/.agend-secrets/${b.name}`, told: true } })))(body)
      : (opts.list ?? { body: { secrets: [{ name: "gh-token", savedAt: "2026-12-10T01:00:00.000Z" }], folder: "/w/.agend-secrets" } });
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
  it("lists the saved names and where they are, never a value", async () => {
    const f = await fixture();
    expect(f.calls[0]).toMatchObject({ path: "/ui/secrets?instance=alpha", method: "GET" });
    expect(f.q(".agent-secrets-list").textContent).toContain("gh-token");
    expect(f.text()).toContain("Saved in /w/.agend-secrets.");
  });
  it("Add: a masked value, not spell-checked; Save sends name and value once, replace off", async () => {
    const f = await fixture();
    fire(f.button("Add a secret"), "click"); await settle(4);
    const [name, value] = Array.from(f.pg.root.querySelectorAll(".secret-dialog input")) as any[];
    expect(value.getAttribute("type")).toBe("password");
    expect(value.getAttribute("spellcheck")).toBe("false");
    expect(value.getAttribute("autocomplete")).toBe("off");
    await f.type(name, "api-key"); await f.type(value, "s3cr3t");
    fire(f.button("Save"), "click"); await settle(8);
    const posts = f.calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ path: "/ui/secrets", body: { instance: "alpha", name: "api-key", value: "s3cr3t", replace: false } });
    expect(typeof posts[0]!.body.clientId).toBe("string");
    expect(f.q(".secret-dialog")).toBeNull();                       // closed after the save
  });
  it("Replace from the list: the name is fixed and replace is on", async () => {
    const f = await fixture();
    fire(f.button("Replace"), "click"); await settle(4);
    const [name, value] = Array.from(f.pg.root.querySelectorAll(".secret-dialog input")) as any[];
    expect(name.value).toBe("gh-token");
    expect(name.disabled).toBe(true);
    await f.type(value, "new");
    fire(f.button("Save"), "click"); await settle(8);
    expect(f.calls.find((c) => c.method === "POST")!.body).toMatchObject({ name: "gh-token", value: "new", replace: true });
  });
  it("a refusal is said in words, and the dialog stays open", async () => {
    const f = await fixture({ save: () => ({ status: 403, body: { error: "secret_not_verified" } }) });
    fire(f.button("Add a secret"), "click"); await settle(4);
    const [name, value] = Array.from(f.pg.root.querySelectorAll(".secret-dialog input")) as any[];
    await f.type(name, "k"); await f.type(value, "v");
    fire(f.button("Save"), "click"); await settle(8);
    expect(f.q(".secret-dialog .feedback").textContent).toBe("Only a verified administrator can send or manage secrets.");
  });
  it("Save waits for a valid name and a value", async () => {
    const f = await fixture();
    fire(f.button("Add a secret"), "click"); await settle(4);
    const [name, value] = Array.from(f.pg.root.querySelectorAll(".secret-dialog input")) as any[];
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
  it("zh-TW", async () => {
    const f = await fixture({ language: "zh-TW" });
    expect(f.text()).toContain("存放在 /w/.agend-secrets。");
    expect(f.button("新增機密")).toBeTruthy();
  });
});
