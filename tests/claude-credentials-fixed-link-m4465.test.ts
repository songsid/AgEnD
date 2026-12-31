// M-4465: over the fixed link the gateway refuses /ui/claude-credentials itself (404, its own body) before the
// handler's credential_local_verified_required. The dialog showed the generic "could not be saved" failure and kept
// Continue disabled, so a new account never reached sign-in. The gateway's refusal now reads as the local-only one.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { isFixedLinkRoute } from "../src/public-web-gateway.js";

let p: AppPage, C: any, i18n: any, requestLog: Array<{ url: string; method: string }> = [], refusal: unknown;
const row = { scope: { kind: "host" }, backend: "claude-code", profile: "Hh", state: "not_signed_in", signIn: true };
const view = { clis: [{ backend: "claude-code", profiles: true, installed: true, agents: [], rows: [row] }] };
beforeAll(async () => { p = page({ url: "https://fixed.example.test/settings/accounts" }); C = await import("/ui/js/claude-credentials.js"); i18n = await import("/assets/app-i18n.js"); });
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  await p.unmount(); i18n.setLang("en", { store: false }); requestLog = []; refusal = { error: "public web request refused" };
  (globalThis as any).fetch = async (url: string, options: any = {}) => {
    const method = options.method || "GET"; requestLog.push({ url: String(url), method });
    if (String(url).startsWith("/ui/accounts")) return { ok: true, status: 200, json: async () => view };
    return { ok: false, status: 404, json: async () => refusal };
  };
});
const text = () => p.root.textContent as string;
const button = (label: string) => [...p.root.querySelectorAll("button")].find((el: any) => el.textContent === label) as any;
async function mount(initial = "subscription", continueSubscription = () => {}) {
  await p.mount(h(C.ClaudeCredentialsDialog, { profile: "Hh", initial, continueSubscription, onClose: () => {} })); await settle(12);
}

it("a new account's Subscription sign-in goes on over the fixed link, with no failure and no write", async () => {
  let continued = 0; await mount("subscription", () => continued++);
  expect(text()).not.toContain("could not be saved");
  const go = button("Continue to sign in"); expect(go.disabled).toBe(false);
  fire(go, "click"); await settle(4);
  expect(continued).toBe(1);
  expect(requestLog.every(r => r.method === "GET")).toBe(true);
});

it("zh-TW: no 無法儲存憑證 over the fixed link, and 繼續登入 is enabled", async () => {
  i18n.setLang("zh-TW", { store: false }); await mount();
  expect(text()).not.toContain("無法儲存憑證");
  expect(button(C.credentialText("continue")).disabled).toBe(false);
});

it("a pasted credential over the fixed link says local-only, not the generic failure", async () => {
  await mount("api");
  expect(text()).toContain(C.credentialError("credential_local_verified_required"));
  expect(text()).not.toContain("could not be saved");
  expect((p.root.querySelector("#claudeCredentialSecret") as any).disabled).toBe(true);
});

it("any other 404 still reads as a failure (only the gateway's own refusal is local-only)", async () => {
  refusal = { error: "something else" }; await mount();
  expect(text()).toContain("could not be saved");
  expect(button("Continue to sign in").disabled).toBe(true);
});

it("the dialog's refusal text is the gateway's own reject body", () => {
  const gateway = readFileSync(new URL("../src/public-web-gateway.ts", import.meta.url), "utf8");
  expect(gateway).toContain(`res.end(JSON.stringify({ error: ${JSON.stringify(C.LINK_REFUSED)} }))`);
  // The route is the fixed link's only (#6243): the temporary link still answers with this refusal.
  expect(isFixedLinkRoute("GET", "/ui/claude-credentials")).toBe(true);
});

it("on the fixed link only the helper offers replacement, bound to its own revision", async () => {
  const path = "/ui/claude-credentials/setup-token";
  const fallback = globalThis.fetch;
  const posted: unknown[] = [];
  (globalThis as any).fetch = async (url: string, options: any = {}) => {
    if (!url.startsWith(path)) return fallback(url, options);
    if (options.method === "POST") {
      posted.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ login: { phase: "failed" } }) };
    }
    expect(url).toBe(path + "?profile=Hh");
    return { ok: true, json: async () => ({ setupTokenOnly: true, credential: { revision: 9 } }) };
  };
  await mount("oauth");
  const get = button("Get a token for me");
  expect(get.disabled).toBe(false);
  expect(p.root.querySelector("#claudeCredentialSecret")).toBeNull();
  fire(get, "click"); await settle(8);
  expect(posted).toEqual([{ operation: "start", profile: "Hh", revision: 9 }]);
});

