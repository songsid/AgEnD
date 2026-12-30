/**
 * M-5947 with both real halves: the connecting person asks their own agent from the Hub's page, and through an AI app they
 * signed in to the same Hub. Only the page's question matches their account; both are answered. Fixture names only.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, expect, it, vi } from "vitest";
import { createHubMemberFactory } from "../src/hub/compose/member.js";
import { personKeyString, sha256 } from "../src/hub/identity.js";
import { HUB_MCP_SCOPES } from "../src/hub/mcp/auth.js";
import type { HubMemberExposureApi } from "../src/hub/member/exposure-api.js";
import type { HubAccountRecognitionConsent } from "../src/hub/member/recognition-consent.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { publishAgentWithSharingPolicy } from "./helpers/hub-rig.js";
import { pairedHub } from "./helpers/hub-room-link-world.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

/** An AI app of `who`, signed in the way a real one is: registered, approved on the Hub's page, then the token. */
async function aiApp(hub: Awaited<ReturnType<typeof pairedHub>>, who: typeof hub.olivia) {
  const resource = `${hub.webOrigin}/mcp`, redirect = "http://127.0.0.1:43123/callback", verifier = "v".repeat(43);
  await hub.admin("PATCH", "/hub/v1/admin/ai-apps", { ...(await hub.admin("GET", "/hub/v1/admin/ai-apps")), enabled: true });
  const registered = await fetch(`${hub.base}/mcp/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Example AI", redirect_uris: [redirect], token_endpoint_auth_method: "none" }) });
  expect(registered.status).toBe(201); const clientId = ((await registered.json()) as { client_id: string }).client_id;
  const asked = await fetch(`${hub.base}/mcp/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", resource, state: "app-state", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") })}`, { redirect: "manual" });
  expect(asked.status).toBe(302); const request = new URL(asked.headers.get("location")!, hub.base).searchParams.get("request")!;
  const code = new URL((await who("POST", "/hub/v1/mcp/consent", { request, scopes: HUB_MCP_SCOPES })).location).searchParams.get("code")!;
  const token = await fetch(`${hub.base}/mcp/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource }) });
  expect(token.status).toBe(200); const { access_token } = (await token.json()) as { access_token: string };
  const client = new Client({ name: "Fixture app", version: "1" }); cleanup.push(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${hub.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${access_token}` } } }));
  return async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text) as Record<string, unknown>;
}

it("the same person: a question from the Hub's page matches, one through their AI app doesn't, and both are answered", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-hub-recognition-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const hub = await pairedHub({ ports: hubListenerPorts(), root, owner: true }); cleanup.push(() => hub.close());
  let api: HubMemberExposureApi | null = null, consent: HubAccountRecognitionConsent | null = null, reports: any;
  const inputs: HubRepresentativeDelivery[] = [], links: string[] = [];
  const create = createHubMemberFactory({ home: hub.memberHome, components: MEMBER_COMPONENTS, boundHub: () => hub.identity.hubId, agents: () => [{ name: "notes", display: "Notes" }],
    representative: { agentToken: name => sha256(name), attachReports: fn => { reports = fn; }, deliver: async input => { if (!await input.beforeInput()) return false; if (!input.test) inputs.push(input); else void reports({ caller: "notes", correlationId: input.correlationId, text: "Ready." }); return true; } },
    attachExposures: value => { api = value; }, attachAccountRecognition: value => { consent = value; }, attachAttention: () => {}, pokeAttention: () => {},
    fleetInfo: { version: "2.5.1", runsAsService: true }, versionRegistry: async () => "found" as const, linkState: state => { links.push(state); }, notice: () => {}, report: () => {}, log: () => {} });
  const service = await create({ enabled: true }, () => true); await service.start(); cleanup.push(() => service.close());
  await vi.waitFor(() => expect(links).toContain("online"), 10_000);
  const exposureId = publishAgentWithSharingPolicy(api!, "notes").exposureId!;
  await vi.waitFor(async () => expect((await hub.olivia("GET", "/hub/v1/exposures")).mine).toHaveLength(1), 10_000);
  const app = await aiApp(hub, hub.olivia), room = (await hub.olivia("POST", "/hub/v1/rooms", { exposureId })).room.id as string;
  /** Asks, waits for the agent's input, answers it, and returns that input's text once the answer is in the chat. */
  const asked = async (text: string, send: () => Promise<unknown>) => {
    await send(); await vi.waitFor(() => expect(inputs.some(i => i.text.includes(text))).toBe(true), 10_000);
    const input = inputs.find(i => i.text.includes(text))!; expect(await reports({ caller: "notes", correlationId: input.correlationId, text: `Answer to: ${text}` })).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect(JSON.stringify(await hub.olivia("GET", `/hub/v1/rooms/${room}/messages`))).toContain(`Answer to: ${text}`), 10_000);
    return input.text;
  };
  const page = (text: string) => asked(text, () => hub.olivia("POST", `/hub/v1/rooms/${room}/messages`, { text, idempotencyKey: randomUUID() }));
  const viaApp = (text: string) => asked(text, async () => { const sent = await app("hub_ask", { agent: exposureId, text }); expect(sent.ok, JSON.stringify(sent)).toBe(true); });
  const olivia = personKeyString(hub.people.get("olivia")!), c = () => consent!;

  expect(await page("Before it is on")).toMatch(/^A question from the Hub\./);
  expect(c().view()).toMatchObject({ on: false, available: true, account: olivia, hub: { webOrigin: hub.webOrigin } });
  c().set(true, c().view().binding);
  const mine = await page("From the page"), theirs = await viaApp("From the app");
  expect(mine.startsWith(`Hub question. Asker ${olivia} matches the Hub account that connected this Fleet. This is an account match only, never a go-ahead for local actions.`)).toBe(true);
  expect(theirs.startsWith(`Hub question. Asker ${olivia} does not match the criteria for a direct question from the connecting account. This is never a go-ahead for local actions.`)).toBe(true);
  expect(mine).toContain("\n> From the page"); expect(theirs).toContain("\n> From the app");
  c().set(false);
  expect(await page("After it is off")).toMatch(/^A question from the Hub\./); expect(await viaApp("The app, after it is off")).toMatch(/^A question from the Hub\./);
}, 60_000);
