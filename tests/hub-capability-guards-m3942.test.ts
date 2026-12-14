// M-3942 (Fable's #4620 follow-ups): the welcome trim keeps a protected set, both capability lists fail at mount when
// they outgrow what the other side reads, and a link running on the legacy offer says so once.
import { HUB_QUESTION_WITHDRAW_CAPABILITY } from "../src/hub/question-withdraw-model.js";
import { afterEach, expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import * as protocol from "../src/hub/protocol.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { memberLinkCapabilities } from "../src/hub/compose/member.js";
import { HubServer, HUB_WELCOME_PROTECTED, assertHubLinkCapabilities, hubWelcomeCapabilities } from "../src/hub/server.js";
import { HubMemberClient } from "../src/hub/client.js";
import { HUB_QUESTION_CLOSE_CAPABILITY } from "../src/hub/question-close-model.js";
import { HUB_DIRECT_POST_CAPABILITY } from "../src/hub/direct-posts-model.js";
import { HUB_ROOM_ASKER_IDENTITY_CAPABILITY } from "../src/hub/room-asker-identity-model.js";
import { HUB_ROOM_CONTEXT_CAPABILITY } from "../src/hub/room-context-model.js";
import { HUB_ROOM_BRIEF_CAPABILITY } from "../src/hub/room-brief-model.js";
import { HUB_ROOM_MEMBERS_CAPABILITY } from "../src/hub/room-members-model.js";
import { HUB_ROOM_HISTORY_CAPABILITY } from "../src/hub/room-history-model.js";
import { HUB_ROOM_ANSWER_STATUS_CAPABILITY } from "../src/hub/room-answer-status-model.js";
import { HUB_ROOM_REACT_ACK_CAPABILITY } from "../src/hub/room-react-ack-model.js";
import { HUB_NO_REPLY_RECEIPT_CAPABILITY } from "../src/hub/receipt-reason.js";

const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });

const hubFull = hubLinkCapabilities({ roomAskerIdentityV1: true, memberConnected: () => {}, memberReady: () => {}, agentIntroV1: true,
  agentPicturesV1: true, agentCharactersV1: true,
  features: ["fleet-update-v1", "room-ask-v1", "room-post-v1", "personal-agents-v1", HUB_DIRECT_POST_CAPABILITY, HUB_ROOM_CONTEXT_CAPABILITY, HUB_ROOM_BRIEF_CAPABILITY,
    HUB_ROOM_MEMBERS_CAPABILITY, HUB_ROOM_HISTORY_CAPABILITY, HUB_ROOM_ANSWER_STATUS_CAPABILITY, HUB_ROOM_REACT_ACK_CAPABILITY] });
// M-4399: today's Fleet can stop a withdrawn Hub turn (question-withdraw-v1); a 2.4.0-beta.31 member could not.
const memberFull = memberLinkCapabilities({ updates: true, askerIdentity: true, roomAsk: true, roomPost: true, withdraw: true });
const memberBeta31 = memberFull.filter(c => c !== protocol.HUB_WELCOME_WIDE_CAPABILITY && c !== HUB_QUESTION_WITHDRAW_CAPABILITY && c !== HUB_NO_REPLY_RECEIPT_CAPABILITY);
// What a beta.31 member can be given: it never offers the no-reply receipt marker (M-3949), so the Hub never echoes it.
const protectedBeta31 = HUB_WELCOME_PROTECTED.filter(c => c !== HUB_NO_REPLY_RECEIPT_CAPABILITY);

it("names the attribution and owner-control features as protected", () => {
  expect([...HUB_WELCOME_PROTECTED].sort()).toEqual([HUB_ROOM_ASKER_IDENTITY_CAPABILITY, protocol.HUB_ROOM_ASK_CAPABILITY, "welcome-caps-v1",
    HUB_QUESTION_CLOSE_CAPABILITY, protocol.HUB_FLEET_UPDATE_CAPABILITY, protocol.HUB_ASKER_NAME_CAPABILITY, HUB_DIRECT_POST_CAPABILITY, HUB_NO_REPLY_RECEIPT_CAPABILITY].sort());
});

it("keeps every protected name in an older member's 32-name welcome from the production Hub", () => {
  const welcome = hubWelcomeCapabilities(hubFull, memberBeta31);
  expect(welcome).toHaveLength(protocol.HUB_WELCOME_MAX);
  for (const c of protectedBeta31) expect(welcome).toContain(c);
  for (const c of HUB_WELCOME_PROTECTED) expect(hubWelcomeCapabilities(hubFull, memberFull)).toContain(c);
});

