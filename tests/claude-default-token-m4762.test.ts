import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire, type MiniElement } from "./helpers/mini-dom.js";

let p: AppPage, C: any, i18n: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19281/settings/accounts" });
  C = await import("/ui/js/claude-credentials.js");
  i18n = await import("/assets/app-i18n.js");
});
beforeEach(async () => { await p.unmount(); i18n.setLang("en", { store: false }); });
afterAll(() => { p.restore(); vi.unstubAllGlobals(); });

const row = { scope: { kind: "host" }, profile: null, state: "usable", identity: { maskedEmail: "t***@example.test", plan: "pro" } };
const accounts = { clis: [{ backend: "claude-code", rows: [row] }] };
const get = () => p.root.querySelector('[aria-describedby="claudeTokenFetchHint"]') as MiniElement;
const hint = () => p.root.querySelector("#claudeTokenFetchHint")?.textContent;

async function switchMethod(pending = "", access = "local") {
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === pending) return new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
    });
    if (url === "/ui/accounts") return { ok: true, json: async () => accounts };
    if (init.method === "POST") return { ok: true, json: async () => ({ login: { phase: "failed" } }) };
    if (access === "unverified") return { ok: false, status: 403, json: async () => ({
      error: "credential_local_verified_required", verificationRequired: true,
    }) };
    return { ok: true, json: async () => ({ credential: null, setupTokenOnly: access === "host" }) };
  });
  vi.stubGlobal("fetch", fetch);
  await p.mount(h(C.ClaudeCredentialsDialog, { profile: null, onClose: () => {} }));
  await settle(12);
  if (!pending) expect(p.root.textContent).toContain("t***@example.test");
  const radio = p.root.querySelectorAll('input[type="radio"]')[1];
  fire(radio, "change");
  await settle(6);
  expect(fetch.mock.calls.some(([url]) => url === "/ui/claude-credentials")).toBe(true);
  return fetch;
}

it.each(["local", "host"])("connected default subscription → token starts with profile null (%s)", async access => {
  const fetch = await switchMethod("", access);
  expect(get().disabled).toBe(false);
  fire(get(), "click"); await settle(6);
  const post = fetch.mock.calls.find(([, init]) => init?.method === "POST");
  expect(post?.[0]).toBe("/ui/claude-credentials/setup-token");
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ operation: "start", profile: null, revision: 0 });
});

it("keeps the default account's verification reason", async () => {
  await switchMethod("", "unverified");
  expect(get().disabled).toBe(true);
  expect(hint()).toBe("Authorize this browser, then try again to get a token.");
});

it.each([
  ["/ui/accounts", 5_000, "en", "Checking this account…"],
  ["/ui/claude-credentials", 15_000, "zh-TW", "正在檢查這個帳號…"],
] as const)("explains a pending %s read, then respects the credential decision", async (path, ms, lang, checking) => {
  i18n.setLang(lang, { store: false });
  const timers = vi.spyOn(globalThis, "setTimeout");
  try {
    const fetch = await switchMethod(path);
    expect(get().disabled).toBe(true);
    expect(hint()).toBe(checking);
    const timeout = timers.mock.calls.find(([, delay]) => delay === ms);
    expect(timeout).toBeDefined();
    (timeout![0] as () => void)();
    await settle(8);
    expect(get().disabled).toBe(path === "/ui/claude-credentials");
    if (get().disabled) expect(hint()).toBe("AgEnD 無法讀取這個帳號。請再試一次。");
    expect(fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  } finally { timers.mockRestore(); }
});
