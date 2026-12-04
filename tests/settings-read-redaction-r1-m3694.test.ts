// #4561 Prism R1:
// - scope 'settings' is what Settings reads: the resolved fleet view plus raw-only blocks (hub_member), loaded from YAML;
// - redaction fails closed: a credential-named map or list goes whole; an endpoint that doesn't parse goes whole;
// - the account profile label (backend_options.<backend>.credential_profile) stays readable; credential values don't.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { redactForAgent } from "../src/settings-redaction.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const call = (ctx: unknown, args: Record<string, unknown>, caller = "general") => new Promise<{ result: any; error?: string }>(resolve => {
  void outboundHandlers.get("get_fleet_config")!(ctx as never, args as never, (result, error) => resolve({ result, error }), { instanceName: caller } as never);
});

describe("scope 'settings' reads what Settings reads, from a loaded fleet.yaml", () => {
  it("a raw-only block the loader omits (hub_member) is there; agents are not", async () => {
    const root = mkdtempSync(join(tmpdir(), "settings-read-r1-")); roots.push(root);
    const path = join(root, "fleet.yaml");
    writeFileSync(path, "defaults:\n  backend: claude-code\nhub_member:\n  enabled: true\n  address: hub.example:443\ninstances:\n  general: { working_directory: /tmp/g, general_topic: true }\n");
    const fm = new FleetManager(root); fm.loadConfig(path);
    expect((fm as any).fleetConfig.hub_member).toBeUndefined();                          // the loader's view omits it
    const { result, error } = await call(fm, { scope: "settings" });
    expect(error).toBeUndefined();
    expect(result.settings.hub_member).toEqual({ enabled: true, address: "hub.example:443" });
    expect(result.settings).not.toHaveProperty("instances");
    expect(result.settings.defaults.backend).toBe("claude-code");
  });
});

describe("redactForAgent fails closed", () => {
  it("a credential-named map or list goes whole; booleans and empty values stay", () => {
    const out = redactForAgent({ oauth: { client_secret: { id: "fake-id", value: "fake-structured-secret" } }, cookies: ["fake-cookie-a", "fake-cookie-b"],
      smtp: { password: 1234, password_login: true, api_key: "" } });
    expect(out).toEqual({ oauth: { client_secret: "[redacted]" }, cookies: "[redacted]", smtp: { password: "[redacted]", password_login: true, api_key: "" } });
    expect(JSON.stringify(out)).not.toMatch(/fake-structured-secret|fake-cookie|1234/);
  });

  it("an endpoint that doesn't parse goes whole, under an endpoint key or with a scheme", () => {
    const out = redactForAgent({ alert: { url: "rig-user:fake-pass@host/hook", endpoint: "http://[not-a-host/fake-path-secret", sink_url: "fake-host/hook?token=fake-q" },
      webhooks: [{ url: "https://[broken/fake-webhook-secret", events: ["*"] }], note: "a plain sentence stays" });
    expect(out).toEqual({ alert: { url: "[redacted]", endpoint: "[redacted]", sink_url: "[redacted]" }, webhooks: [{ url: "[redacted]", events: ["*"] }], note: "a plain sentence stays" });
  });

  it("a URL fragment is withheld too; a plain URL stays", () => {
    expect(redactForAgent({ link: "https://example.test/path#fake-fragment-token", home: "https://example.test/docs" }))
      .toEqual({ link: "https://example.test/path", home: "https://example.test/docs" });
  });
});

describe("the account profile label stays readable", () => {
  const fleet = { defaults: { backend: "claude-code", backend_options: { "kiro-cli": { credential_profile: "work", credential_token: "fake-cred-token" } } },
    instances: { general: { general_topic: true }, "dev-a": { working_directory: "/w", backend_options: { "claude-code": { credential_profile: "hsin", credentials: { key: "fake-nested" } } } } } };
  it("instance scope: credential_profile kept, credential values redacted", async () => {
    const { result } = await call({ fleetConfig: fleet }, { scope: "instance", name: "dev-a" }, "dev-a");
    expect(result.config.backend_options).toEqual({ "claude-code": { credential_profile: "hsin", credentials: "[redacted]" } });
  });
  it("defaults scope: the same", async () => {
    const { result } = await call({ fleetConfig: fleet }, { scope: "defaults" }, "dev-a");
    expect(result.defaults.backend_options).toEqual({ "kiro-cli": { credential_profile: "work", credential_token: "[redacted]" } });
  });
  it("only at its typed path: a credential_profile elsewhere is still hidden", () => {
    expect(redactForAgent({ misc: { credential_profile: "fake-elsewhere" } })).toEqual({ misc: { credential_profile: "[redacted]" } });
  });
});
