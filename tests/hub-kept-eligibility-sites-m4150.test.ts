/**
 * M-4150 (the user, 12-04: no directory read on ordinary requests; 12-hour sync; an admin's check for urgent cases): the
 * checks that used to ask the directory each time read the person's kept answer (HubCore.keptEligibility, the M-4143
 * rules) — management (admin pages, the room-creation hint) and group policy without group rules. Issuing a credential
 * (a join code) still reads the directory fresh.
 */
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { roleAuthorityWorld } from "./support/hub-role-authority-rig.js";
import { createHubManagementAuthority } from "../src/hub/roles/authority.js";
import { createHubGroupPolicyStore } from "../src/hub/group-policy/store.js";
import { HUB_ELIGIBILITY_STALE_MS } from "../src/hub/eligibility-refresh.js";
import { personKeyString } from "../src/hub/identity.js";

async function world() {
  const w = await roleAuthorityWorld();
  const authority = createHubManagementAuthority({ ...w.options, keptEligibility: (p) => w.core.keptEligibility(p), onIneligible: (p) => w.core.recordIneligible(p) });
  w.eligible.mockClear();
  return { ...w, authority };
}

it("roles on: management reads the administrator's kept answer, never the directory; the Hub's re-check is what sees 'disabled'", async () => {
  const w = await world();
  for (let i = 0; i < 3; i++) await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();
  expect(w.eligible).not.toHaveBeenCalled();
  w.eligible.mockResolvedValue({ eligible: false, reason: "disabled" });
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();    // kept until the Hub re-checks
  expect(w.eligible).not.toHaveBeenCalled();
  await w.core.readEligibility(w.admin, true, "eligibility-refresh");                  // the 12-hour re-check reaches them
  expect(w.eligible).toHaveBeenCalledTimes(1);
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).rejects.toThrow();         // signed out and refused
  expect(w.db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(w.admin))).toEqual({ status: "disabled" });
  expect(w.eligible).toHaveBeenCalledTimes(1);
});

it("an answer older than the refresh plus an hour is read once on use by management, then kept again", async () => {
  const w = await world();
  w.db.prepare("UPDATE hub_people SET last_checked_at=? WHERE person=?").run(100 - HUB_ELIGIBILITY_STALE_MS - 1, personKeyString(w.admin));
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();
  expect(w.eligible).toHaveBeenCalledTimes(1);
});

it("management with no kept answer reads the directory once; an outage refuses as before (nothing is kept for them)", async () => {
  const w = await world();
  w.db.prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(personKeyString(w.admin));
  w.eligible.mockResolvedValueOnce({ eligible: false, reason: "unavailable" });
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).rejects.toMatchObject({ code: "unavailable" });
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();
  await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();
  expect(w.eligible).toHaveBeenCalledTimes(2);
});

it("issuing a join code still asks the directory fresh, whatever is kept", async () => {
  const w = await world();
  const ctx = { requestId: randomUUID(), current: () => true };
  await w.authority.requireJoinIssuer(w.admin, ctx).catch(() => undefined);
  expect(w.eligible).toHaveBeenCalledTimes(1);
});

it("group policy without group rules (roles active, person assignments only) reads the kept answer: no directory read", async () => {
  const w = await world();
  const store = createHubGroupPolicyStore({ db: w.db, hubId: w.hubId, realm: "corp", generation: "g1", directory: w.directory, audit: w.audit,
    current: () => true, now: () => 100, roles: { root: w.root, assertAuthorizationTime() {} }, reads: w.pool, keptEligibility: (p) => w.core.keptEligibility(p) });
  w.eligible.mockClear();
  for (let i = 0; i < 3; i++) await store.check(w.admin, "ask_agents", { requestId: randomUUID(), current: () => true });
  expect(w.eligible).not.toHaveBeenCalled();
});

it("a kept answer takes no directory slot: with this person's four directory slots busy, management and group checks still answer", async () => {
  const w = await world();
  const store = createHubGroupPolicyStore({ db: w.db, hubId: w.hubId, realm: "corp", generation: "g1", directory: w.directory, audit: w.audit,
    current: () => true, now: () => 100, roles: { root: w.root, assertAuthorizationTime() {} }, reads: w.pool, keptEligibility: (p) => w.core.keptEligibility(p) });
  let release!: () => void; const held = new Promise<void>((y) => { release = y; });
  const busy = Array.from({ length: 4 }, () => w.pool.withDirectoryRead(w.admin, () => held));
  try {
    await expect(w.pool.withDirectoryRead(w.admin, async () => 1)).rejects.toThrow();          // the slots really are full
    await expect(w.authority.require(w.ctx.ctx, "hub.admin")).resolves.toBeTruthy();
    await expect(store.check(w.admin, "ask_agents", { requestId: randomUUID(), current: () => true })).resolves.toBeTruthy();
  } finally { release(); await Promise.all(busy); }
});
