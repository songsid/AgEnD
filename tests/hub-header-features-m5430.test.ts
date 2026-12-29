/**
 * M-5430: a Fleet's hello is full at 32 names and every released Hub enforces that, so newer features travel on the connect
 * header. The hello and an older side's welcome stay exactly as they were, and nothing is pushed out.
 */
import { randomBytes } from "node:crypto";
import { request } from "node:https";
import { afterEach, expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import * as protocol from "../src/hub/protocol.js";
import { hubExternalLinks, hubLinkCapabilities } from "../src/hub/compose/server.js";
import { memberLinkCapabilities } from "../src/hub/compose/member.js";
import { HubServer } from "../src/hub/server.js";
import { HubMemberClient } from "../src/hub/client.js";

it("projects only external origins and email checks into the welcome", () => {
  const addresses = {
    internal: ["https://internal.example.org"],
    external: [
      { origin: "https://one.example.org", verify: "on", preview: "https://preview.example.org" },
      { origin: "https://two.example.org", verify: "off" },
      { origin: "https://three.example.org", verify: "unset" },
    ],
  } as const;
  expect(hubExternalLinks(addresses)).toStrictEqual([
    { origin: "https://one.example.org", emailVerification: true },
    { origin: "https://two.example.org", emailVerification: false },
    { origin: "https://three.example.org", emailVerification: false },
  ]);
});

const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });

const hubFull = hubLinkCapabilities({ roomAskerIdentityV1: true, memberConnected: () => {}, memberReady: () => {}, agentIntroV1: true, agentPicturesV1: true, agentCharactersV1: true,
  features: ["fleet-update-v1", "room-ask-v1", "room-post-v1", "personal-agents-v1", "direct-post-v1", "question-close-v1"] });
const memberFull = memberLinkCapabilities({ updates: true, askerIdentity: true, roomAsk: true, roomPost: true, withdraw: true });
const NEW = ["future-a-v1", "future-b-v1"];
type Options = NonNullable<Parameters<typeof hubRig>[0]>;
const member = protocol.parseMemberFrame, hub = protocol.parseServerFrame;   // the real ones, before any spy
/** One real TLS link: the hello and welcome names that crossed it, and what each end holds. */
async function link(options: Options, refuse?: (names: number) => boolean) {
  const hello: (readonly string[])[] = [], welcome: string[][] = [];
  vi.spyOn(protocol, "parseMemberFrame").mockImplementation(input => {
    const f = member(input);
    if (f.type === "hello") { hello.push(f.payload.capabilities); if (refuse?.(f.payload.capabilities.length)) throw new Error("older Hub"); }
    return f;
  });
  vi.spyOn(protocol, "parseServerFrame").mockImplementation(input => { const f = hub(input); if (f.type === "welcome") welcome.push([...f.payload.capabilities ?? []]); return f; });
  let server: ReadonlySet<string> | undefined;
  const r = await hubRig({ serverCapabilities: hubFull, clientCapabilities: memberFull, serverReady: (context: { features: ReadonlySet<string> }) => { server = context.features; }, ...options } as Options); rigs.push(r);
  const profile = await r.pair(), c = r.client(); await c.value.start();
  return { r, profile, hello, welcome, addresses: c.state.link!.externalAddresses, member: c.state.link!.features, hub: () => server! };
}

it("both ends new: the features are on at both ends, and the hello is the same 32-name one", async () => {
  const w = await link({ serverHeaderFeatures: NEW, clientHeaderFeatures: NEW });
  expect(w.hello).toEqual([[...protocol.HUB_CAPABILITIES, ...memberFull]]);
  expect(w.hello[0]!.length).toBeLessThanOrEqual(protocol.HUB_HELLO_MAX);
  for (const c of NEW) { expect(w.member.has(c)).toBe(true); expect(w.hub().has(c)).toBe(true); expect(w.welcome[0]).toContain(c); }
  for (const c of memberFull.filter(c => hubFull.includes(c))) expect(w.member.has(c), c).toBe(true);
}, 30_000);

