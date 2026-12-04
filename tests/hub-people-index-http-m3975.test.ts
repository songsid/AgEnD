/**
 * M-3975: Administration → People and Fleets → People search through the real Hub HTTP server: admin-only status, switch and Refresh now;
 * a member or a signed-out browser is refused; the session offers people-index-v1 only on a Hub that has the index.
 */
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { createHubPeopleIndex } from "../src/hub/directory/people-index.js";

const PATH = "/hub/v1/admin/people-index";
let r: Awaited<ReturnType<typeof s3bRig>> | undefined, home = "";
afterEach(async () => { await r?.close(); r = undefined; if (home) rmSync(home, { recursive: true, force: true }); home = ""; });
async function world(withIndex = true) {
  home = mkdtempSync(join(tmpdir(), "m3975-http-")); chmodSync(home, 0o700); mkdirSync(join(home, "hub"), { mode: 0o700 });
  let reads = 0;
  const peopleIndex = createHubPeopleIndex({ home, realm: "corp", generation: "g", scope: () => ({ all: true }), current: () => true, now: () => 5_000,
    read: async () => { reads++; return { ok: true, missingGroups: 0, people: [{ objectId: "00000000-0000-4000-8000-000000000001", login: "xming", displayName: "TX5-王小明" }] }; } });
  r = await s3bRig(withIndex ? { peopleIndex } : {});
  r.addPerson("member", "Member");
  return { r, admin: await r.signIn("admin"), member: await r.signIn("member"), peopleIndex, reads: () => reads };
}

describe("M-3975 Administration → People and Fleets → People search", () => {
  it("is off by default; the administrator turns it on (a refresh starts), refreshes, and turns it off", async () => {
    const w = await world();
    expect((await w.r.call(w.admin, "GET", PATH)).json).toMatchObject({ enabled: false, state: "off", count: 0 });
    const on = await w.r.call(w.admin, "PUT", PATH, { enabled: true });
    expect(on.status).toBe(200); expect(on.json.enabled).toBe(true);
    await w.peopleIndex.refresh();
    expect((await w.r.call(w.admin, "GET", PATH)).json).toMatchObject({ enabled: true, state: "ready", count: 1, refreshedAt: 5_000 });
    expect((await w.r.call(w.admin, "POST", `${PATH}/refresh`, {})).status).toBe(200);
    await w.peopleIndex.refresh(); expect(w.reads()).toBeGreaterThanOrEqual(2);
    expect((await w.r.call(w.admin, "PUT", PATH, { enabled: false })).json).toMatchObject({ enabled: false, state: "off", count: 0 });
    expect((await w.r.call(w.admin, "POST", `${PATH}/refresh`, {})).status).toBe(409);
    expect(w.r.audits.filter((x: any) => x.action.startsWith("people-index.")).map((x: any) => [x.action, x.reasonCode, x.actor?.kind]))
      .toEqual([["people-index.enabled", "on", "person"], ["people-index.refresh-requested", "manual", "person"], ["people-index.disabled", "off", "person"]]);
  });
  it("a member or a signed-out browser is refused; bad bodies and query strings are refused", async () => {
    const w = await world();
    expect((await w.r.call(w.member, "GET", PATH)).status).toBe(403);
    expect((await w.r.call(w.member, "PUT", PATH, { enabled: true })).status).toBe(403);
    expect((await w.r.call(w.member, "POST", `${PATH}/refresh`, {})).status).toBe(403);
    expect((await w.r.call(null, "GET", PATH)).status).toBe(401);
    for (const bad of [{}, { enabled: "yes" }, { enabled: true, extra: 1 }, [true]]) expect((await w.r.call(w.admin, "PUT", PATH, bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await w.r.call(w.admin, "GET", `${PATH}?x=1`)).status).toBe(400);
    expect(w.peopleIndex.status().enabled).toBe(false);
    expect(w.r.audits.some((x: any) => x.action.startsWith("people-index."))).toBe(false);
  });
  it("a switch change that fails is not audited (Fable, #4650)", async () => {
    home = mkdtempSync(join(tmpdir(), "m3975-http-")); chmodSync(home, 0o700); mkdirSync(join(home, "hub"), { mode: 0o700 });
    const real = createHubPeopleIndex({ home, realm: "corp", generation: "g", scope: () => ({ all: true }), current: () => true,
      read: async () => ({ ok: true, missingGroups: 0, people: [] }) });
    const failing = Object.assign(Object.create(real), { setEnabled: () => { throw new Error("disk full"); } });
    r = await s3bRig({ peopleIndex: failing }); const admin = await r.signIn("admin");
    expect((await r.call(admin, "PUT", PATH, { enabled: true })).status).toBeGreaterThanOrEqual(500);
    expect(r.audits.some((x: any) => x.action.startsWith("people-index."))).toBe(false);
  });
  it("the session offers people-index-v1 only on a Hub that has the index; without it the routes are absent", async () => {
    const w = await world(true);
    expect((await w.r.call(w.admin, "GET", "/hub/v1/session")).json.features).toContain("people-index-v1");
    await r!.close(); r = undefined; rmSync(home, { recursive: true, force: true });
    const plain = await world(false);
    expect((await plain.r.call(plain.admin, "GET", "/hub/v1/session")).json.features).not.toContain("people-index-v1");
    expect((await plain.r.call(plain.admin, "GET", PATH)).status).toBe(404);
  });
});
