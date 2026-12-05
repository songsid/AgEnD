/** Hub welcome framing for administrators and members, including the Fleet Settings pointer. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
const g = globalThis as any;
let client: any, welcome: any; const mounted: AppPage[] = [];
beforeAll(async () => {
  const pg = page({ url: "https://hub.example.test/ui/hub", storage: { agend_tour_done: "1", agend_lang: "en" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, enabled: false, revision: 1, companyLink: null }), text: async () => "" });
  client = await import("/ui/js/hub-client.js"); welcome = await import("/ui/js/hub-welcome.js"); pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0).reverse()) { await p.unmount(); p.restore(); } client.setHubClient(null); vi.unstubAllGlobals(); });
afterAll(() => { client.setHubClient(null); });
const MANUAL = /pairs fleets for you|Ask them for a pairing code/;
function fake(o: { admin?: boolean; fleets?: any[]; connect?: any; quick?: boolean; on?: boolean } = {}) {
  return {
    stub: false, web: true, groupPolicyV1: true, quickPairingV1: o.quick ?? false, onSignedOut: () => () => {},
    session: vi.fn(async () => ({ ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: o.admin ?? true, csrf: "x", features: ["group-policy-v1", "company-join-v1"] })),
    catalog: vi.fn(async () => ({ ok: true, askable: [] })),
    adminOverview: vi.fn(async () => ({ ok: true, fleets: o.fleets ?? [], pairings: [] })),
    welcome: vi.fn(async () => ({ ok: true, v: 1, mode: "enabled", chat: { state: "allow" }, publish: { state: "allow" }, connect: o.connect ?? { state: "allow", maxFleets: 1, fleets: [] } })),
    groupPolicy: vi.fn(async () => ({ ok: true, groupPolicyV1: true, supported: true, binding: "ready", policy: { realm: "example", generation: "g", revision: 1, state: "never-enabled", groups: [], denies: [] }, paused: [] })),
    searchGroups: vi.fn(async () => ({ ok: true, groups: [], truncated: false })),
    quickPairing: vi.fn(async () => ({ ok: true, state: "none" })),
    // The public metadata a Fleet reads: company-join-v1 only while joining is switched on.
    joinMetadata: vi.fn(async () => ({ ok: true, v: 1, features: o.on === false ? [] : ["company-join-v1", "join-supersedes-v1", "member-leave-v1"] })),
  };
}
async function mount(c: any, props: any, part = "ChatLauncherFrame") {
  client.setHubClient(c);
  const pg = page({ url: "https://hub.example.test/ui/hub", storage: { agend_tour_done: "1", agend_lang: "en" } }); mounted.push(pg);
  await pg.mount(h(welcome[part], props)); for (let i = 0; i < 40; i++) await settle(5); return pg;
}
describe("the welcome after U2", () => {
  it("A-L9: an administrator with no Fleet on the Hub — the launcher's 'Hub ready' line to Administration, never the pairing-code line", async () => {
    const frame = await mount(fake(), { admin: true, features: ["group-policy-v1", "company-join-v1"] }, "ChatLauncherFrame");
    expect(frame.root.querySelector("[data-welcome='ready'] a").getAttribute("href")).toBe("/ui/hub/admin?view=people");
    expect(frame.root.textContent).not.toMatch(MANUAL);
  });
  it("an administrator once a Fleet is connected on the Hub: no 'Hub ready' line (Administration keeps its card)", async () => {
    const pg = await mount(fake({ fleets: [{ id: "f1", status: "active" }] }), { admin: true, features: ["group-policy-v1", "company-join-v1"] }, "ChatLauncherFrame");
    expect(pg.root.querySelector("[data-welcome='ready']")).toBeNull(); expect(pg.root.textContent).not.toMatch(MANUAL);
  });
  it("gives one sharing instruction when the person has no Fleet", async () => {
    const frame = await mount(fake({ admin: false }), { admin: false, features: ["group-policy-v1"] });
    expect(frame.root.querySelector('[data-welcome="fleets"]').textContent.trim())
      .toBe("Want to share agents from your own AgEnD? Use Fleet Settings → Hub.");
  });
  it("a member's welcome never fetches the administration overview", async () => {
    const c = fake({ admin: false });
    const frame = await mount(c, { admin: false, features: ["group-policy-v1", "company-join-v1"] });
    expect(frame.root.querySelector("[data-welcome='ready']")).toBeNull();
    expect(c.adminOverview).not.toHaveBeenCalled();
  });
});
