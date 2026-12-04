/**
 * M-4143 (the user, 12-04): a definitive "not eligible" ("gone"/"disabled") a management or group check gets from the
 * directory is told to the Hub (onIneligible), which records it as the person's answer. An outage tells nothing.
 */
import { expect, it } from "vitest";
import { roleAuthorityWorld } from "./support/hub-role-authority-rig.js";
import { createHubManagementAuthority } from "../src/hub/roles/authority.js";
import { personKeyString } from "../src/hub/identity.js";

it.each(["disabled", "gone"] as const)("management: a '%s' answer refuses and is recorded — the person's row says disabled and their sessions end", async (reason) => {
  const w = await roleAuthorityWorld(), told: string[] = [];
  const authority = createHubManagementAuthority({ ...w.options, onIneligible: (p) => { told.push(personKeyString(p)); w.core.recordIneligible(p); } });
  w.eligible.mockResolvedValue({ eligible: false, reason });
  await expect(authority.require(w.ctx.ctx, "hub.admin")).rejects.toMatchObject({ code: "denied" });
  expect(told).toEqual([personKeyString(w.admin)]);
  expect(w.db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(w.admin))).toEqual({ status: "disabled" });
  expect(w.db.prepare("SELECT COUNT(*) n FROM hub_sessions WHERE person=? AND state='active'").get(personKeyString(w.admin))).toEqual({ n: 0 });
});

it("management: an outage tells nothing, and a listener that throws changes nothing", async () => {
  const w = await roleAuthorityWorld(), told: string[] = [];
  const quiet = createHubManagementAuthority({ ...w.options, onIneligible: (p) => { told.push(personKeyString(p)); } });
  w.eligible.mockResolvedValue({ eligible: false, reason: "unavailable" });
  await expect(quiet.require(w.ctx.ctx, "hub.admin")).rejects.toMatchObject({ code: "unavailable" });
  expect(told).toEqual([]);
  expect(w.db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(w.admin))).toEqual({ status: "active" });
  const loud = createHubManagementAuthority({ ...w.options, onIneligible: () => { throw Error("listener down"); } });
  w.eligible.mockResolvedValue({ eligible: false, reason: "disabled" });
  await expect(loud.require(w.ctx.ctx, "hub.admin")).rejects.toMatchObject({ code: "denied" });
});
