// M-4183 S-317: owner-manage-v1 `grant-preview` — the Hub-admin permit held through the directory work, and the byte bound.
// The directory work itself (prepareGroupGrantChange) is replaced by a gate here; its own checks have their own tests.
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { groupProfile, rigs, world } from "./helpers/hub-owner-manage-world.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { OWNER_PAGE_BYTES, OWNER_PREVIEW_NAMES } from "../src/hub/owner-manage-model.js";

const directory = vi.hoisted(() => ({ hold: null as Promise<void> | null, during: () => {}, gained: [] as { id: string; name: string }[] }));
vi.mock("../src/hub/grant-change-preview.js", async original => ({
  ...(await original<typeof import("../src/hub/grant-change-preview.js")>()),
  prepareGroupGrantChange: async () => {
    if (directory.hold) { directory.during(); await directory.hold; }
    return { assertCurrent: () => {}, view: { digest: "c".repeat(64), gained: directory.gained, lost: [] } };
  },
}));
afterEach(async () => {
  directory.hold = null; directory.during = () => {}; directory.gained = [];
  for (const r of rigs.splice(0)) await r.close();
});

async function previewWorld() {
  const w = await world(); groupProfile(w);
  const a = { allow: true };
  (w.r.httpDeps as { management?: unknown }).management = { require: async (ctx: any) => {
    const actor = await ctx.current();
    if (!a.allow) throw new HubProtocolError("denied");
    return { actor, assertCurrent: () => { if (!a.allow) throw new HubProtocolError("revoked"); } };
  } };
  await w.r.restartHttp();
  const preview = () => w.call(w.link, "grant-preview", { exposureId: w.e1, exposureRevision: 1, days: 7,
    subject: { kind: "group", group: { realm: "corp", objectId: randomUUID() }, dn: "CN=Ops,DC=corp" } });
  return { w, a, preview };
}

it("discloses no preview once Hub admin ends while the directory is still answering (G6)", async () => {
  const { w, a, preview } = await previewWorld();
  directory.gained = [{ id: "corp/a", name: "Ada" }];
  expect(await preview()).toMatchObject({ gainedCount: 1, gained: [{ id: "corp/a", name: "Ada" }] });
  let release!: () => void; directory.hold = new Promise<void>(r => { release = r; });
  directory.during = () => { a.allow = false; release(); };
  expect(await preview()).toEqual(w.refused("stale"));
  groupProfile(w, false); a.allow = true; directory.hold = null;
  expect(await preview()).toEqual(w.refused("unsupported"));
});

it("keeps a preview within the byte bound with exact counts", async () => {
  const { preview } = await previewWorld(), long = "名".repeat(85);
  directory.gained = Array.from({ length: 1000 }, (_, i) => ({ id: `corp/${randomUUID()}`, name: `${long}${i}`.slice(0, 85) }));
  const out = await preview();
  expect(out.gainedCount).toBe(1000);
  expect(out.gained.length).toBeLessThanOrEqual(OWNER_PREVIEW_NAMES); expect(out.gained.length).toBeGreaterThan(0);
  expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(OWNER_PAGE_BYTES);
});
