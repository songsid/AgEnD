import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { bindGatewayRequest } from "../../../src/web-request-context.js";
import { WEB_CSRF_HEADER, WEB_SESSION_COOKIE_SECURE, WEB_SESSION_COOKIE } from "../../../src/web-auth.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../../../src/web-session.js";
import { bindGuestRequest } from "../../../src/web-guest-access.js";
import { vi } from "vitest";
import { FleetLinuxChat } from "../../../src/fleet-linux-chat.js";
import { FleetManager } from "../../../src/fleet-manager.js";
import type { LinuxPairings } from "../../../src/linux-runtime-pairing.js";
import type { InstanceConfig } from "../../../src/types.js";
import { handleWebRequest, type WebApiContext } from "../../../src/web-api.js";
import { WebChatHistory } from "../../../src/web-chat-history.js";

// Run only the web and delivery methods. No Fleet constructor, daemon, platform
// adapter, persistent settings or real identity is involved.
export async function scratchChat(dir: string, linux: LinuxPairings, machineId: string) {
  const agentId = randomUUID();
  const config = { runtime: "linux", machine_id: machineId, native_agent_id: agentId, backend: "codex",
    display_name: "Fixture" } as unknown as InstanceConfig;
  const binding = { config, machineId,
    selection: { agentId, name: "test", backend: "codex", workspace: { kind: "private" } } } as const;
  const history = new WebChatHistory();
  const emit = (event: string, data: unknown) => {
    if (event === "message") history.record(data as Parameters<WebChatHistory["record"]>[0]);
  };
  const bridge = new FleetLinuxChat({
    history, emit, binding: name => name === "paired" ? binding : undefined, stopping: () => false,
  }, linux);
  const fleetConfig = { defaults: {}, instances: { paired: config, other: { ...config } } };
  const fallback = vi.fn(() => { throw Error("unexpected-local-route"); });
  const delivery = Object.assign(Object.create(FleetManager.prototype), {
    fleetConfig, generalLocationDeliveryHold: () => null, getDeliveryEpoch: fallback,
  });
  const token = "t".repeat(48);
  const webSessions = new WebSessionStore();
  const admin = webSessions.create({ tier: "admin", surface: "local", label: "fixture", tokenEpoch: tokenEpoch(token) });
  const exposureId = "a".repeat(32);
  const gateway = webSessions.create({ tier: "admin", surface: "gateway", exposureId, label: "link", tokenEpoch: tokenEpoch(token) });
  function asGateway(req: import("node:http").IncomingMessage) {
    req.headers.cookie = WEB_SESSION_COOKIE_SECURE + "=" + gateway.sessionId;
    req.headers[WEB_CSRF_HEADER] = csrfTokenFor(gateway.sessionId);
    req.headers.host = "public.example";
    req.headers.origin = "https://public.example";
    bindGatewayRequest(req, { surface: "gateway", exposureId, expectedOrigin: req.headers.origin, isCurrent: () => true });
  }
  const guest = webSessions.create({ tier: "guest", surface: "local", label: "guest", tokenEpoch: tokenEpoch(token),
    owner: { adapterId: "fixture", userId: "fixture" } });
  const ctx = {
    webSessions, testRoom: { sceneOf: () => ({}), admitInput: () => ({ ok: true, scene: { name: "fixture" } }) },
    dataDir: dir, webToken: token, fleetConfig, instanceIpcClients: new Map(), daemons: new Map(),
    sseClients: new Set(), adapter: null, eventLog: null, lastInboundUser: new Map(),
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    webChatHistory: history, emitSseEvent: emit, getInstanceDir: () => dir,
    deliverHumanToInstance: delivery.deliverHumanToInstance.bind(delivery),
  } as unknown as WebApiContext;
  const server = createServer((req, res) => {
    if (req.headers["x-fixture-gateway"]) asGateway(req);
    // Exercise the guest exclusion independently of the underlying admin admission.
    if (req.headers["x-fixture-guest"]) bindGuestRequest(req, {
      owner: { adapterId: "fixture", userId: "fixture" }, current: () => true, chat: () => true,
      scope: () => new Set(["paired"]),
    });
    if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing-loopback");
  const url = "http://127.0.0.1:" + address.port;
  const headers = { "x-agend-token": token, "content-type": "application/json" };
  return {
    agentId, config, fallback, history, fleetConfig, delivery, asGateway,
    revoke() { webSessions.revokeById(admin.sessionId); },
    enable() { delivery.fleetLinuxChat = bridge; },
    async send(message: string, clientId = randomUUID() as string, instance = "paired",
      extra: Record<string, unknown> = {}, as: "header" | "admin" | "guest" | "guestMarker" | "gateway" = "header") {
      const sid = as === "guest" ? guest.sessionId : admin.sessionId;
      const auth: Record<string, string> = as === "header" ? headers : {
        cookie: WEB_SESSION_COOKIE + "=" + sid, origin: url, [WEB_CSRF_HEADER]: csrfTokenFor(sid),
        "content-type": "application/json", ...(as === "guest" || as === "guestMarker" ? { "x-fixture-guest": "1" } : {}),
      };
      if (as === "gateway") auth["x-fixture-gateway"] = "1";
      const res = await fetch(url + "/ui/send", { method: "POST", headers: auth,
        body: JSON.stringify({ instance, clientId, message, ...extra }) });
      return { status: res.status, ...await res.json() as { sent?: boolean; messageId?: string; repeated?: boolean } };
    },
    async read(instance = "paired") {
      const res = await fetch(url + "/ui/history?instance=" + instance, { headers });
      if (!res.ok) throw Error("history-unavailable");
      return (await res.json() as { messages: unknown[] }).messages;
    },
    close() { server.closeAllConnections(); server.close(); },
  };
}
