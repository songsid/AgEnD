// M-3940: a Hub with every link feature on built a 33-name welcome. Members up to 2.4.0-beta.31 refuse more than 32
// (the Hub's own encoder refused it first), so every full member fell back to its legacy offer for the rest of its run:
// Needs you → Close this question answered "unsupported", and Fleet updates, asker names and direct posts were off.
import { HUB_QUESTION_WITHDRAW_CAPABILITY } from "../src/hub/question-withdraw-model.js";
import { afterEach, expect, it, vi } from "vitest";
import {randomUUID} from "node:crypto";
import { hubRig } from "./helpers/hub-rig.js";
import * as protocol from "../src/hub/protocol.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { memberLinkCapabilities } from "../src/hub/compose/member.js";
import { hubWelcomeCapabilities } from "../src/hub/server.js";
import { HUB_NO_REPLY_RECEIPT_CAPABILITY } from "../src/hub/receipt-reason.js";
import { HUB_QUESTION_CLOSE_CAPABILITY } from "../src/hub/question-close-model.js";
import { HUB_DIRECT_POST_CAPABILITY } from "../src/hub/direct-posts-model.js";
import { HUB_ROOM_CONTEXT_CAPABILITY } from "../src/hub/room-context-model.js";
import { HUB_ROOM_BRIEF_CAPABILITY } from "../src/hub/room-brief-model.js";
import { HUB_ROOM_MEMBERS_CAPABILITY } from "../src/hub/room-members-model.js";
import { HUB_ROOM_HISTORY_CAPABILITY } from "../src/hub/room-history-model.js";
import { HUB_ROOM_ANSWER_STATUS_CAPABILITY, HUB_ROOM_CANNOT_ANSWER_CAPABILITY } from "../src/hub/room-answer-status-model.js";
import { HUB_ROOM_REACT_ACK_CAPABILITY } from "../src/hub/room-react-ack-model.js";
import { HUB_ROOM_FILE_COUNT_CAPABILITY } from "../src/hub/room-file-count-model.js";
import { HUB_ROOM_REPLIED_FILES_CAPABILITY } from "../src/hub/room-replied-files-model.js";
import { HUB_ROOM_POST_FILES_CAPABILITY } from "../src/hub/room-post-files-model.js";

const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });

// The Hub's production offer (src/hub/http/compose.ts: personal agents and room asker signing on), and a full member's.
const hubFull = hubLinkCapabilities({ roomAskerIdentityV1: true, memberConnected: () => {}, memberReady: () => {}, agentIntroV1: true,
  agentPicturesV1: true, agentCharactersV1: true,
  features: ["fleet-update-v1", "room-ask-v1", "room-post-v1", "personal-agents-v1", HUB_DIRECT_POST_CAPABILITY, HUB_ROOM_CONTEXT_CAPABILITY, HUB_ROOM_BRIEF_CAPABILITY,
    HUB_ROOM_MEMBERS_CAPABILITY, HUB_ROOM_HISTORY_CAPABILITY, HUB_ROOM_ANSWER_STATUS_CAPABILITY, HUB_ROOM_CANNOT_ANSWER_CAPABILITY, HUB_ROOM_REACT_ACK_CAPABILITY] });
// M-4399: today's Fleet can stop a withdrawn Hub turn (question-withdraw-v1); a 2.4.0-beta.31 member could not.
const memberFull = memberLinkCapabilities({ updates: true, askerIdentity: true, roomAsk: true, roomPost: true, withdraw: true });
const memberBeta31 = memberFull.filter(c => c !== protocol.HUB_WELCOME_WIDE_CAPABILITY && c !== HUB_QUESTION_WITHDRAW_CAPABILITY && c !== HUB_NO_REPLY_RECEIPT_CAPABILITY && c !== HUB_ROOM_FILE_COUNT_CAPABILITY && c !== HUB_ROOM_REPLIED_FILES_CAPABILITY && c !== HUB_ROOM_POST_FILES_CAPABILITY);

const helloSizes = () => {
  const original = protocol.parseMemberFrame, sizes: number[] = [];
  vi.spyOn(protocol, "parseMemberFrame").mockImplementation(input => { const f = original(input); if (f.type === "hello") sizes.push(f.payload.capabilities.length); return f; });
  return sizes;
};

it("M3949 a receipt-capable member without Fleet updates gets an encodable production welcome",()=>{
  const member=memberLinkCapabilities({updates:false,askerIdentity:false,roomAsk:false,roomPost:false});
  const capabilities=hubWelcomeCapabilities(hubFull,member);
  expect(capabilities).toContain(HUB_NO_REPLY_RECEIPT_CAPABILITY);
  expect(capabilities).not.toContain(protocol.HUB_FLEET_UPDATE_CAPABILITY);
  expect(capabilities.length).toBeGreaterThan(16);
  const frame={v:1 as const,type:"welcome" as const,requestId:randomUUID(),linkEpoch:1,
    payload:{selectedVersion:1 as const,hubId:randomUUID(),fleetId:randomUUID(),linkEpoch:1,revocationVersion:1,capabilities}};
  expect(()=>protocol.encodeServerFrame(frame)).not.toThrow();
  expect(protocol.parseServerFrame(protocol.encodeServerFrame(frame))).toEqual(frame);
});
it("M3949 an old-shape member keeps its 16-name welcome guard",()=>{
  const capabilities=hubWelcomeCapabilities(hubFull,protocol.HUB_OPTIONAL_CAPABILITIES);
  expect(capabilities).not.toContain(HUB_NO_REPLY_RECEIPT_CAPABILITY);
  expect(capabilities).not.toContain(protocol.HUB_FLEET_UPDATE_CAPABILITY);
  expect(capabilities.length).toBeLessThanOrEqual(16);
  const frame={v:1 as const,type:"welcome" as const,requestId:randomUUID(),linkEpoch:1,
    payload:{selectedVersion:1 as const,hubId:randomUUID(),fleetId:randomUUID(),linkEpoch:1,revocationVersion:1,capabilities}};
  expect(()=>protocol.encodeServerFrame(frame)).not.toThrow();
  expect(()=>protocol.encodeServerFrame({...frame,payload:{...frame.payload,capabilities:Array.from({length:17},(_,i)=>`legacy-feature-${i}`)}})).toThrow();
});

