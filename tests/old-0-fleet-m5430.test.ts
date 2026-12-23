// TEMPORARY (test branch only): the real Fleet link code of v2.4.0-beta.31 against this branch's other end.
import { afterEach, expect, it, vi } from "vitest";
const old = await vi.hoisted(async () => {
  const { execFileSync } = await import("node:child_process"); const { mkdirSync } = await import("node:fs");
  const dir = `${process.cwd()}/.artifacts/old-old-0-fleet-m5430.test`; mkdirSync(dir, { recursive: true });
  execFileSync("bash", ["-c", `git archive v2.4.0-beta.31 src launcher package.json | tar -x -C "${dir}"`]); return dir;
});
vi.mock("../src/hub/client.js", async () => await import(/* @vite-ignore */ `${old}/src/hub/client.ts`));
import { HUB_ROOM_ASKER_IDENTITY_CAPABILITY } from "../src/hub/room-asker-identity-model.js";
import { HUB_DIRECT_POST_CAPABILITY } from "../src/hub/direct-posts-model.js";
import { hubRig } from "./helpers/hub-rig.js";
import { hubLinkCapabilities as newHub } from "../src/hub/compose/server.js";
import { memberLinkCapabilities as newMember } from "../src/hub/compose/member.js";
const { hubLinkCapabilities: oldHub } = await import(/* @vite-ignore */ `${old}/src/hub/compose/server.ts`);
// beta.31 builds its list inline (src/hub/compose/member.ts:866): the same names here, from its own constants.
const { HUB_OPTIONAL_CAPABILITIES: oldOptional } = await import(/* @vite-ignore */ `${old}/src/hub/protocol.ts`);
const oldMember = (_: any) => [...oldOptional, "fleet-update-v1", "asker-name-v1", "question-close-v1", HUB_ROOM_ASKER_IDENTITY_CAPABILITY, HUB_DIRECT_POST_CAPABILITY, "room-ask-v1", "room-post-v1"];
const http = { roomAskerIdentityV1: true as const, memberConnected: () => {}, memberReady: () => {}, agentIntroV1: true as const, agentPicturesV1: true as const, agentCharactersV1: true as const,
  features: ["fleet-update-v1", "room-ask-v1", "room-post-v1", "personal-agents-v1", "direct-post-v1", "question-close-v1"] };
const flags = { updates: true, askerIdentity: true, roomAsk: true, roomPost: true, withdraw: true };
const hubCaps = (newHub as any)(http) as string[], memberCaps = (oldMember as any)(flags) as string[];
const rigs: any[] = []; afterEach(async () => { for (const r of rigs.splice(0)) await r.close(); });
async function link(header: string[]) {
  const log = vi.fn(); let server: ReadonlySet<string> | undefined;
  const r = await hubRig({ serverCapabilities: hubCaps, clientCapabilities: memberCaps, serverHeaderFeatures: header, clientHeaderFeatures: header, clientLog: log, serverReady: (c: any) => { server = c.features; } } as any); rigs.push(r);
  await r.pair(); const c = r.client(); await c.value.start();
  return { member: [...c.state.link!.features].sort(), hub: [...server!].sort(), legacy: log.mock.calls.filter(([, m]) => /legacy/.test(String(m))).length, holds: c.state.holds };
}
it("Fleet v2.4.0-beta.31: connects first time, with the same features whether or not the other end uses the header", async () => {
  const without = await link([]), sent = await link(["future-a-v1"]);
  console.log(JSON.stringify({ old: "Fleet v2.4.0-beta.31", helloNames: memberCaps.length + 3, memberFeatures: sent.member.length, hubFeatures: sent.hub.length, legacyRetries: sent.legacy }));
  expect(sent).toEqual(without); expect(sent.legacy).toBe(0); expect(sent.member.length).toBeGreaterThan(10);
}, 30_000);
