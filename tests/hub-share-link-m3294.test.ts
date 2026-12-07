/** Actual pinned TLS/WSS → HTTP receiver/SQLite; no real Fleet, directory, model or browser. */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { createHubMemberFactory } from "../src/hub/compose/member.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY } from "../src/hub/protocol.js";
import { HubProtocolError } from "../src/hub/validation.js";
const close:(()=>Promise<void>)[]=[];
afterEach(async()=>{try{for(const f of close.splice(0).reverse())await f();}finally{vi.restoreAllMocks();}});
const row={instance:"Docs",displayName:"Document helper",description:"Explains documents.",avatar:null,kind:"agent" as const,general:false,shareable:true as const,incarnation:"local-only"};
async function network(capabilities:string[]){
  const ports=hubListenerPorts();close.push(()=>ports.close());
  const net=await hubRig({memberPort:await ports.next(),serverCapabilities:capabilities});close.push(()=>net.close());await net.pair();return net;
}
// S-345: agent-catalog-v1 is never negotiated, even when the Hub lists it: no catalog frame or refresh gets through.
it("keeps hello lengths unchanged and never negotiates agent-catalog-v1, even when the Hub lists it",async()=>{
  const net=await network([...HUB_OPTIONAL_CAPABILITIES,HUB_FLEET_UPDATE_CAPABILITY,"agent-catalog-v1"]);
  const spy=vi.spyOn(net.server as any,"receive");const member=net.client(undefined,undefined,[...HUB_OPTIONAL_CAPABILITIES,HUB_FLEET_UPDATE_CAPABILITY]);await member.value.start();
  const hello=spy.mock.calls.find(args=>(args[0] as any).type==="hello")![0] as any;
  expect(hello.payload.capabilities).not.toContain("agent-catalog-v1");expect(hello.payload.capabilities).toHaveLength(15);
  expect(member.state.link!.features.has("agent-catalog-v1")).toBe(false);
  await expect(member.state.link!.send({v:1,type:"agent.catalog",requestId:randomUUID(),linkEpoch:member.state.link!.linkEpoch,payload:{revision:"a".repeat(64),enabled:false,requests:false,agents:[]}})).rejects.toMatchObject({code:"incompatible"});
  await expect(net.server.send(net.store.read().fleets[0]!.id,{v:1,type:"agent.catalog-refresh",requestId:randomUUID(),linkEpoch:member.state.link!.linkEpoch,payload:{}})).rejects.toMatchObject({code:"incompatible"});
});
it("a strict old Hub receives no catalog frame and retries by dropping only fleet-update-v1",async()=>{
  const net=await network([...HUB_OPTIONAL_CAPABILITIES]);const server=net.server as any,receive=server.receive.bind(server),hellos:string[][]=[];
  vi.spyOn(server,"receive").mockImplementation(async(...args:any[])=>{const f=args[0];if(f.type==="hello"){hellos.push(f.payload.capabilities);if(f.payload.capabilities.length>16)throw new HubProtocolError("incompatible");}return receive(...args);});
  const member=net.client(undefined,undefined,[...HUB_OPTIONAL_CAPABILITIES,"room-ask-v1","room-post-v1",HUB_FLEET_UPDATE_CAPABILITY]);await member.value.start();
  expect(hellos.map(v=>v.length)).toEqual([17,16]);expect(hellos[1]).toEqual(hellos[0].filter(v=>v!==HUB_FLEET_UPDATE_CAPABILITY));
  expect(member.state.link!.features.has("agent-catalog-v1")).toBe(false);
  expect(net.received.some(f=>f.type==="agent.catalog")).toBe(false);expect(member.state.link!.current()).toBe(true);
});
it("the current member ignores an older Hub's page-sharing offer and still publishes exposure snapshots", async () => {
  const net = await network([...HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY, "agent-catalog-v1", "exposure-request-v1"]);
  const create = createHubMemberFactory({ home: net.memberHome, components: MEMBER_COMPONENTS, boundHub: () => net.identity.hubId,
    agents: () => [{ name: "Docs", display: "Docs" }], catalogAgents: () => [row],
    representative: { deliver: async () => false, agentToken: () => "t".repeat(64), attachReports: () => {} },
    fleetInfo: { version: "2.4.0-beta.10", runsAsService: true }, versionRegistry: async () => "not-found",
    updates: { idle: () => true, canInstall: async () => false, launch: async () => false, notify: () => true },
    attachExposures: () => {}, attachAttention: () => {}, pokeAttention: () => {}, report: () => {}, log: () => {} });
  const service = await create({ enabled: true, share_from_hub: true }, () => true);
  close.push(() => service.close());
  await service.start();
  await vi.waitFor(() => expect(net.received.filter(f => f.type === "exposure.snapshot")).toHaveLength(1));
  expect(net.received.filter(f => f.type === "agent.catalog" || f.type === "exposure.request-result")).toEqual([]);
});