it("the production Hub offer is over 32 names (the case this pins)", () => {
  expect(hubFull.length).toBeGreaterThan(protocol.HUB_WELCOME_MAX);
});

it.each([["a fixed member", memberFull], ["a 2.4.0-beta.31 member", memberBeta31]])("%s gets question close from a full Hub on its first hello", async (_label, member) => {
  const sizes = helloSizes();
  const r = await hubRig({ serverCapabilities: hubFull, clientCapabilities: member }); rigs.push(r); await r.pair();
  const c = r.client(); await c.value.start();
  expect(sizes).toHaveLength(1);                                   // no legacy fallback
  for (const cap of [HUB_QUESTION_CLOSE_CAPABILITY, protocol.HUB_FLEET_UPDATE_CAPABILITY, protocol.HUB_ASKER_NAME_CAPABILITY, HUB_DIRECT_POST_CAPABILITY])
    expect(c.state.link!.features.has(cap)).toBe(true);
});

it("keeps an older member's welcome at 32 names and gives a fixed member all of them", () => {
  expect(hubWelcomeCapabilities(hubFull, memberBeta31)).toHaveLength(protocol.HUB_WELCOME_MAX);
  expect(hubWelcomeCapabilities(hubFull, memberBeta31)).toEqual(hubFull.filter(c=>c!==HUB_ROOM_CANNOT_ANSWER_CAPABILITY&&c!==HUB_NO_REPLY_RECEIPT_CAPABILITY&&c!==HUB_ROOM_FILE_COUNT_CAPABILITY&&c!==HUB_ROOM_REPLIED_FILES_CAPABILITY&&c!==HUB_ROOM_POST_FILES_CAPABILITY&&c!==HUB_QUESTION_WITHDRAW_CAPABILITY).slice(0, protocol.HUB_WELCOME_MAX));
  expect(hubWelcomeCapabilities(hubFull, memberFull)).toEqual(hubFull);
  expect(hubFull.length).toBeLessThanOrEqual(protocol.HUB_WELCOME_WIDE_MAX);
  // S-678: the end "can take no question" takes no slot of an older member's 32.
  expect(hubWelcomeCapabilities(hubFull, memberBeta31)).not.toContain(HUB_ROOM_CANNOT_ANSWER_CAPABILITY);
  expect(hubWelcomeCapabilities(hubFull, memberFull)).toContain(HUB_ROOM_CANNOT_ANSWER_CAPABILITY);
});

it("a fixed member reads a welcome of more than 32 names", async () => {
  const r = await hubRig({ serverCapabilities: hubFull, clientCapabilities: memberFull }); rigs.push(r); await r.pair();
  const c = r.client(); await c.value.start();
  expect(c.state.link!.features.has(HUB_ROOM_HISTORY_CAPABILITY)).toBe(true);   // the 33rd name
});

it("after a legacy fallback, the next connection once the link drops offers the full list again", async () => {
  const original = protocol.parseMemberFrame, sizes: number[] = []; let refuse = true;
  vi.spyOn(protocol, "parseMemberFrame").mockImplementation(input => {
    const f = original(input);
    if (f.type === "hello") { sizes.push(f.payload.capabilities.length); if (refuse && f.payload.capabilities.length > 16) throw new Error("older Hub"); }
    return f;
  });
  const r = await hubRig({ serverCapabilities: hubFull, clientCapabilities: memberFull }); rigs.push(r); await r.pair();
  const c = r.client(); await c.value.start();
  expect(c.state.link!.features.has(HUB_QUESTION_CLOSE_CAPABILITY)).toBe(false);
  expect(c.state.link!.features.has(HUB_NO_REPLY_RECEIPT_CAPABILITY)).toBe(false);
  expect(sizes).toEqual([memberFull.length + protocol.HUB_CAPABILITIES.length, 16]);   // the legacy offer still fits an older Hub
  refuse = false;                                                   // the Hub is updated and restarts
  const first = c.state.link!;
  // An outage, not a replacement: the Hub side of the link ends the way a Hub restart ends it.
  (r.server as unknown as { connections: Map<string, { link: { end(): void } }> }).connections.get(first.profile.fleetId)!.link.end();
  await vi.waitFor(() => { expect(c.state.link).not.toBe(first); expect(c.state.link?.current()).toBe(true); }, { timeout: 15_000, interval: 50 });
  expect(sizes.at(-1)).toBe(memberFull.length + protocol.HUB_CAPABILITIES.length);
  expect(c.state.link!.features.has(HUB_QUESTION_CLOSE_CAPABILITY)).toBe(true);
}, 30_000);
