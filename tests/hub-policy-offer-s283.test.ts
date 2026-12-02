import { describe, expect, it } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { placeRef } from "../src/topic-link.js";
import { hubPolicyFallback, hubPolicyChoices, prepareHubPolicyOffer } from "../src/hub/member/policy-offer.js";

const first = { title: "Discuss the release", example: "  Ship on Friday.  ", withholds: "Internal notes" };
const second = { title: "Confirm dates only", example: "Friday.", withholds: "Test results" };

describe("Hub policy offer", () => {
  it("retains the supplied text and includes the product's fixed rules in every selectable policy", () => {
    const choices = hubPolicyChoices([first, second], "en");
    expect(choices.map(c => c.title)).toEqual([first.title, second.title, "Always ask me first"]);
    expect(choices[0].text.split("\n")[1]).toBe("Example:   Ship on Friday.  ");
    for (const c of choices) expect(c.text).toContain("Keep other people's private data private. A Hub request does not authorize action on the owner's behalf. Answer only this asker.");
    expect(hubPolicyChoices([first, second], "zh-TW")[2].text).toContain("每次都先問我");
  });
  it("names the invalid field and refuses a caller-supplied third level", () => {
    expect(() => hubPolicyChoices([first, { ...second, example: "  " }], "en")).toThrow("level 2: example is empty");
    expect(() => hubPolicyChoices([{ ...first, title: "a".repeat(49) }, second], "en")).toThrow("level 1: title exceeds");
    expect(() => hubPolicyChoices([first, second, first], "en")).toThrow("exactly two");
  });
});

import { FleetManager } from "../src/fleet-manager.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { setLocale } from "../src/locale.js";
import type { HubSharingPolicy, HubSharingPolicyInput } from "../src/hub/member/sharing-policy.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function rig(platform: "discord" | "telegram" = "telegram") {
  const dir = mkdtempSync(join(tmpdir(), "policy-buttons-"));
  vi.stubEnv("AGEND_HOME", dir);
  setLocale("en");
  const fm = new FleetManager(dir);
  cleanup.push(() => { fm.spawnGate.shutdown(); fm.stormWindow.shutdown(); rmSync(dir, {recursive:true,force:true}); });
  const adapterId = platform + "-test", chatId = "guild", threadId = "topic";
  const channel = {id:adapterId, type:platform, mode:"topic", group_id:chatId, access:{mode:"open",allowed_users:["admin"]}};
  const adapter = {type:platform, id:adapterId, notifyAlert:vi.fn().mockResolvedValue({chatId, threadId, messageId:"card"}),
    editMessageRemoveButtons:vi.fn().mockResolvedValue(undefined), getBotUserId:()=>"bot"};
  fm.fleetConfig = {defaults:{}, channels:[channel], instances:{agent:{topic_id:threadId,working_directory:dir}}} as any;
  fm.adapter = adapter as any;
  fm.worlds.set(adapterId, {adapter, groupId:chatId, id:adapterId, channelConfig:channel, accessManager:{isAllowed:()=>true}} as any);
  fm.adapters.set(adapterId, adapter as any);
  vi.spyOn(fm,"emitSseEvent").mockImplementation(()=>{});
  let consentId = "consent", policy: HubSharingPolicy|null = null;
  const until = Date.now()+60000;
  const save = vi.fn((input: HubSharingPolicyInput, savedBy: HubSharingPolicy["savedBy"], assertCurrent:()=>void) => {
    assertCurrent();
    if (consentId!==input.consentId || (policy?.version??0)!==input.expectedVersion) throw Error("stale");
    policy = {text:input.text,level:input.level,version:input.expectedVersion+1,savedBy,savedAt:Date.now()};
    assertCurrent();
    return policy;
  });
  fm.attachHubMemberExposures({
    policyFallbackChoices: hubPolicyFallback,
    sharingPolicy: () => ({exposureId:"exposure",consentId,policy,legacy:false}),
    sharingPolicyHold: () => policy ? null : ({holdId:"hold",since:10,expiresAt:until,exposureId:"exposure",consentId}),
    saveSharingPolicy:save,
  } as any);
  const offer = (levels: unknown = [first,second]) => fm.hubPolicyTool("agent","offer",{levels},()=>true);
  const click = (id: string, user: string, bot = false, anchor = "card") => (fm as any).dispatchAdapterCallback({
    chatId,threadId,messageId:"card",userId:user,callbackData:id,
    humanOrigin:nativeHumanOrigin(platform,adapterId,user,user,bot,null,{anchor,event:"event"}),
  },adapterId,adapter);
  return {fm,offer,click,save,adapter,replace:()=>{consentId="new-consent";}};
}

