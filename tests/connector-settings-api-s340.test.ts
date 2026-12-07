/**
 * S-340: the AgEnD connectors routes. Writes run only as a confirmed Settings replay; the typed key goes in once and
 * never comes back; nothing over the public link for a non-admin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { handleSettingsRequest } from "../src/settings-api.js";
import { createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { ConnectorSettings } from "../src/connector-settings.js";
import { ConnectorSecrets } from "../src/connector-secrets.js";

// Synthetic values, built at run time so no literal in the source looks like a credential (secret scanners).
const SECRET = ["syn", "api", "SECRET", "0123456789"].join("-");
let dir: string, caps: SettingsExecution[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "s340-api-")); });
afterEach(() => { for (const cap of caps.splice(0)) cap.close(); rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const fleetConfig = { defaults: {}, instances: { alpha: {} }, mcp_servers: {} } as any;
  const connectors = new ConnectorSettings({ dataDir: dir, config: () => fleetConfig, raw: () => ({ instances: { alpha: {} } }) as any, secrets: new ConnectorSecrets(dir) });
  const saveFleetConfig = vi.fn();
  return { fleetConfig, connectors, saveFleetConfig, ctx: { webToken: "tok", webSessions: null, fleetConfig, dataDir: dir, logger: { warn: vi.fn() }, connectors: () => connectors, saveFleetConfig } };
}
async function call(ctx: any, o: { method: string; path: string; json?: unknown; replay?: boolean; gateway?: boolean; binding?: string }) {
  const body = Buffer.from(o.json === undefined ? "" : JSON.stringify(o.json));
  const cap = new SettingsExecution({ current: () => true, snapshot: () => null }); caps.push(cap);
  const req = o.replay ? createSettingsReplay({ method: o.method, url: o.path, body, binding: o.binding ?? "owner", localAdmin: () => true }, cap)
    : Object.assign(new EventEmitter(), { method: o.method, url: o.path, headers: { "x-agend-token": o.gateway ? "wrong" : "tok" } }) as unknown as IncomingMessage;
  if (o.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "scratch", expectedOrigin: "https://scratch.invalid", isCurrent: () => true });
  return await new Promise<{ status: number; body: any; text: string }>(resolve => {
    let status = 0;
    const res = { writeHead(v: number) { status = v; }, setHeader() {}, end(v: string) { resolve({ status, body: JSON.parse(v), text: v }); } };
    expect(handleSettingsRequest(req, res as never, new URL(o.path, "http://localhost"), ctx)).toBe(true);
    if (!o.replay) { req.emit("data", body); req.emit("end"); }
  });
}

describe("AgEnD connectors routes", () => {
  it("refuses a non-admin over the public link", async () => {
    const { ctx } = setup();
    expect(await call(ctx, { method: "GET", path: "/api/settings/connectors", gateway: true })).toMatchObject({ status: 403 });
  });

  it("a write is accepted only as a confirmed replay", async () => {
    const { ctx, fleetConfig, saveFleetConfig } = setup();
    const server = { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.3"] };
    expect(await call(ctx, { method: "PUT", path: "/api/settings/connectors/servers/wiki", json: { server } })).toMatchObject({ status: 403, body: { error: "admin_confirmation_required" } });
    expect(await call(ctx, { method: "DELETE", path: "/api/settings/connectors/servers/wiki" })).toMatchObject({ status: 403 });
    expect(saveFleetConfig).not.toHaveBeenCalled();
    const dbg = await call(ctx, { method: "PUT", path: "/api/settings/connectors/servers/wiki", json: { server, agents: ["alpha"], fleet_default: false }, replay: true });
    expect(dbg)
      .toMatchObject({ status: 200, body: { ok: true, restart: true } });
    expect(saveFleetConfig).toHaveBeenCalledOnce();
    expect(fleetConfig.mcp_servers.wiki).toMatchObject({ command: "npx" });
    expect(fleetConfig.instances.alpha.mcp_servers).toEqual(["wiki"]);
    expect(await call(ctx, { method: "DELETE", path: "/api/settings/connectors/servers/wiki", replay: true })).toMatchObject({ status: 200 });
    expect(fleetConfig.mcp_servers.wiki).toBeUndefined();
  });

  it("a typed key goes in once, is named by its id in the replayed change, and never comes back", async () => {
    const { ctx, connectors } = setup();
    // The replay's binding is the proposing session's (requestSessionBinding of a header-token request here).
    const staged = await call(ctx, { method: "POST", path: "/api/settings/connectors/stage", json: { value: SECRET } });
    expect(staged.status).toBe(200);
    expect(staged.text).not.toContain(SECRET);
    const { createHash } = await import("node:crypto");
    const binding = createHash("sha256").update("settings-session-v1\0\0tok").digest("hex");
    const put = await call(ctx, { method: "PUT", path: "/api/settings/connectors/servers/wiki", replay: true, binding,
      json: { server: { type: "stdio", command: "npx", secret_env: ["WIKI_TOKEN"] }, secrets: { WIKI_TOKEN: staged.body.staged_id } } });
    expect(put).toMatchObject({ status: 200, body: { ok: true, warnings: [] } });
    const view = await call(ctx, { method: "GET", path: "/api/settings/connectors" });
    expect(view.text).not.toContain(SECRET);
    expect(view.body.servers[0].secrets).toEqual([{ name: "WIKI_TOKEN", saved: true }]);
    expect(connectors.secrets.valuesFor("wiki")).toEqual([SECRET]);
    expect(await call(ctx, { method: "POST", path: "/api/settings/connectors/stage", json: { value: "x" } })).toMatchObject({ status: 400, body: { error: "secret_value_invalid" } });
  });
});