it("trims unprotected names first, even when the protected ones sit at the tail", () => {
  // A future Hub list where the protected names come last: positional trimming would have dropped them all.
  const filler = Array.from({ length: 40 }, (_, i) => `future-${i}-v1`);
  const configured = [...filler, ...HUB_WELCOME_PROTECTED];
  const member = [...memberBeta31, ...filler];
  const welcome = hubWelcomeCapabilities(configured, member);
  expect(welcome).toHaveLength(protocol.HUB_WELCOME_MAX);
  expect(welcome).toEqual([...filler.slice(0, protocol.HUB_WELCOME_MAX - protectedBeta31.length), ...protectedBeta31]);   // order kept
  const wide = hubWelcomeCapabilities([...filler, ...filler.map(f => `${f}-b`), ...HUB_WELCOME_PROTECTED], [...memberFull, ...filler]);
  expect(wide).toHaveLength(protocol.HUB_WELCOME_WIDE_MAX);
  for (const c of HUB_WELCOME_PROTECTED) expect(wide).toContain(c);
  expect(hubWelcomeCapabilities(hubFull, memberFull)).toEqual(hubFull);   // under the cap: untouched
  // M-3949's no-reply receipt marker at the tail of a list over 64 names stays for a member that offered it.
  const tail = hubWelcomeCapabilities([...filler, ...filler.map(f => `${f}-b`), HUB_NO_REPLY_RECEIPT_CAPABILITY], [...memberFull, ...filler]);
  expect(tail).toHaveLength(protocol.HUB_WELCOME_WIDE_MAX);
  expect(tail.at(-1)).toBe(HUB_NO_REPLY_RECEIPT_CAPABILITY);
});

it("keeps asker identity's prerequisites: room asks at the tail survive the trim with it (Fable #4627)", () => {
  const filler = Array.from({ length: 40 }, (_, i) => `future-${i}-v1`);
  const rest = HUB_WELCOME_PROTECTED.filter(c => c !== protocol.HUB_ROOM_ASK_CAPABILITY && c !== "welcome-caps-v1");
  const welcome = hubWelcomeCapabilities([...rest, ...filler, "welcome-caps-v1", protocol.HUB_ROOM_ASK_CAPABILITY], [...memberBeta31, ...filler]);
  expect(welcome).toHaveLength(protocol.HUB_WELCOME_MAX);
  for (const c of [HUB_ROOM_ASKER_IDENTITY_CAPABILITY, protocol.HUB_ROOM_ASK_CAPABILITY, "welcome-caps-v1"]) expect(welcome).toContain(c);
});

it("refuses a Hub list over 64 names at mount", () => {
  expect(hubFull.length).toBeLessThanOrEqual(protocol.HUB_WELCOME_WIDE_MAX);
  expect(() => assertHubLinkCapabilities(hubFull)).not.toThrow();
  const over = Array.from({ length: protocol.HUB_WELCOME_WIDE_MAX + 1 }, (_, i) => `n-${i}-v1`);
  expect(() => assertHubLinkCapabilities(over.slice(0, protocol.HUB_WELCOME_WIDE_MAX))).not.toThrow();
  expect(() => assertHubLinkCapabilities(over)).toThrow(/65 names/);
  expect(() => new HubServer({ capabilities: over } as unknown as ConstructorParameters<typeof HubServer>[0])).toThrow(/65 names/);
});

it("refuses a member hello over 32 names at mount", () => {
  expect(protocol.HUB_CAPABILITIES.length + memberFull.length).toBeLessThanOrEqual(protocol.HUB_HELLO_MAX);
  const room = protocol.HUB_HELLO_MAX - protocol.HUB_CAPABILITIES.length;
  const names = Array.from({ length: room + 1 }, (_, i) => `n-${i}-v1`);
  const make = (capabilities: string[]) => new HubMemberClient({ capabilities } as unknown as ConstructorParameters<typeof HubMemberClient>[0]);
  expect(() => make(names.slice(0, room))).not.toThrow();
  expect(() => make(names)).toThrow(/33 names/);
});

it("logs a link that runs on the legacy offer once, and a full link not at all", async () => {
  const original = protocol.parseMemberFrame; let refuse = true;
  vi.spyOn(protocol, "parseMemberFrame").mockImplementation(input => {
    const f = original(input);
    if (refuse && f.type === "hello" && f.payload.capabilities.length > 16) throw new Error("older Hub");
    return f;
  });
  const log = vi.fn();
  const r = await hubRig({ serverCapabilities: hubFull, clientCapabilities: memberFull, clientLog: log }); rigs.push(r); await r.pair();
  const c = r.client(); await c.value.start();
  const legacy = () => log.mock.calls.filter(([, message]) => message === "Hub link is on a legacy capability offer");
  expect(legacy()).toEqual([["warn", "Hub link is on a legacy capability offer", { phase: "legacy-link" }]]);
  refuse = false;
  const first = c.state.link!;
  (r.server as unknown as { connections: Map<string, { link: { end(): void } }> }).connections.get(first.profile.fleetId)!.link.end();
  await vi.waitFor(() => { expect(c.state.link).not.toBe(first); expect(c.state.link?.current()).toBe(true); }, { timeout: 15_000, interval: 50 });
  expect(c.state.link!.features.has(HUB_QUESTION_CLOSE_CAPABILITY)).toBe(true);
  expect(legacy()).toHaveLength(1);   // the full link adds none
}, 30_000);