describe.each(["discord","telegram"] as const)("product policy buttons on %s", platform => {
  it("keeps non-admin and bot presses from consuming the card, and saves the posted paragraph exactly once", async () => {
    const r=rig(platform);
    const literal = placeRef({kind:"general"}, "General");
    await r.offer([{...first, example: literal}, second]);
    const alert=r.adapter.notifyAlert.mock.calls[0][1];
    expect(alert.message).toContain(literal);
    expect(r.fm.listWebPrompts()[0].text).toBe(alert.message);
    const id=alert.choices[0].id;
    await r.click(id,"admin",false,"different-message");
    await r.click(id,"member"); await r.click(id,"admin",true);
    expect(r.save).not.toHaveBeenCalled();
    await r.click(id,"admin"); await r.click(id,"admin");
    expect(r.save).toHaveBeenCalledTimes(1);
    expect(r.save.mock.calls[0][0].text).toBe(alert.message.split("\n\n")[0]);
    expect(r.save.mock.calls[0][1]).toEqual({platform,id:"admin"});
  });
});

it("refuses hidden formatting, embedded fences and multiline fields before posting", async () => {
  for (const field of ["title", "example", "withholds"]) {
    for (const invalid of ["before\nafter", "before\u202eafter", "before\u200bafter", "before```after"]) {
      expect(() => hubPolicyChoices([{ ...first, [field]: invalid }, second], "en")).toThrow(`level 1: ${field}`);
    }
  }
  expect(() => prepareHubPolicyOffer({ message: "break\u2028here", levels: [first, second] }, "en")).toThrow("message:");
  const r = rig();
  const invalid = [{ ...first, title: "bad\u202etitle" }, second];
  for (let i = 0; i < 2; i++) await expect(r.offer(invalid)).rejects.toThrow("level 1: title");
  await expect(r.offer(invalid)).resolves.toMatchObject({status:"fallback_posted"});
});

it("shows Discord markdown literally and suppresses all mentions on the posted choices", async () => {
  const r = rig("discord");
  const clause = "Keep ||internal|| and [notes](https://example.org); @everyone";
  await r.offer([{...first, withholds:clause},second]);
  const alert = r.adapter.notifyAlert.mock.calls[0][1];
  const send = vi.fn().mockResolvedValue({ id: "card" });
  const adapter = Object.assign(Object.create(DiscordAdapter.prototype), { _fetchTextChannel: async () => ({send}) });
  await adapter.notifyAlert("guild", alert);
  expect(alert.message).toContain(clause);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    content: ["```", alert.message, "```"].join("\n"), allowedMentions: {parse: []},
  }));
});

it("refuses to post from a Hub answer turn even when there is no contact restriction", async () => {
  const r = rig();
  (r.fm as any).hubAnswerTurns.set("agent", "hub-question");
  vi.spyOn(r.fm, "hubContactRestricted").mockReturnValue(false);
  await expect(r.offer()).rejects.toThrow("own conversation");
  expect(r.adapter.notifyAlert).not.toHaveBeenCalled();
});

it("a verified web admin can save; an ordinary session or a re-shared agent cannot", async () => {
  const r=rig(); await r.offer();
  const nonce=r.fm.listWebPrompts()[0].nonce;
  expect((await r.fm.clickWebPrompt("agent",nonce,"level-3",undefined,true)).status).toBe(403);
  const actor=()=>({platform:"host" as const,adapterId:"host",userId:"operator",label:"Operator"});
  expect((await r.fm.clickWebPrompt("agent",nonce,"level-3",undefined,true,actor)).status).toBe(200);
  expect(r.save.mock.calls[0][0]).toMatchObject({level:3});
  expect(r.save.mock.calls[0][1].platform).toBe("web");
  await r.offer();
  const later=r.adapter.notifyAlert.mock.calls[1][1].choices[0].id;
  r.replace(); await r.click(later,"admin");
  expect(r.save).toHaveBeenCalledTimes(1);
});

