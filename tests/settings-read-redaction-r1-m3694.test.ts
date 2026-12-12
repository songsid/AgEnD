// #4561 Prism R1:
// - scope 'settings' is what Settings reads: the resolved fleet view plus the named raw-only Settings fields
//   (RAW_SETTINGS_FIELDS: hub_member.enabled…), loaded from YAML; never a whole raw block (Prism R2);
// - redaction fails closed: a credential-named map or list goes whole; an endpoint that doesn't parse goes whole;
// - the account profile label (backend_options.<backend>.credential_profile, an agent's or the defaults') stays readable
//   when it is a valid profile name for a known backend (Prism R2); credential values and labels elsewhere don't.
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
  it("recovers hub_member.enabled while excluding the retired option, unmapped raw data and agents", async () => {
    const root = mkdtempSync(join(tmpdir(), "settings-read-r1-")); roots.push(root);
    const path = join(root, "fleet.yaml");
    writeFileSync(path, "defaults:\n  backend: claude-code\nhub_member:\n  enabled: true\n  share_from_hub: false\n  address: hub.example:443\n  execution: { provider: { vendor_blob: fake-vendor-data } }\nstartup:\n  concurrency: 3\n  vendor_opaque: fake-startup-extra\nfuture_block:\n  anything: fake-future-data\ncard:\n  size: large\nfx:\n  show: true\ncolor:\n  show: false\nwidget:\n  sidebar: fake-stray-widget\ninstances:\n  general: { working_directory: /tmp/g, general_topic: true }\n");
    const fm = new FleetManager(root); fm.loadConfig(path);
    expect((fm as any).fleetConfig.hub_member).toBeUndefined();                          // the loader's view omits it
    const { result, error } = await call(fm, { scope: "settings" });
    expect(error).toBeUndefined();
    expect(result.settings.hub_member).toEqual({ enabled: true });
    expect(result.settings.startup).toEqual({ concurrency: 3 });
    expect(result.settings).not.toHaveProperty("future_block");
    for (const look of ["card", "fx", "color", "widget"]) expect(result.settings).not.toHaveProperty(look);   // Prism R3: Look is get_web_settings
    expect(JSON.stringify(result.settings)).not.toMatch(/hub\.example|fake-vendor-data|fake-startup-extra|fake-future-data/);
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
  it("settings view: defaults.backend_options.<backend>.credential_profile kept", () => {
    expect(redactForAgent({ defaults: { backend_options: { codex: { credential_profile: "team-2" } } } })).toEqual({ defaults: { backend_options: { codex: { credential_profile: "team-2" } } } });
  });
  it("Prism R2: unrelated nested data ending in backend_options.<b>.credential_profile is hidden", () => {
    const out = redactForAgent({ vendor: { backend_options: { "claude-code": { credential_profile: "fake-nested-a" } } },
      defaults: { extra: { backend_options: { codex: { credential_profile: "fake-nested-b" } } } },
      backend_options: { "not-a-backend": { credential_profile: "fake-unknown-backend" } } });
    expect(JSON.stringify(out)).not.toMatch(/fake-nested-a|fake-nested-b|fake-unknown-backend/);
  });
  it("Prism R2: an invalid profile label at the typed path is hidden", () => {
    for (const label of ["sk-ant-fake/with/slashes", "../escape", "", "x".repeat(65), "CON", "trailing.", { id: "fake-obj" }, ["fake-arr"]]) {
      const out = redactForAgent({ backend_options: { "claude-code": { credential_profile: label } } }) as any;
      if (label === "") expect(out.backend_options["claude-code"].credential_profile).toBe("");
      else expect(out.backend_options["claude-code"].credential_profile).toBe("[redacted]");
    }
  });
});

it("M-4458 keeps creator attribution but omits lifecycle nonces from the worker view", async () => {
  const dev = { created_by: "general", agent_nonce: "agent-id", creator_nonce: "creator-id" };
  const { result } = await call({ fleetConfig: { instances: { dev } } }, { scope: "instance", name: "dev" }, "worker");
  expect(result.config).toEqual({ created_by: "general" });
  expect(dev).toMatchObject({ agent_nonce: "agent-id", creator_nonce: "creator-id" });
});