it.each([["an older Hub (doesn't read the header)", { serverHeaderFeatures: [], clientHeaderFeatures: NEW }], ["an older Fleet (sends none)", { serverHeaderFeatures: NEW, clientHeaderFeatures: [] }],
] as const)("%s: today's hello, welcome and features, unchanged", async (_who, sides) => {
  const today = await link({ serverHeaderFeatures: [], clientHeaderFeatures: [] }), w = await link(sides);
  expect(w.hello[0]).toEqual(today.hello[0]); expect(w.welcome[0]).toEqual(today.welcome[0]);
  expect([...w.member]).toEqual([...today.member]); expect([...w.hub()]).toEqual([...today.hub()]);
}, 30_000);

it("only names both ends know are used; a Hub doesn't take one from a member that sent it in the hello instead", async () => {
  const some = await link({ serverHeaderFeatures: NEW, clientHeaderFeatures: ["future-b-v1", "future-z-v1"] });
  expect(some.welcome[0]!.filter(c => c.startsWith("future-"))).toEqual(["future-b-v1"]);
  expect([...some.member].filter(c => c.startsWith("future-"))).toEqual(["future-b-v1"]);
  const inHello = await link({ serverHeaderFeatures: NEW, clientHeaderFeatures: [], clientCapabilities: [...memberFull.slice(0, -1), "future-a-v1"] });
  expect(inHello.hub().has("future-a-v1")).toBe(false); expect(inHello.welcome[0]).not.toContain("future-a-v1");
}, 30_000);

it("the legacy retry (a Hub that refused the full hello) sends no header features", async () => {
  const w = await link({ serverHeaderFeatures: NEW, clientHeaderFeatures: NEW }, names => names > 16);
  expect(w.hello).toHaveLength(2); expect([...w.member].filter(c => c.startsWith("future-"))).toEqual([]);
}, 30_000);