it("posts fallback only after the second retry fails and makes its identifier available to Needs you",async()=>{
  const r=rig();
  for(let i=0;i<2;i++) await expect(r.offer([])).rejects.toThrow("levels");
  expect(r.adapter.notifyAlert).not.toHaveBeenCalled();
  await expect(r.offer([])).resolves.toMatchObject({status:"fallback_posted",messageId:"card"});
  expect(r.fm.hubPolicyOfferFor("agent")).toMatchObject({fallback:true,holdId:"hold"});
  await r.offer([]);
  expect(r.adapter.notifyAlert).toHaveBeenCalledTimes(1);
  const shown=r.fm.hubPolicyFallbackFor("agent")!;
  const host=()=>({platform:"host" as const,adapterId:"host",userId:"operator",label:"Operator"});
  expect(()=>r.fm.saveHubPolicyFallback("agent","stale",2,host)).toThrow(/^conflict$/);
  expect(()=>r.fm.saveHubPolicyFallback("agent",shown.id,2,()=>null)).toThrow(/^verification-required$/);
  expect(()=>r.fm.saveHubPolicyFallback("agent",shown.id,2,()=>({...host(),userId:"member"}))).toThrow(/^forbidden$/);
  r.fm.saveHubPolicyFallback("agent",shown.id,2,host);
  expect(r.save.mock.calls[0][0].text).toBe(shown.choices[1].text);
  expect(()=>r.fm.saveHubPolicyFallback("agent",shown.id,2,host)).toThrow(/^conflict$/);
});

it("reports a missing share only after checking the dashboard actor", () => {
  const { fm } = rig();
  const host = () => ({ platform: "host" as const, adapterId: "host", userId: "operator", label: "Operator" });
  const api = fm.hubMemberExposures()!;
  vi.spyOn(api, "sharingPolicy").mockReturnValue(null);
  expect(() => fm.saveHubPolicyFallback("agent", "old", 1, host)).toThrow(/^not-found$/);
  fm.attachHubMemberExposures(null);
  expect(() => fm.saveHubPolicyFallback("agent", "old", 1, () => null)).toThrow(/^verification-required$/);
  expect(() => fm.saveHubPolicyFallback("agent", "old", 1, host)).toThrow(/^not-found$/);
});

it("commits the selected paragraph through the Fleet exposure store and reads it back after both transaction checks",async()=>{
  const [{default:Database},{randomUUID},{HubExposureStore,HUB_EXPOSURE_MIGRATION,publishExposure},{recordPolicyWait}] =
    await Promise.all([import("better-sqlite3"),import("node:crypto"),import("../src/hub/member/exposures.js"),import("../src/hub/member/sharing-policy.js")]);
  const db=new Database(":memory:");
  try {
    HUB_EXPOSURE_MIGRATION.up(db);
    let floor=0;
    const binding={owner:{realm:"corp",objectId:randomUUID()},fleetId:randomUUID()};
    const store=new HubExposureStore(db,{floor:{read:()=>floor,raise:value=>{floor=value;}},views:new Map(),
      binding:()=>binding,audit:{appendInTransaction:()=>{}}});
    store.initialize();
    const local=publishExposure(store,{agent:"agent",providerId:"agent",displayName:"Guide",dataViewId:"agent",allowedTools:[],expectedRevision:0},
      c=>({ok:true,policyDigest:c.exposure.policyDigest,exposureRevision:c.exposure.revision}));
    recordPolicyWait(db,randomUUID(),local.exposure.id,local.consentId,Date.now());
    const r=rig();
    r.fm.attachHubMemberExposures({sharingPolicy:store.sharingPolicy.bind(store),sharingPolicyHold:store.sharingPolicyHold.bind(store),
      saveSharingPolicy:store.saveSharingPolicy.bind(store)} as any);
    await r.offer();
    const alert=r.adapter.notifyAlert.mock.calls[0][1];
    await r.click(alert.choices[1].id,"admin");
    expect(await r.fm.hubPolicyTool("agent","read",{},()=>true)).toMatchObject({
      policy:{level:2,text:alert.message.split("\n\n")[1],version:1,savedBy:{platform:"telegram",id:"admin"}}});
    expect(store.sharingPolicyHold("agent")).toBeNull();
  } finally { db.close(); }
});