it.each(["en", "zh-TW"])("temporary, guest and unverified browsers have specific reasons (%s)", async lang => {
  i18n.setLang(lang, { store: false });
  const fallback = globalThis.fetch;
  for (const [kind, en, zh] of [
    ["temporary", "Open the fixed link or the local dashboard to get a token.", "請開啟固定連結或本機儀表板，才能取得權杖。"],
    ["guest", "Only administrators can get a token.", "只有管理員可以取得權杖。"],
    ["unverified", "Authorize this browser, then try again to get a token.", "請先授權這個瀏覽器，再取得權杖。"],
  ]) {
    document.body.dataset.tier = kind === "guest" ? "guest" : "admin";
    (globalThis as any).fetch = async (url: string, options: any = {}) =>
      kind === "unverified" && url.startsWith("/ui/claude-credentials/setup-token")
        ? { ok: false, status: 403, json: async () => ({ error: "credential_local_verified_required", verificationRequired: true }) }
        : fallback(url, options);
    try {
      await mount("oauth");
      const get = button(lang === "en" ? "Get a token for me" : "幫我取得權杖");
      expect(get.disabled).toBe(true);
      expect(p.root.querySelector("#claudeTokenFetchHint")?.textContent).toBe(lang === "en" ? en : zh);
      fire(get, "click"); await settle(4);
      expect(requestLog.every(r => r.method === "GET")).toBe(true);
    } finally { delete document.body.dataset.tier; await p.unmount(); }
  }
});

// #6243: the fixed link answers the dialog itself, for a verified administrator with their own chat account.
const onFixedLink = async (answer: { status: number; body: unknown }, run: () => Promise<void>, authorization: unknown = { state: "none", reason: "not_authorized", canRequest: true, fixedLink: "admin" }) => {
  const fallback = globalThis.fetch; Object.assign(document.body.dataset, { publicLink: "1", fixedLink: "admin", tier: "admin" });
  (await import("/assets/web-authorize.js" as string)).resetWebAuthorization();
  (globalThis as any).fetch = async (url: string, options: any = {}) => {
    if (String(url).startsWith("/ui/authorization")) return { ok: true, status: 200, json: async () => authorization };
    if (!String(url).startsWith("/ui/claude-credentials")) return fallback(url, options);
    requestLog.push({ url: String(url), method: options.method || "GET", ...(options.body ? { body: JSON.parse(options.body) } : {}) } as never);
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
  };
  try { await run(); } finally { for (const k of ["publicLink", "fixedLink", "tier"]) delete document.body.dataset[k]; await p.unmount(); }
};
it.each([["en", "only a verified administrator can paste, replace or remove a saved credential"], ["zh-TW", "只有已驗證的管理員能貼上、替換或移除憑證"]])("a browser that isn't verified is told why, with Authorize this browser and no box to paste into (%s)", async (lang, words) => {
  i18n.setLang(lang, { store: false });
  await onFixedLink({ status: 403, body: { error: "credential_local_verified_required", verificationRequired: true } }, async () => {
    for (const method of ["api", "oauth"]) { await mount(method); expect(text()).toContain(words); expect(p.root.querySelector("[data-link-gate]")).not.toBeNull(); expect(p.root.querySelector("#claudeCredentialSecret")).toBeNull(); await p.unmount(); }
    await mount("subscription"); expect(p.root.querySelector("[data-link-gate]")).toBeNull(); expect(button(C.credentialText("continue")).disabled).toBe(false);
  });
});
it("a verified browser with no chat account of its own is told where it can be done, and isn't asked again and again", async () => {
  await onFixedLink({ status: 403, body: { error: "credential_local_verified_required" } }, async () => {
    await mount("api"); expect(text()).toContain("signed in with your own Discord or Telegram account"); expect(p.root.querySelector("[data-link-gate]")).toBeNull(); expect(requestLog.filter(r => r.url.startsWith("/ui/claude-credentials"))).toHaveLength(1);
  }, { state: "verified", until: Date.now() + 60_000, fixedLink: "verified" });
});
it("a verified one pastes a key there, and is told that the chat account hears of it; a notice that can't be sent is said", async () => {
  await onFixedLink({ status: 200, body: { credential: { revision: 3 }, consumers: { users: [] } } }, async () => {
    await mount("api"); expect(text()).toContain("AgEnD tells your chat account"); const box = p.root.querySelector("#claudeCredentialSecret") as any; expect(box.disabled).toBe(false);
    box.value = "synthetic-key-0123456789"; fire(box, "input"); await settle(4); fire(button("Save credential"), "click"); await settle(8);
    expect(requestLog.filter(r => r.method === "PUT")).toMatchObject([{ body: { kind: "api-key", revision: 3 } }]);
  });
  expect(C.credentialError("credential_notice_failed")).toContain("nothing was changed");
});
it("Subscription sign-in over a link changes no saved credential when there is none", async () => {
  let continued = 0; await onFixedLink({ status: 200, body: { credential: { revision: 0 }, consumers: { users: [] } } }, async () => {
    await mount("subscription", () => continued++); fire(button("Continue to sign in"), "click"); await settle(4); expect(continued).toBe(1); expect(requestLog.every(r => r.method === "GET")).toBe(true);
  });
});