it("a malformed header is ignored as a whole and the link still opens; without the credential nothing is read", async () => {
  expect(protocol.parseHubFeaturesHeader("a-v1,b-v1,a-v1")).toEqual(["a-v1", "b-v1"]);
  for (const bad of [undefined, "", "a-v1,", "a-v1, b-v1", "A-v1", "a_v1", "a-v1;b", "x".repeat(64), Array.from({ length: 33 }, (_, i) => `n-${i}`).join(","), "a".repeat(2_049), ["a-v1"]])
    expect(protocol.parseHubFeaturesHeader(bad), String(bad)).toEqual([]);
  const r = await hubRig({ serverHeaderFeatures: NEW }); rigs.push(r); const profile = await r.pair();
  const upgrade = (headers: Record<string, string>) => new Promise<number>(resolve => {
    const url = new URL(protocol.HUB_PATHS.connect, r.memberOrigin);
    const req = request({ host: url.hostname, port: Number(url.port), path: url.pathname, rejectUnauthorized: false,
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64"), ...headers } });
    req.on("upgrade", (_res, socket) => { socket.destroy(); resolve(101); });
    req.on("response", res => { res.resume(); resolve(res.statusCode ?? 0); }); req.on("error", () => resolve(0)); req.end();
  });
  expect(await upgrade({ Authorization: `Bearer ${profile.credential}`, [protocol.HUB_FEATURES_HEADER]: "no spaces, please" })).toBe(101);
  expect(await upgrade({ Authorization: `Bearer ${"0".repeat(64)}`, [protocol.HUB_FEATURES_HEADER]: NEW.join(",") })).toBe(403);
}, 30_000);

it("a feature that would push another out fails here: the hello keeps a slot for one-time secrets, the welcome keeps room for every name", () => {
  const { HUB_CAPABILITIES, HUB_HELLO_MAX, HUB_WELCOME_WIDE_MAX, HUB_HEADER_FEATURES } = protocol;
  expect(HUB_CAPABILITIES.length + memberFull.length + 1, "add a new feature to HUB_HEADER_FEATURES, not to the hello").toBeLessThanOrEqual(HUB_HELLO_MAX);
  expect(hubFull.length + 2 + HUB_HEADER_FEATURES.length).toBeLessThanOrEqual(HUB_WELCOME_WIDE_MAX);   // 2: one-time secrets, external agents
  expect(() => protocol.assertHubHeaderFeatures(HUB_HEADER_FEATURES, [...memberFull, ...hubFull])).not.toThrow();
  const client = (o: object) => () => new HubMemberClient(o as ConstructorParameters<typeof HubMemberClient>[0]), server = (o: object) => () => new HubServer(o as ConstructorParameters<typeof HubServer>[0]);
  expect(client({ capabilities: memberFull, secrets: () => ({}) })).not.toThrow();
  expect(client({ capabilities: [...memberFull, "one-more-v1"] })).not.toThrow();
  expect(client({ capabilities: [...memberFull, "one-more-v1"], secrets: () => ({}) })).toThrow(/no slot left for one-time secrets/);
  for (const make of [client, server]) {
    expect(make({ capabilities: memberFull, headerFeatures: [memberFull[0]] })).toThrow(/also in the main list/);
    expect(make({ capabilities: memberFull, headerFeatures: ["a-v1", "a-v1"] })).toThrow(/repeated/);
  }
});

it("a welcome over 16 names goes out when it names a header feature: only a member that reads 64 is told of one; without any such name it is refused", () => {
  const id = "11111111-2222-4333-8444-555555555555", many = Array.from({ length: 16 }, (_, i) => `name-${i}-v1`);
  const welcome = (capabilities: string[]) => () => protocol.encodeServerFrame({ v: 1, type: "welcome", requestId: id, linkEpoch: 1, payload: { selectedVersion: 1, hubId: id, fleetId: id, linkEpoch: 1, revocationVersion: 0, capabilities } });
  for (const feature of protocol.HUB_HEADER_FEATURES) expect(welcome([...many, feature]), feature).not.toThrow();
  expect(welcome(many)).not.toThrow(); expect(welcome([...many, "one-more-v1"])).toThrow();
});

it.each([
  ["both", {}, true], ["older Hub", { serverHeaderFeatures: [] }, false], ["older Fleet", { clientHeaderFeatures: [] }, false],
] as const)("external addresses and direct reactions require both peers to opt in (%s)", async (_, options, present) => {
  const externalAddresses = [{ origin: "https://outside.example.org", emailVerification: true }];
  const w = await link({ ...options, externalAddresses });
  expect(w.member.has("direct-react-v1")).toBe(present);
  expect(w.hub().has("direct-react-v1")).toBe(present);
  expect(w.addresses).toEqual(present ? externalAddresses : undefined);
  expect(w.welcome[0]!.includes("external-addresses-v1")).toBe(present);
}, 30_000);

it("accepts only bounded, bare HTTPS origins and the verification flag", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const valid = { origin: "https://outside.example.org", emailVerification: false };
  const send = (externalAddresses: typeof valid[]) => () => protocol.encodeServerFrame({ v: 1, type: "welcome", requestId: id, linkEpoch: 1,
    payload: { selectedVersion: 1, hubId: id, fleetId: id, linkEpoch: 1, revocationVersion: 0, capabilities: ["external-addresses-v1"], externalAddresses } });
  expect(send([])).not.toThrow();
  expect(send([valid])).not.toThrow();
  expect(send(Array(5).fill(valid))).toThrow();
  for (const origin of ["http://outside.example.org", "https://person@outside.example.org", valid.origin + "/path", valid.origin + "?q=1", valid.origin + "."])
    expect(send([{ ...valid, origin }])).toThrow();
  const extra = { ...valid, preview: "https://preview.example.org" };
  expect(send([extra])).toThrow();
});
