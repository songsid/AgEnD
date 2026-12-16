/** Real admin boundary/search projection; directory and selected-policy ports are inert. */
import { describe, expect, it, vi } from "vitest";
import { createHubGroupAdminSearch } from "../src/hub/group-policy/admin-search.js";
import { initialGroupPolicy } from "../src/hub/group-policy/model.js";
import type { HubGroupPolicyStore } from "../src/hub/group-policy/store.js";
import type { HubActor, HubDirectory } from "../src/hub/types.js";
import { HubProtocolError } from "../src/hub/validation.js";
const admin = { realm: "example", objectId: "11111111-1111-4111-8111-111111111111" };
const secondAdmin = { ...admin, objectId: "33333333-3333-4333-8333-333333333333" };
const selected = { person: { ...admin, objectId: "22222222-2222-4222-8222-222222222222" }, displayName: "Alex", login: "alex" };
function world(actor = admin) {
  let session = "session-1", allowed = true, image = initialGroupPolicy("example", "generation-1");
  const lookup = vi.fn(async () => ({ ok: true as const, people: [selected], truncated: false }));
  const groups = vi.fn(async () => ({ ok: true as const, groups: [], truncated: false }));
  const directory = { realm: "example", groupPolicy: "ad-direct-guid", searchGrantPeople: lookup, searchPolicyGroups: groups } as unknown as HubDirectory;
  const policy = { read: () => image, withDirectoryRead: async <T>(_who: unknown, work: () => Promise<T>) => work() } as HubGroupPolicyStore;
  const service = createHubGroupAdminSearch({ administrator: admin, directory, current: () => true, binding: () => ({ kind: "ready" }), policy: () => policy, now: () => 100 });
  const auth = vi.fn(async (): Promise<HubActor> => {
    if (!allowed) throw new HubProtocolError("denied");
    return { kind: "directory", person: actor, sessionId: session };
  });
  const ctx = { requestId: "request-1", current: () => true, requireAdmin: auth };
  return { service, lookup, groups, ctx, auth, deny: () => { allowed = false; }, change: () => { session = "session-2"; }, mutate: () => { image = { ...image, revision: 2 }; } };
}
describe("T1 allowed-list person picker", () => {
  it.each([admin, secondAdmin])("projects bounded directory people and reauthenticates administrator $objectId", async actor => {
    const w = world(actor); expect(await w.service.searchPeople({ q: " alex " }, w.ctx)).toEqual({ ok: true, people: [selected], truncated: false });
    expect(w.lookup).toHaveBeenCalledWith("alex", { exactAdmin: expect.any(Function) }); expect(w.auth).toHaveBeenCalledTimes(2);
  });
  it("refuses a nonadmin before any directory read", async () => {
    const w = world(); w.deny(); await expect(w.service.searchPeople({ q: "alex" }, w.ctx)).rejects.toMatchObject({ code: "denied" }); expect(w.lookup).not.toHaveBeenCalled();
  });
  it("withholds a foreign-realm suggestion", async () => {
    const w = world(); w.lookup.mockResolvedValue({ ok: true, people: [{ ...selected, person: { ...selected.person, realm: "other" } }], truncated: false });
    expect(await w.service.searchPeople({ q: "alex" }, w.ctx)).toEqual({ ok: false, reason: "unknown" });
  });
  it("refuses after the admin session or selected policy changes during lookup", async () => {
    for (const mode of ["session", "policy"] as const) {
      const w = world(); w.lookup.mockImplementation(async () => { if (mode === "session") w.change(); else w.mutate(); return { ok: true, people: [selected], truncated: false }; });
      await expect(w.service.searchPeople({ q: "alex" }, w.ctx)).rejects.toThrow();
    }
  });
  it("shares the existing group-search rate limit rather than adding another allowance", async () => {
    const w = world(); for (let n = 0; n < 30; n++) expect((await (n % 2 ? w.service.searchPeople : w.service.search)({ q: "alex" }, w.ctx)).ok).toBe(true);
    expect(await w.service.searchPeople({ q: "alex" }, w.ctx)).toEqual({ ok: false, reason: "limited" }); expect(w.lookup).toHaveBeenCalledTimes(15);
  });
});
describe("M-3975 allowed-list pasted list", () => {
  const rows = (entries: readonly string[]) => ({ ok: true as const, rows: entries.map(entry => ({ entry, match: "exact" as const, people: [selected] })) });
  const make = (w: ReturnType<typeof world>, resolveGrantPeople: unknown) => {
    const store = { read: () => initialGroupPolicy("example", "generation-1"), withDirectoryRead: async <T>(_who: unknown, work: () => Promise<T>) => work() } as HubGroupPolicyStore;
    return createHubGroupAdminSearch({ administrator: admin, directory: { realm: "example", groupPolicy: "ad-direct-guid", searchGrantPeople: w.lookup, searchPolicyGroups: w.groups, resolveGrantPeople } as unknown as HubDirectory,
      current: () => true, binding: () => ({ kind: "ready" }), policy: () => store, now: () => 100 });
  };
  it.each([admin, secondAdmin])("resolves for administrator $objectId and refuses a nonadmin before another read", async actor => {
    const w = world(actor), resolve = vi.fn(async (entries: readonly string[]) => rows(entries)), service = make(w, resolve);
    expect(await service.resolvePeople({ entries: ["alex"] }, w.ctx)).toEqual({ ok: true, resolved: [{ entry: "alex", match: "exact", candidates: [selected] }] });
    expect(resolve).toHaveBeenCalledWith(["alex"], { exactAdmin: expect.any(Function) });
    w.deny(); await expect(service.resolvePeople({ entries: ["alex"] }, w.ctx)).rejects.toMatchObject({ code: "denied" }); expect(resolve).toHaveBeenCalledTimes(1);
  });
  it("answers resolved:null while People search is off, and counts against the shared bucket", async () => {
    const w = world(), service = make(w, async () => ({ ok: false, reason: "unsupported" }));
    expect(await service.resolvePeople({ entries: ["alex"] }, w.ctx)).toEqual({ ok: true, resolved: null, reason: "people-search-off" });
    for (let n = 0; n < 29; n++) await service.searchPeople({ q: "alex" }, w.ctx);
    expect(await service.resolvePeople({ entries: ["alex"] }, w.ctx)).toEqual({ ok: false, reason: "limited" });
  });
  it("a list costs one unit per 10 entries of the shared 30-a-minute bucket (Fable, #4652)", async () => {
    const w = world(), service = make(w, vi.fn(async (entries: readonly string[]) => rows(entries))), fifty = Array.from({ length: 50 }, (_, n) => `p${n}`);
    for (let n = 0; n < 25; n++) await service.searchPeople({ q: "alex" }, w.ctx);
    expect((await service.resolvePeople({ entries: fifty }, w.ctx)).ok).toBe(true);           // 25 + 5 = 30
    const v = world(), again = make(v, vi.fn(async (entries: readonly string[]) => rows(entries)));
    for (let n = 0; n < 26; n++) await again.searchPeople({ q: "alex" }, v.ctx);
    expect(await again.resolvePeople({ entries: fifty }, v.ctx)).toEqual({ ok: false, reason: "limited" });   // 26 + 5 > 30
  });
});
