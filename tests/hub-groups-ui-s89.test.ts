/**
 * #3298 S-89: the Hub's signed-in welcome, Administration → Group permissions and their discovery entries, on a fake Hub client
 * shaped by the agreed contract (M-2624; admin-dto.ts #3356). The pages only present the server's answers: the group comes from the
 * server's resolve, the effect from its preview, Save sends that preview's digest (one click, no dialog), Resume one exact row.
 * Gating: nothing of this shows unless the session says "group-policy-v1" AND this tab's client has the calls.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const g = globalThis as any;
let client: any, welcome: any, editor: any, panel: any, section: any, confirmUi: any;
const mounted: AppPage[] = [];
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
const ID1 = "0f1e2d3c-4b5a-4968-8776-655443322110", ID2 = "1f1e2d3c-4b5a-4968-8776-655443322111";
const DN1 = "CN=Hub-Members,OU=Groups,DC=example,DC=test", DN2 = "CN=Hub-Owners,OU=Groups,DC=example,DC=test";
const POLICY = { realm: "corp", generation: "gen-1", revision: 4, state: "enabled", groups: [{ group: { realm: "corp", objectId: ID1 }, dn: DN1, allow: ["ask_agents"], maxFleets: 0 }], denies: [] };

beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19290/ui/hub", storage: { agend_tour_done: "1", agend_lang: "en" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  await import("/assets/app-store.js");
  client = await import("/ui/js/hub-client.js");
  welcome = await import("/ui/js/hub-welcome.js");
  confirmUi = await import("/assets/ui-confirm.js");
  editor = await import("/ui/js/hub-group-policy.js");
  panel = await import("/ui/js/panel-hub.js");
  section = await import("/ui/js/settings-hub-section.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0).reverse()) { await p.unmount(); p.restore(); } client.setHubClient(null); panel.resetHubSession(); });   // the last page first: each restores what it found
afterAll(() => { client.setHubClient(null); });

function fake(over: Record<string, any> = {}) {
  const calls: Array<[string, ...any[]]> = [];
  const rec = (name: string, answer: (...a: any[]) => any) => vi.fn(async (...a: any[]) => { calls.push([name, ...a]); return answer(...a); });
  return { calls, c: {
    stub: false, web: true, groupPolicyV1: true, onSignedOut: () => () => {},
    session: rec("session", () => ({ ok: true, signedIn: true, displayName: "Ada Admin", login: "ada", admin: true, csrf: "x", features: ["group-policy-v1"] })),
    rooms: rec("rooms", () => ({ ok: true, rooms: [] })), catalog: rec("catalog", () => ({ ok: true, askable: [] })),
    adminOverview: rec("adminOverview", () => ({ ok: true, fleets: [], pairings: [] })),
    welcome: rec("welcome", () => ({ ok: true, v: 1, mode: "enabled", chat: { state: "deny", reason: "no-group" }, publish: { state: "deny", reason: "no-group" }, connect: { state: "deny", reason: "no-group", maxFleets: 0, fleets: [] } })),
    groupPolicy: rec("groupPolicy", () => ({ ok: true, groupPolicyV1: true, supported: true, binding: "ready", policy: POLICY, paused: [] })),
    resolveGroup: rec("resolveGroup", () => ({ ok: true, realm: "corp", objectId: ID2, dn: DN2 })),
    previewGroupPolicy: rec("previewGroupPolicy", () => ({ ok: true, previewDigest: "d".repeat(64), expiresAt: Date.now() + 60_000, policyRevision: 4, authorizationVersion: 9,
      impact: { losingActions: [], losingPublication: [], grandfathered: [], suspendedOnSave: [], adminLosesChat: false } })),
    saveGroupPolicy: rec("saveGroupPolicy", () => ({ ok: true, policyRevision: 5, state: "enabled" })),
    resumeGroupResource: rec("resumeGroupResource", () => ({ ok: true, state: "active" })),
    ...over,
  } };
}
async function mountWith(c: any, node: any, url = "http://127.0.0.1:19290/ui/hub") {
  client.setHubClient(c);
  const pg = page({ url, storage: { agend_tour_done: "1", agend_lang: "en" } }); mounted.push(pg);
  await pg.mount(node); await settle(20);
  return pg;
}
const text = (el: any) => (el?.textContent || "").replace(/\s+/g, " ").trim();

// M-3190 (Argon's chat-first review): the welcome's two cards became 我的 Agent → 「我的 Fleet」 (MyFleetsCard) and the chat
// launcher's frame (ChatLauncherFrame: a note when chatting isn't available now, the administrator's "Hub ready" line, the Fleet line).
const W = (over: Record<string, any> = {}) => ({ ok: true, v: 1, mode: "enabled", chat: { state: "allow" }, publish: { state: "allow" }, connect: { state: "allow", maxFleets: 2, fleets: [] }, ...over });
describe("the welcome's projection: 我的 Fleet and the launcher's frame, shaped by what the person may do now", () => {
  it.each([3, 0, undefined])("says busy and retries after the advertised delay (%s)", async (retryAfter) => {
    const timers: Array<{ fn: () => void; ms: number }> = [], original = g.setTimeout;
    const spy = vi.spyOn(g, "setTimeout").mockImplementation((fn: any, ms: any, ...args: any[]) => {
      if (ms >= 1000) { timers.push({ fn, ms }); return 999; } return original(fn, ms, ...args);
    });
    let tries = 0;
    const f = fake({ welcome: vi.fn(async () => ++tries === 1 ? { ok: false, status: 429, code: "backpressure", retryAfter } : W()) });
    try {
      const pg = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
      expect(text(pg.root)).toContain("The Hub is busy. Retrying shortly");
      expect(text(pg.root)).not.toContain("The directory didn't answer");
      expect(timers.map(t => t.ms)).toEqual([retryAfter ? retryAfter * 1000 : 10_000]); expect(tries).toBe(1);
      const stale = timers.shift()!.fn; stale(); await settle(20);
      expect(tries).toBe(2); expect(text(pg.root.querySelector(".hub-my-fleets h3"))).toBe("My fleets 0 of 2");
      stale(); await settle(5); expect(tries).toBe(2);
    } finally { spy.mockRestore(); }
  });
  it("cancels a busy retry on unmount and ignores its queued callback", async () => {
    let captured!: () => void; const original = g.setTimeout;
    const timer = vi.spyOn(g, "setTimeout").mockImplementation((fn: any, ms: any, ...args: any[]) => {
      if (ms >= 1000) { captured = fn; return 999; } return original(fn, ms, ...args);
    });
    const cancelled = vi.spyOn(g, "clearTimeout"), f = fake({ welcome: vi.fn(async () => ({ ok: false, code: "backpressure", retryAfter: 3 })) });
    try {
      const pg = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
      expect(captured).toBeTypeOf("function");
      await pg.unmount(); mounted.splice(mounted.indexOf(pg), 1); pg.restore();
      expect(cancelled).toHaveBeenCalledWith(999); captured(); await settle(5); expect(f.c.welcome).toHaveBeenCalledOnce();
    } finally { timer.mockRestore(); cancelled.mockRestore(); }
  });
  it("no actions: the launcher says so ('Contact your Hub administrator'); 我的 Fleet says connecting isn't available", async () => {
    const f = fake(); const pg = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(text(pg.root.querySelector('[data-welcome="chat-off"]'))).toBe("Your permissions do not include Chat with agents. Contact your Hub administrator.");
    const card = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect(text(card.root.querySelector(".hub-my-fleets"))).toContain("Contact your Hub administrator.");
    expect(card.root.querySelector(".hub-pair-steps, .hub-pair-more")).toBe(null);
  });
  it("ask only: no note on the launcher; 我的 Fleet says fleet connection isn't included", async () => {
    const f = fake({ welcome: async () => W({ publish: { state: "deny", reason: "no-group" }, connect: { state: "deny", reason: "no-group", maxFleets: 0, fleets: [] } }) });
    const pg = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(pg.root.querySelector("[data-welcome]")).toBe(null);
    const card = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect(text(card.root.querySelector(".hub-my-fleets"))).toContain("Connecting a fleet is not included in your access.");
  });
  it("chatting not in this person's access: one note on the launcher, in their words", async () => {
    const f = fake({ welcome: async () => W({ chat: { state: "deny", reason: "person-denied" } }) });
    const pg = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(text(pg.root.querySelector('[data-welcome="chat-off"]'))).toBe("Your Hub administrator has excluded your account from this.");
  });
  it("no Fleet yet: 0 of 2, the connect hint and the steps shown (the pairing-code line for a person without quick pairing); the launcher's line asks", async () => {
    const f = fake({ welcome: async () => W() });
    const card = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect(text(card.root.querySelector(".hub-my-fleets h3"))).toBe("My fleets 0 of 2");
    expect(text(card.root.querySelector(".hub-pair-steps"))).toBe("Your Hub administrator connects fleets for you. Ask them for a pairing code.");
    expect(card.root.querySelector(".hub-pair-more")).toBe(null);
    expect(text(card.root.querySelector(".hub-my-fleets"))).not.toMatch(/automatic|instantly/i);          // no quick-pairing promise
    const frame = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(text(frame.root.querySelector('[data-welcome="fleets"]'))).toBe("Want to share agents from your own AgEnD? Connect a fleet in My agents →");
    expect(frame.root.querySelector('[data-welcome="fleets"] a').getAttribute("href")).toBe("/ui/hub/exposures");
  });
  it("with a Fleet: its row (normal text, its state) and the steps behind 「+ Connect another fleet」; the launcher's line names them", async () => {
    const f = fake({ welcome: async () => W({ connect: { state: "allow", maxFleets: 8, fleets: [{ id: "f1", label: "Alex", status: "active", generation: 1 }, { id: "f2", label: "My fleet", status: "active", generation: 2 }] } }) });
    const card = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect([...card.root.querySelectorAll(".hub-my-fleets .hub-row")].map((r: any) => [text(r.querySelector("strong")), text(r.querySelector(".tag"))])).toEqual([["Alex", "Active"], ["My fleet", "Active"]]);
    expect([card.root.querySelector(".hub-my-fleets code"), card.root.querySelector(".hub-pair-steps")]).toEqual([null, null]);   // names are not code; steps folded
    fire(card.root.querySelector(".hub-pair-more"), "click"); await settle(10);
    expect([card.root.querySelector(".hub-pair-more"), !!card.root.querySelector(".hub-pair-steps")]).toEqual([null, true]);
    const frame = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(text(frame.root.querySelector('[data-welcome="fleets"]'))).toBe("● 2 fleets connected (Alex, My fleet) · Manage in My agents →");
  });
  it("the launcher's Fleet line counts and names only the Fleets still connected — a revoked one is left out", async () => {
    const f = fake({ welcome: async () => W({ connect: { state: "allow", maxFleets: 8, fleets: [{ id: "f1", label: "Alex", status: "active" }, { id: "f2", label: "Old desk", status: "revoked" }, { id: "f3", label: "Lab", status: "suspended" }] } }) });
    const frame = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(text(frame.root.querySelector('[data-welcome="fleets"]'))).toBe("● 2 fleets connected (Alex, Lab) · Manage in My agents →");
  });
  it("revoke is in the row's ⋯ (quick pairing): it asks first; No sends nothing, Yes revokes that Fleet's generation and reads again", async () => {
    const fleets = [{ id: "f1", label: "Alex", status: "active", generation: 7 }];
    const revokeOwnFleet = vi.fn(async () => ({ ok: true }));
    const f = fake({ quickPairingV1: true, revokeOwnFleet, welcome: vi.fn(async () => W({ connect: { state: "allow", maxFleets: 8, fleets } })) });
    const card = await mountWith(f.c, h("div", null, h(welcome.MyFleetsCard, { quick: true }), h(confirmUi.ConfirmHost, {})));
    const prior = g.confirm; g.confirm = undefined;   // the app's own confirm dialog, not the page's
    try {
    expect(card.root.querySelector(".hub-my-fleets .btn-danger")).toBe(null);   // no inline red button
    const open = async () => { fire(card.root.querySelector(".hub-fleet-menu button"), "click"); await settle(10);
      fire([...card.document.querySelectorAll("[role=menuitem]")].find((x: any) => text(x) === "Revoke this fleet")!, "click"); await settle(10); };
    await open();
    expect(text(card.document.querySelector("dialog"))).toContain("Revoke Alex? It loses its Hub access at once.");
    fire([...card.document.querySelectorAll("dialog .btn")].find((b: any) => text(b) === "Cancel")!, "click"); await settle(10);
    expect(revokeOwnFleet).not.toHaveBeenCalled();
    await open(); fire(card.document.querySelector("[data-confirm=yes]")!, "click"); await settle(20);
    expect([revokeOwnFleet.mock.calls, f.c.welcome.mock.calls.length]).toEqual([[["f1", 7]], 2]);
    } finally { g.confirm = prior; }
  });
  it("at the fleet limit: the limit line instead of connecting more", async () => {
    const f = fake({ welcome: async () => W({ connect: { state: "allow", maxFleets: 1, fleets: [{ id: "f1", label: "Desk", status: "active" }] } }) });
    const pg = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect([!!pg.root.querySelector('[data-welcome="limit"]'), pg.root.querySelector(".hub-pair-more")]).toEqual([true, null]);
  });
  it("each fleet's state in words: paused and can't-be-checked are marked, never shown as active", async () => {
    const f = fake({ welcome: async () => W({ connect: { state: "allow", maxFleets: 4, fleets: [
      { id: "f1", label: "Desk", status: "active" }, { id: "f2", label: "Lab", status: "suspended" }, { id: "f3", label: "Old", status: "revoked" }, { id: "f4", label: "Far", status: "unknown" }] } }) });
    const pg = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    const tags = [...pg.root.querySelectorAll("[data-fleet-status]")].map((t: any) => [t.getAttribute("data-fleet-status"), text(t), t.getAttribute("class")]);
    expect(tags).toEqual([["active", "Active", "tag ok"], ["suspended", "Paused", "tag warn"], ["revoked", "Revoked", "tag"], ["unknown", "Can't be checked right now", "tag warn"]]);
  });
  it("the directory didn't answer: 'can't be checked right now' with Retry — never a cached yes", async () => {
    let n = 0;
    const f = fake({ welcome: async () => { n++; return W({ chat: { state: "unknown" }, publish: { state: "unknown" }, connect: { state: "unknown", maxFleets: 0, fleets: [] } }); } });
    const pg = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    fire(pg.root.querySelector('[data-welcome="unknown"] .btn'), "click"); await settle(20);
    expect(n).toBe(2);
    const card = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect(text(card.root.querySelector(".hub-my-fleets"))).toContain("The directory didn't answer, so this can't be checked right now.");
  });
  it("legacy (group permissions never enabled): today's behaviour — no launcher note or Fleet line; connect through the admin's pairing", async () => {
    const f = fake({ welcome: async () => W({ mode: "legacy", connect: { state: "deny", maxFleets: 0, fleets: [] } }) });
    const frame = await mountWith(f.c, h(welcome.ChatLauncherFrame, {}));
    expect(frame.root.querySelector("[data-welcome]")).toBe(null);
    const card = await mountWith(f.c, h(welcome.MyFleetsCard, {}));
    expect(text(card.root.querySelector(".hub-my-fleets"))).toContain("Your Hub administrator connects fleets for you.");
  });
  it("an administrator on a fresh Hub (no Fleet connected): the one-line 'Hub ready', dismissed for good; a person, or a Hub with a Fleet, never", async () => {
    const features = ["company-join-v1"];
    const fresh = await mountWith(fake().c, h(welcome.ChatLauncherFrame, { admin: true, features }));
    await settle(10);
    const line = fresh.root.querySelector('[data-welcome="ready"]');
    expect([text(line), line.querySelector("a").getAttribute("href")]).toEqual(["Your Hub is ready: create a join code to invite members → Open Administration", "/ui/hub/admin?view=people"]);
    fire(line.querySelector("button"), "click"); await settle(5);
    expect([fresh.root.querySelector('[data-welcome="ready"]'), g.localStorage.getItem("agend_hub_ready_dismissed")]).toEqual([null, "1"]);
    const person = await mountWith(fake().c, h(welcome.ChatLauncherFrame, { admin: false, features }));
    await settle(10); expect(person.root.querySelector('[data-welcome="ready"]')).toBe(null);
    const busy = fake({ adminOverview: async () => ({ ok: true, fleets: [{ id: "f", status: "active" }], pairings: [] }) });
    const used = await mountWith(busy.c, h(welcome.ChatLauncherFrame, { admin: true, features }));
    await settle(10); expect(used.root.querySelector('[data-welcome="ready"]')).toBe(null);
  });
});

describe("Administration → Group permissions", () => {
  it.each([3, 0, undefined])("shows busy and cancels its advertised retry on unmount (%s)", async retryAfter => {
    const timers: Array<{ fn: () => void; ms: number }> = [], original = g.setTimeout;
    const timer = vi.spyOn(g, "setTimeout").mockImplementation((fn: any, ms: any, ...args: any[]) => {
      if (ms >= 1000) { timers.push({ fn, ms }); return 999; } return original(fn, ms, ...args);
    });
    const cancelled = vi.spyOn(g, "clearTimeout");
    const f = fake({ groupPolicy: vi.fn(async () => ({ ok: false, code: "backpressure", retryAfter })) });
    try {
      const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
      expect(text(pg.root)).toContain("The Hub is busy. Retrying shortly"); expect(text(pg.root)).not.toContain("Couldn't save");
      expect(timers.map(t => t.ms)).toEqual([retryAfter ? retryAfter * 1000 : 10_000]);
      await pg.unmount(); mounted.splice(mounted.indexOf(pg), 1); pg.restore();
      expect(cancelled).toHaveBeenCalledWith(999); timers[0]!.fn(); await settle(5);
      expect(f.c.groupPolicy).toHaveBeenCalledOnce();
    } finally { timer.mockRestore(); cancelled.mockRestore(); }
  });

  it("add a group: the server resolves it; the server's preview is shown; Save sends that preview's digest, once, with no dialog", async () => {
    const f = fake(); const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-step-form input"));
    const input = pg.root.querySelector(".hub-step-form input"); input.value = DN2; fire(input, "input"); await settle(4);
    fire(pg.root.querySelector(".hub-step-form"), "submit"); await settle(20);
    expect(f.calls.filter(c => c[0] === "resolveGroup")).toEqual([["resolveGroup", DN2]]);
    const row = pg.root.querySelector(`[data-group="${ID2}"]`);
    expect(text(row)).toContain(DN2);
    // S-299 (leader Q1): a new entry starts with chat and connect, one Fleet (was chat only, #3298 decision 2).
    expect([...row.querySelectorAll("input[type=checkbox]")].map((b: any) => b.checked)).toEqual([true, false, true, false]);
    await until(() => pg.root.querySelector(".hub-groups-preview .btn-primary"), 400);
    const sent = f.calls.filter(c => c[0] === "previewGroupPolicy").at(-1)![1];
    expect(sent.groups.map((x: any) => [x.group.objectId, x.dn, x.allow, x.maxFleets])).toEqual([[ID1, DN1, ["ask_agents"], 0], [ID2, DN2, ["ask_agents", "pair_fleet"], 1]]);
    expect(sent.revision).toBe(4);
    expect(text(pg.root.querySelector(".hub-groups-preview"))).toContain("No one loses anything they can do now.");
    fire(pg.root.querySelector(".hub-groups-preview .btn-primary"), "click"); await settle(20);
    const saves = f.calls.filter(c => c[0] === "saveGroupPolicy");
    expect(saves).toHaveLength(1); expect(saves[0]![1]).toEqual(sent); expect(saves[0]![2]).toBe("d".repeat(64));
    expect(pg.document.querySelector("dialog, [role=dialog]")).toBe(null);
  });
  it("before the first save, Turn on is shown as pending — the card keeps saying Off until it is saved (Cairn #3372)", async () => {
    const f = fake({ groupPolicy: async () => ({ ok: true, groupPolicyV1: true, supported: true, binding: "ready", policy: { ...POLICY, state: "never-enabled" }, paused: [] }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-groups-state .btn"));
    const card = () => pg.root.querySelector(".hub-groups-state");
    expect(text(card().querySelector("h3"))).toBe("Off"); expect(card().querySelector("[data-pending]")).toBe(null);
    fire(card().querySelector(".btn"), "click"); await settle(20);
    expect(text(card().querySelector("h3"))).toBe("Off");
    expect(card().querySelector("[data-pending]").getAttribute("data-pending")).toBe("on");
    expect(text(card())).toContain("Not saved"); expect(text(card())).toContain("Turns on when you save.");
    expect(text(card().querySelector(".btn"))).toBe("Undo");
    fire(card().querySelector(".btn"), "click"); await settle(20);
    expect(card().querySelector("[data-pending]")).toBe(null); expect(text(card().querySelector(".btn"))).toBe("Turn on");
  });
  it("turning a saved policy off is pending too, and says what it pauses", async () => {
    const f = fake(); const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-groups-state .btn"));
    const card = () => pg.root.querySelector(".hub-groups-state");
    expect(text(card().querySelector("h3"))).toBe("On");
    fire(card().querySelector(".btn"), "click"); await settle(20);
    expect(text(card().querySelector("h3"))).toBe("On"); expect(card().querySelector("[data-pending]").getAttribute("data-pending")).toBe("off");
  });
  it("previews the nested-membership checkbox, retries an incomplete check and saves only the checked draft", async () => {
    const preview = vi.fn().mockResolvedValueOnce({ ok: false, code:"unknown" }).mockResolvedValueOnce({ ok:true,
      previewDigest:"a".repeat(64), impact:{ nestedMembership:{gained:[{personId:"corp/1",name:"Ada",login:"ada"}],lost:[]} } });
    const f = fake({previewGroupPolicy:preview});
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    const box = pg.root.querySelector(".hub-group-nested input");
    expect(box.checked).toBe(false); box.checked = true; fire(box, "change");
    await until(() => pg.root.querySelector(".hub-groups-preview button"),400);
    expect(text(pg.root.querySelector(".hub-groups-preview"))).toContain("Check again");
    expect(pg.root.querySelector(".hub-groups-preview .btn-primary")).toBeNull();
    fire(pg.root.querySelector(".hub-groups-preview button"),"click");
    await until(() => pg.root.querySelector(".hub-groups-preview .btn-primary"),400);
    expect(text(pg.root.querySelector(".hub-groups-preview"))).toContain("Gain access (1)");
    expect(text(pg.root.querySelector(".hub-groups-preview"))).toContain("Ada");
    expect(text(pg.root.querySelector(".hub-groups-preview"))).toContain("Lose access (0)");
    fire(pg.root.querySelector(".hub-groups-preview .btn-primary"),"click"); await settle(20);
    expect(f.c.saveGroupPolicy).toHaveBeenCalledWith(expect.objectContaining({groups:[expect.objectContaining({includeNested:true})]}),"a".repeat(64));
  });
  it("the preview's effects are listed, the admin losing chat included", async () => {
    const f = fake({ previewGroupPolicy: async () => ({ ok: true, previewDigest: "e".repeat(64), expiresAt: 1, policyRevision: 4, authorizationVersion: 1, impact: {
      losingActions: [{ personId: { realm: "corp", objectId: ID1 }, name: "Bo Wu", login: "bo" }], losingPublication: [{ personId: { realm: "corp", objectId: ID2 }, name: "Cy", login: null }],
      grandfathered: [{ kind: "exposure", id: "x1", revision: 2, label: "Sales", owner: { name: "Cy" } }], suspendedOnSave: [], adminLosesChat: true } }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(`[data-group="${ID1}"] input[type=checkbox]`));
    const box = pg.root.querySelectorAll(`[data-group="${ID1}"] input[type=checkbox]`)[1]; box.checked = true;
    fire(box, "change"); await until(() => pg.root.querySelector(".hub-groups-preview .btn-primary"), 400);
    const p = text(pg.root.querySelector(".hub-groups-preview"));
    for (const words of ["Bo Wu", "bo", "Cy", "Sales", "After saving, you won't be able to chat with agents", "After saving, can't share new or revised agents"]) expect(p, words).toContain(words);
  });
  it("a group the directory doesn't have: said in words, nothing added", async () => {
    const f = fake({ resolveGroup: async () => ({ ok: true, reason: "not-found" }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-step-form input"));
    const input = pg.root.querySelector(".hub-step-form input"); input.value = "CN=Nope,DC=example,DC=test"; fire(input, "input"); await settle(4);
    fire(pg.root.querySelector(".hub-step-form"), "submit"); await settle(20);
    expect(text(pg.root.querySelector(".hub-groups-list [role=alert]"))).toBe("No such group in the directory.");
    expect(pg.root.querySelectorAll(".hub-group-row")).toHaveLength(1);
  });
  it("a directory that can't do group permissions (non-AD): read-only, said plainly, nothing to add or save", async () => {
    const f = fake({ groupPolicy: async () => ({ ok: true, groupPolicyV1: true, supported: false, binding: "ready", policy: { ...POLICY, state: "never-enabled", groups: [] }, paused: [] }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    expect(pg.root.querySelector('[data-reason="unsupported"]')).not.toBe(null);
    expect(pg.root.querySelector(".hub-step-form")).toBe(null); expect(pg.root.querySelector(".hub-groups-state .btn")).toBe(null);
  });
  it("repair required: said, and never shown as an empty editable policy", async () => {
    const f = fake({ groupPolicy: async () => ({ ok: true, groupPolicyV1: true, supported: true, binding: "repair-required", policy: null, paused: [] }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    expect(pg.root.querySelector('[data-reason="repair"]')).not.toBe(null);
    expect(pg.root.querySelector(".hub-groups-list")).toBe(null); expect(pg.root.querySelector(".hub-step-form")).toBe(null);
  });
  it("before the Hub's enforcement is installed (no preview yet): no Save, said so", async () => {
    const f = fake({ previewGroupPolicy: async () => ({ ok: false, status: 404, code: "not-found" }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-groups-state .btn"));
    fire(pg.root.querySelector(".hub-groups-state .btn"), "click"); await until(() => !pg.root.querySelector(".hub-groups-preview [aria-busy]") && pg.root.querySelector(".hub-groups-preview"), 400);
    await settle(80);
    expect(text(pg.root.querySelector(".hub-groups-preview"))).toContain("becomes available once the Hub's enforcement is installed");
    expect(pg.root.querySelector(".hub-groups-preview .btn-primary")).toBe(null);
  });
  it("a preview the server no longer holds: Save is refused and the effect is checked again", async () => {
    const f = fake({ saveGroupPolicy: async () => ({ ok: false, status: 409, code: "stale-preview" }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-groups-state .btn"));
    fire(pg.root.querySelector(".hub-groups-state .btn"), "click"); await until(() => pg.root.querySelector(".hub-groups-preview .btn-primary"), 400);
    const before = f.calls.filter(c => c[0] === "previewGroupPolicy").length;
    fire(pg.root.querySelector(".hub-groups-preview .btn-primary"), "click");
    await until(() => f.calls.filter(c => c[0] === "previewGroupPolicy").length > before, 400);
    expect(f.calls.filter(c => c[0] === "previewGroupPolicy").length).toBeGreaterThan(before);
    expect(text(pg.root.querySelector(".hub-groups [role=alert]"))).toBe("Something changed since this was checked. Check again.");
  });
  it("Resume sends one exact paused row: its resource, the policy revision shown and its lifecycle revision", async () => {
    const row = { resource: { kind: "fleet", id: "fleet-7", revision: 3 }, lifecycleRevision: 2, label: "Desk", owner: { name: "Bo" } };
    const f = fake({ groupPolicy: async () => ({ ok: true, groupPolicyV1: true, supported: true, binding: "ready", policy: { ...POLICY, state: "suspended" }, paused: [row] }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    fire(pg.root.querySelector('[data-paused="fleet-7"] .btn'), "click"); await settle(20);
    expect(f.calls.filter(c => c[0] === "resumeGroupResource")).toEqual([["resumeGroupResource", row.resource, 4, 2]]);
  });
});

describe("discovery and gating", () => {
  it.each([true, undefined])("one normal Hub page keeps its own eligibility fan-out within four physical reads (snapshot %s)", async snapshot => {
    let release!: () => void; const held = new Promise<void>(r => { release = r; }); let active = 0, peak = 0;
    const read = async (value: any) => { active++; peak = Math.max(peak, active); try { await held; return value; } finally { active--; } };
    const f = fake({ quickPairingV1: true, pairingNoticeSnapshotV1: snapshot,
      session: async () => ({ ok: true, signedIn: true, displayName: "Bo", login: "bo", admin: false, csrf: "x", features: ["group-policy-v1", "quick-pairing-v1"] }),
      rooms: () => read({ ok: true, rooms: [] }), catalog: () => read({ ok: true, askable: [] }),
      welcome: () => read({ ok: true, v: 1, mode: "enabled", chat: { state: "allow" }, publish: { state: "deny" }, connect: { state: "deny", maxFleets: 0, fleets: [] } }),
      pairingNotices: () => read({ ok: true, notices: [] }), quickPairing: () => read({ ok: true, attempt: null }),
      subscribePairingNotices: (fn: (rows: any[]) => void) => { void read([]).then(fn); return () => {}; } });
    try {
      const pg = await mountWith(f.c, h(panel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
      await settle(30); expect(peak).toBeLessThanOrEqual(4);
      release(); await until(() => pg.root.querySelector('[data-launch="none-shared"]'));
      expect(text(pg.root)).toContain("No agent has been shared with you directly yet"); expect(peak).toBeLessThanOrEqual(4);
    } finally { release(); await settle(10); }
  });

  // S-297: the entry card is gone; Group permissions is Administration's Permissions tab, drawn on the same conditions.
  it("Administration shows the Permissions tab only with the session's mark and a client that has the calls", async () => {
    for (const [mark, clientHas, shown] of [[true, true, true], [false, true, false], [true, false, false]] as const) {
      const base = fake();
      const c = { ...base.c, ...(clientHas ? {} : { groupPolicyV1: undefined }),
        session: async () => ({ ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: true, csrf: "x", ...(mark ? { features: ["group-policy-v1"] } : {}) }) };
      const pg = await mountWith(c, h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } }), "http://127.0.0.1:19290/ui/hub/admin");
      await until(() => pg.root.querySelector(".hub-admin"), 200);
      await settle(40);
      expect(!!pg.root.querySelector('[data-entry="group-permissions"]'), `${mark}/${clientHas} no entry card`).toBe(false);
      expect(!!pg.root.querySelector('.hub-admin-tab[href="/ui/hub/admin?view=permissions"]'), `${mark}/${clientHas}`).toBe(shown);
      await pg.unmount(); mounted.splice(mounted.indexOf(pg), 1); pg.restore(); client.setHubClient(null); panel.resetHubSession();
    }
  });
  it("a new panel with an old cached client withholds the AD editor despite the server feature",async()=>{
    let checked=0;
    for(const [mark,clientHas,shown] of [[true,true,true],[false,true,false],[true,false,false]] as const){
      const base=fake(),read=vi.fn(async()=>({ok:true,epoch:0,bindPasswordSet:true,reauthentication:"recent",directory:{realm:"fictional",profile:"ad",url:"ldaps://directory.example.test:636",baseDn:"DC=example,DC=test",bindDn:"CN=Reader,DC=example,DC=test"}}));
      const c={...base.c,directoryEditorV1:clientHas?true:undefined,...(clientHas?{directorySettings:read}:{}),
        session:async()=>({ok:true,signedIn:true,displayName:"Avery",login:"avery",admin:true,csrf:"x",features:mark?["directory-editor-v1"]:[]})};
      const pg=await mountWith(c,h(panel.HubPanel,{route:{panel:"hub",tab:"admin"}}),"http://127.0.0.1:19290/ui/hub/admin?view=directory");
      await until(()=>pg.root.querySelector("#hub-directory-editor, .hub-admin"),200);await settle(15);
      expect(!!pg.root.querySelector("#hub-directory-editor"),`${mark}/${clientHas}`).toBe(shown);expect(read.mock.calls.length).toBe(shown?1:0);checked++;
      await pg.unmount();mounted.splice(mounted.indexOf(pg),1);pg.restore();client.setHubClient(null);panel.resetHubSession();
    }
    expect(checked).toBe(3);
  });
  // S-296 (S-292 #25): the join card's "Edit the allowed list" opens ?view=allowed-list. With roles off (group mode) that
  // address opens the allowed list too, as ?view=groups does, not the first tab.
  it.each(["groups", "allowed-list"])("S-296: ?view=%s opens the allowed list in group mode", async (view) => {
    const f = fake();
    const pg = await mountWith(f.c, h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } }), `http://127.0.0.1:19290/ui/hub/admin?view=${view}`);
    await until(() => pg.root.querySelector(".hub-groups-state"), 200);
    expect(pg.root.querySelector(".hub-groups-state")).toBeTruthy();
    expect(f.calls.some(x => x[0] === "groupPolicy")).toBe(true);
  });
  it.each([[true, true], [false, false]] as const)("S-296: the Administration page tells the allowed list whether This Hub offers Edit AD connection (offered=%s)", async (offered, named) => {
    const base = fake({ resolveGroup: async () => ({ ok: true, reason: "unknown", failure: "certificate" }) });
    const c = { ...base.c, ...(offered ? { directoryEditorV1: true, directorySettings: async () => ({ ok: false }) } : {}),
      session: async () => ({ ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: true, csrf: "x", features: offered ? ["group-policy-v1", "directory-editor-v1"] : ["group-policy-v1"] }) };
    const pg = await mountWith(c, h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } }), "http://127.0.0.1:19290/ui/hub/admin?view=allowed-list");
    await until(() => pg.root.querySelector(".hub-step-form input"), 200);
    const input = pg.root.querySelector(".hub-step-form input"); input.value = DN2; fire(input, "input"); await settle(4);
    fire(pg.root.querySelector(".hub-step-form"), "submit"); await settle(20);
    expect(text(pg.root.querySelector(".hub-groups-list [role=alert]")).includes("Edit AD connection")).toBe(named);
  });
  it("the editor's address on a Hub without group permissions says so (the fleet's Settings link may arrive before the Hub is updated)", async () => {
    const base = fake();
    const c = { ...base.c, session: async () => ({ ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: true, csrf: "x" }) };
    const pg = await mountWith(c, h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } }), "http://127.0.0.1:19290/ui/hub/admin?view=groups");
    await until(() => pg.root.querySelector('[data-groups="unavailable"]'), 200);
    expect(text(pg.root.querySelector('[data-groups="unavailable"]'))).toBe("Group permissions aren't available on this Hub yet. Update the Hub, then try again.");
    expect(base.calls.some(x => x[0] === "groupPolicy")).toBe(false);
  });
  it("group permissions on, chatting not in this person's access: the list's refusal is quiet, not an error (Cairn #3372)", async () => {
    for (const code of ["denied", "revoked"]) {
      const f = fake({ rooms: async () => ({ ok: false, status: 403, code }) });
      const pg = await mountWith(f.c, h(panel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
      await until(() => pg.root.querySelector(".hub-launch"), 300); await settle(10);
      expect(text(pg.root), code).not.toContain("You're not allowed to do that");
      expect(pg.root.querySelector(".hub-home-list [role=alert], .hub-home-list .err"), code).toBe(null);
      await pg.unmount(); mounted.splice(mounted.indexOf(pg), 1); pg.restore(); client.setHubClient(null); panel.resetHubSession();
    }
  });
  it("without group permissions the same refusal is still said", async () => {
    const f = fake({ rooms: async () => ({ ok: false, status: 403, code: "denied" }),
      session: async () => ({ ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: true, csrf: "x" }) });
    const pg = await mountWith(f.c, h(panel.HubNav, {}));
    await until(() => text(pg.root).includes("You're not allowed to do that"), 300);
    expect(text(pg.root)).toContain("You're not allowed to do that");
  });
  it("M-3190: the signed-in landing with nothing to open is the launcher — framed by the welcome's projection when marked, not without", async () => {
    const f = fake();
    const pg = await mountWith(f.c, h(panel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
    await until(() => pg.root.querySelector(".hub-launch [data-welcome]"), 300);
    expect([pg.root.querySelector(".hub-welcome-page"), f.calls.some(c => c[0] === "welcome")]).toEqual([null, true]);
    await pg.unmount(); mounted.splice(mounted.indexOf(pg), 1); pg.restore(); client.setHubClient(null); panel.resetHubSession();
    const plain = fake({ session: async () => ({ ok: true, signedIn: true, displayName: "Bo", login: "bo", admin: false, csrf: "x" }) });
    const other = await mountWith(plain.c, h(panel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
    await until(() => other.root.querySelector(".hub-launch-title"), 300); await settle(10);
    expect([other.root.querySelector(".hub-launch [data-welcome]"), plain.calls.some(c => c[0] === "welcome")]).toEqual([null, false]);
  });
  it("fleet Settings → Hub: a Group permissions row on a Hub host, linking to its own configured HTTPS web origin only", async () => {
    expect(section.hubGroupsHref("https://hub.example.test")).toBe("https://hub.example.test/ui/hub/admin?view=groups");
    expect(section.hubGroupsHref("https://hub.example.test:8443/")).toBe("https://hub.example.test:8443/ui/hub/admin?view=groups");
    for (const bad of ["http://hub.example.test", "https://hub.example.test/x", "javascript:alert(1)", "", undefined, "https://u:p@hub.example.test"]) expect(section.hubGroupsHref(bad), String(bad)).toBe(null);
    // Leader, #3372 N2: hidden until this fleet's own Hub offers group permissions (the server's page mark).
    const unmarked = await mountWith(fake().c, h(section.HubSection, { hubHost: true, hubOrigin: "https://hub.example.test" }), "http://127.0.0.1:19280/settings/hub");
    expect(unmarked.root.querySelector("#hub-group-permissions")).toBe(null);
    await unmarked.unmount(); mounted.splice(mounted.indexOf(unmarked), 1); unmarked.restore();
    client.setHubClient(fake().c);
    const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1", agend_lang: "en" } }); mounted.push(pg);
    pg.document.body.setAttribute("data-hub-groups", "1");
    await pg.mount(h(section.HubSection, { hubHost: true, hubOrigin: "https://hub.example.test" })); await settle(20);
    const link = pg.root.querySelector("#hub-group-permissions a");
    expect(link.getAttribute("href")).toBe("https://hub.example.test/ui/hub/admin?view=groups");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("a fleet that isn't the Hub host gets no Group permissions row", async () => {
    const member = await mountWith(fake().c, h(section.HubSection, { hubHost: false, hubOrigin: "https://hub.example.test" }), "http://127.0.0.1:19280/settings/hub");
    member.document.body.setAttribute("data-hub-groups", "1");
    expect(member.root.querySelector("#hub-group-permissions")).toBe(null);
  });
});

// M-2724 (the pilot Hub on alpha.9): a failed group add said only "the directory didn't answer", and the editor then saved the
// policy on with no group, which held every person's check. The add now says which step failed and what to try (never a host
// command), and saving on-with-no-group says so in the preview and asks once (No saves nothing, Yes saves once).
describe("M-2724: the group add says what failed; on with no group asks first", () => {
  const addWith = async (answer: unknown) => {
    const f = fake({ resolveGroup: async () => answer });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(".hub-step-form input"));
    const input = pg.root.querySelector(".hub-step-form input"); input.value = DN2; fire(input, "input"); await settle(4);
    fire(pg.root.querySelector(".hub-step-form"), "submit"); await settle(20);
    return { text: text(pg.root.querySelector(".hub-groups-list [role=alert]")), rows: pg.root.querySelectorAll(".hub-group-row").length };
  };
  it.each([
    ["unreachable", "The Hub couldn't reach the directory server"], ["certificate", "didn't trust the directory server's certificate"],
    ["service-sign-in", "The directory refused the Hub's service account"], ["lookup", "The directory answered, but the group lookup didn't finish"],
  ])("failure %s: its own sentence, nothing added", async (failure, words) => {
    const r = await addWith({ ok: true, reason: "unknown", failure });
    expect(r.text).toContain(words); expect(r.text).not.toMatch(/agend |\$ |sudo|terminal/i); expect(r.rows).toBe(1);
  });
  it.each([
    ["certificate", true, "update it under This Hub → Edit AD connection."], ["certificate", false, "the Hub's directory settings need the new one: ask whoever set up this Hub."],
    ["service-sign-in", true, "check it under This Hub → Edit AD connection."], ["service-sign-in", false, "ask whoever set up this Hub to check it."],
  ])("S-296: failure %s names This Hub → Edit AD connection only where it is offered (directory=%s)", async (failure, directory, end) => {
    const f = fake({ resolveGroup: async () => ({ ok: true, reason: "unknown", failure }) });
    const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, { directory }));
    await until(() => pg.root.querySelector(".hub-step-form input"));
    const input = pg.root.querySelector(".hub-step-form input"); input.value = DN2; fire(input, "input"); await settle(4);
    fire(pg.root.querySelector(".hub-step-form"), "submit"); await settle(20);
    const said = text(pg.root.querySelector(".hub-groups-list [role=alert]"));
    expect(said.endsWith(end)).toBe(true);
    if (!directory) expect(said).not.toContain("Edit AD connection");
  });
  // Prism #4819 P2 (SKEW): a tab can keep the release hub-group-strings.js (hub-welcome.js loads it before Administration),
  // so this page must never ask that dictionary for a key the release lacks. The release words stand without the editor;
  // the editor's words are the page's own. Simulated by putting the release sentences back into the dictionary.
  it.each(["en", "zh-TW"])("S-296: with the release dictionary retained, both failures read in full (%s)", async (lang) => {
    const i18n: any = await import("/assets/app-i18n.js");
    const keys = ["failCertificate", "failServiceSignIn"], saved: Record<string, string> = {};
    i18n.setLang(lang, { store: false });
    for (const k of keys) saved[k] = i18n.t(`hubGroups.${k}`);
    i18n.register("hubGroups", { [lang]: { failCertificate: "RELEASE certificate sentence.", failServiceSignIn: "RELEASE service-account sentence." } });
    try {
      for (const [failure, release] of [["certificate", "RELEASE certificate sentence."], ["service-sign-in", "RELEASE service-account sentence."]] as const) {
        for (const directory of [false, true]) {
          const f = fake({ resolveGroup: async () => ({ ok: true, reason: "unknown", failure }) });
          const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, { directory }));
          i18n.setLang(lang, { store: false }); await settle(10);
          await until(() => pg.root.querySelector(".hub-step-form input"));
          const input = pg.root.querySelector(".hub-step-form input"); input.value = DN2; fire(input, "input"); await settle(4);
          fire(pg.root.querySelector(".hub-step-form"), "submit"); await settle(20);
          const said = text(pg.root.querySelector(".hub-groups-list [role=alert]"));
          expect(said, `${failure}/${directory}`).not.toMatch(/hubGroups\.|hubGroupDirectoryFix\.|NoEditor/);
          if (directory) expect(said).toMatch(lang === "en" ? /This Hub → Edit AD connection\.$/ : /「這個 Hub」分頁按「編輯 AD 連線」(更新|檢查)。$/);
          else expect(said).toBe(release);
          for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
        }
      }
    } finally { i18n.register("hubGroups", { [lang]: saved }); i18n.setLang("en", { store: false }); }
  });
  it("an older Hub (no failure) or an unknown failure name: the plain sentence", async () => {
    for (const answer of [{ ok: true, reason: "unknown" }, { ok: true, reason: "unknown", failure: "__proto__" }, { ok: true, reason: "unknown", failure: "toString" }]) {
      expect((await addWith(answer)).text).toBe("The directory didn't answer. Try again.");
      for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    }
  });
  it("removing the last group of an on policy: the preview warns, Save asks once — No saves nothing, Yes saves once", async () => {
    const f = fake(); const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(`[data-group="${ID1}"] .btn-ghost`));
    fire(pg.root.querySelector(`[data-group="${ID1}"] .btn-ghost`), "click");
    await until(() => pg.root.querySelector(".hub-groups-preview .btn-primary"), 400);
    expect(text(pg.root.querySelector('.hub-groups-preview [data-reason="no-groups"]'))).toContain("nobody gets access through it");
    const asked: string[] = []; let yes = false;
    vi.stubGlobal("confirm", (m: string) => { asked.push(m); return yes; });
    try {
      fire(pg.root.querySelector(".hub-groups-preview .btn-primary"), "click"); await settle(20);
      expect([asked.length, f.calls.filter(c => c[0] === "saveGroupPolicy").length]).toEqual([1, 0]);
      yes = true;
      fire(pg.root.querySelector(".hub-groups-preview .btn-primary"), "click"); await settle(20);
      expect([asked.length, f.calls.filter(c => c[0] === "saveGroupPolicy").length]).toEqual([2, 1]);
    } finally { vi.unstubAllGlobals(); }
  });
  it("with a group, Save still asks nothing", async () => {
    const f = fake(); const pg = await mountWith(f.c, h(editor.HubGroupPolicyPage, {}));
    await until(() => pg.root.querySelector(`[data-group="${ID1}"] input[type=checkbox]`));
    const box = pg.root.querySelectorAll(`[data-group="${ID1}"] input[type=checkbox]`)[1]; box.checked = true; fire(box, "change");
    await until(() => pg.root.querySelector(".hub-groups-preview .btn-primary"), 400);
    expect(pg.root.querySelector('[data-reason="no-groups"]')).toBe(null);
    const asked = vi.fn(() => true); vi.stubGlobal("confirm", asked);
    try { fire(pg.root.querySelector(".hub-groups-preview .btn-primary"), "click"); await settle(20); } finally { vi.unstubAllGlobals(); }
    expect([asked.mock.calls.length, f.calls.filter(c => c[0] === "saveGroupPolicy").length]).toEqual([0, 1]);
  });
});
