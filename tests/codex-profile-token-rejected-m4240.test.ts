// M-4240 S1: a named Codex account's login lives in its own folder, which a bare `codex` (the default ~/.codex) never
// touches — so its "Token rejected" / "Access token expired" row names a fix that works: an agent on that account (its
// next request refreshes the login, through the link into that folder), else Reconnect in Settings → Accounts. The
// default login keeps "Run `codex` once". Both stay "expired" rows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fetchCodexUsage } from "../src/usage/providers.js";
import { USAGE_I18N_KEYS } from "../src/usage/i18n-keys.js";
import { t } from "../src/locale.js";

const jwt = (expSeconds: number) => ["e30", Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url"), "sig"].join(".");
const dirs: string[] = [];
const login = (exp: number) => {
  const d = mkdtempSync(join(tmpdir(), "agend-m4240-")); dirs.push(d);
  writeFileSync(join(d, "auth.json"), JSON.stringify({ tokens: { access_token: jwt(exp), account_id: "acct" } }));
  return d;
};
const original = process.env.CODEX_HOME;
const future = () => Math.floor(Date.now() / 1000) + 3600, past = () => Math.floor(Date.now() / 1000) - 3600;

beforeEach(() => { vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })); });
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (original === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = original;
});

describe("M-4240 S1: a named Codex account's rejected or expired login names the fix that works for it", () => {
  it("a profile's 401/403: message an agent on it, or Reconnect — never `codex` (that refreshes the default login)", async () => {
    for (const status of [401, 403]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status, json: async () => ({}) }));
      const r = await fetchCodexUsage(login(future()));
      expect(r).toMatchObject({ status: "error", errorI18n: { key: "usage.error.codex_profile_token_rejected" } });
      expect(r.error).toContain("Reconnect in Settings → Accounts");
      expect(r.error).not.toContain("`codex`");
    }
  });

  it("a profile's expired access token: the same fix, and the request isn't made", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await fetchCodexUsage(login(past()));
    expect(r).toMatchObject({ status: "error", errorI18n: { key: "usage.error.codex_profile_token_expired" } });
    expect(r.error).not.toContain("`codex`");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the default login keeps \"Run `codex` once\" (rejected and expired)", async () => {
    process.env.CODEX_HOME = login(future());
    expect(await fetchCodexUsage()).toMatchObject({ errorI18n: { key: "usage.error.token_rejected", args: ["codex"] } });
    process.env.CODEX_HOME = login(past());
    expect(await fetchCodexUsage()).toMatchObject({ errorI18n: { key: "usage.error.codex_token_expired" } });
  });

  it("both keys are registered copy, in English and zh-TW, on the server and in the dashboard, and read as an expired row", () => {
    const view = readFileSync(join(__dirname, "..", "src", "ui", "shared", "view-strings.js"), "utf8");
    const api = readFileSync(join(__dirname, "..", "src", "usage", "usage-api.ts"), "utf8");
    for (const key of ["usage.error.codex_profile_token_rejected", "usage.error.codex_profile_token_expired"]) {
      expect(USAGE_I18N_KEYS as readonly string[]).toContain(key);
      expect(t(key)).not.toBe(key);
      expect(t(key)).toContain("Settings → Accounts");
      expect(view.split(`"${key}"`).length - 1, key).toBe(2);           // en + zh-TW
      expect(api.slice(api.indexOf("const EXPIRED_ERROR_KEYS"), api.indexOf("function isExpiredFailure"))).toContain(`"${key}"`);
    }
    // #4957 review: a message is one thing to try (a refused refresh token needs a new sign-in) — Reconnect stays offered either way.
    expect(t("usage.error.codex_profile_token_rejected")).toContain("If that doesn't help, or no agent uses it, press Reconnect");
    expect(view).toContain("如果這樣沒有用，或沒有 Agent 使用它，請到「設定 → 帳號」按「重新連接」。");
  });
});
