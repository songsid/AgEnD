/**
 * S-368 (Fable, after S-366): Go back never restores a fleet admin, an allowed user or a looser access mode withdrawn
 * from fleet.yaml after the update; when the two fleet.yaml files can't be compared, Go back is refused before anything
 * moves; only `allowed_users` and `mode` of the restored file change (comments and the rest as they were).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { accessPlanRefusal, keepWithdrawnFleetAccess } from "../src/update-goback-fleet-access.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function rig(restored: string, current: string | null) {
  const root = mkdtempSync(join(tmpdir(), "s368-")); dirs.push(root);
  const home = join(root, "home"), aside = join(root, "replaced");
  mkdirSync(home); mkdirSync(aside);
  writeFileSync(join(home, "fleet.yaml"), restored);
  if (current !== null) writeFileSync(join(aside, "fleet.yaml"), current);
  return { home, aside, text: () => readFileSync(join(home, "fleet.yaml"), "utf8"), yaml: () => parse(readFileSync(join(home, "fleet.yaml"), "utf8")) };
}
const single = (users: Array<string | number>, mode?: string) =>
  `# my fleet\nchannel:\n  type: telegram\n  bot_token_env: BOT\n  access:\n${mode ? `    mode: ${mode}\n` : ""}    allowed_users: [${users.map(u => typeof u === "number" ? u : JSON.stringify(u)).join(", ")}]  # admins\ninstances: {}\n`;

describe("S-368: fleet.yaml's access after Go back", () => {
  it("an admin removed after the update stays removed; one added after it isn't brought in; one still there stays", () => {
    const r = rig(single([111, "222", "removed"], "pairing"), single([111, "222", "added-later"], "pairing"));
    expect(keepWithdrawnFleetAccess(r.home, r.aside)).toEqual({ ok: true, changed: ["channel.allowed_users"] });
    expect(r.yaml().channel.access.allowed_users).toEqual([111, "222"]);
  });

  it("unquoted 18–19-digit snowflakes are compared and written exactly (Fable #5002: as doubles neighbours collide and the rewrite rounds them)", () => {
    const r = rig("channel:\n  access:\n    mode: open\n    allowed_users: [123456789012345678, 123456789012345679, 1234567890123456789]\n",
      "channel:\n  access:\n    mode: locked\n    allowed_users: [123456789012345678, 1234567890123456789]\n");
    expect(keepWithdrawnFleetAccess(r.home, r.aside)).toEqual({ ok: true, changed: ["channel.allowed_users", "channel.mode"] });
    expect(r.text()).toContain("allowed_users: [ 123456789012345678, 1234567890123456789 ]");
  });

  it("only allowed_users and mode change: the comments, the token env and every other key stay as they were", () => {
    const r = rig(single(["a", "b"]), single(["a"]));
    keepWithdrawnFleetAccess(r.home, r.aside);
    expect(r.text()).toContain("# my fleet");
    expect(r.text()).toContain("# admins");
    expect(r.yaml()).toEqual({ channel: { type: "telegram", bot_token_env: "BOT", access: { allowed_users: ["a"] } }, instances: {} });
  });

  it("nothing withdrawn: the restored file is left byte for byte", () => {
    const text = single(["a"], "locked");
    const r = rig(text, single(["a", "new"], "locked"));
    expect(keepWithdrawnFleetAccess(r.home, r.aside)).toEqual({ ok: true, changed: [] });
    expect(r.text()).toBe(text);
  });

  it.each([
    ["both set: the stricter (locked since stays locked)", "open", "locked", "locked"],
    ["both set: a looser current mode doesn't loosen it", "locked", "open", "locked"],
    ["only the current set, open: dropped (the default applies)", undefined, "open", undefined],
    ["only the current set, locked: kept", undefined, "locked", "locked"],
    ["only the snapshot's set, open (the override removed since): dropped", "open", undefined, undefined],
    ["only the snapshot's set, locked: kept", "locked", undefined, "locked"],
  ] as const)("mode — %s", (_n, before, now, kept) => {
    const r = rig(single(["a"], before), single(["a"], now));
    keepWithdrawnFleetAccess(r.home, r.aside);
    const access = r.yaml().channel.access;
    expect(access.mode).toBe(kept);
    expect("mode" in access).toBe(kept !== undefined);
  });

  it("channels: by id (else type); a channel gone since allows no one; a channel added since isn't brought in", () => {
    const restored = "channels:\n  - id: tg\n    type: telegram\n    access: { allowed_users: [1, 2] }\n  - type: discord\n    access: { allowed_users: [d1, d2], mode: open }\n  - id: gone\n    type: telegram\n    access: { allowed_users: [9] }\n";
    const current = "channels:\n  - id: tg\n    type: telegram\n    access: { allowed_users: [2, 3] }\n  - type: discord\n    access: { allowed_users: [d1], mode: pairing }\n  - id: fresh\n    type: telegram\n    access: { allowed_users: [7] }\n";
    const r = rig(restored, current);
    expect(keepWithdrawnFleetAccess(r.home, r.aside).ok).toBe(true);
    const ch = r.yaml().channels;
    expect(ch.map((c: { id?: string; type: string }) => c.id ?? c.type)).toEqual(["tg", "discord", "gone"]);
    expect(ch[0].access.allowed_users).toEqual([2]);
    expect(ch[1].access).toEqual({ allowed_users: ["d1"], mode: "pairing" });
    expect(ch[2].access.allowed_users).toEqual([]);
  });

  it("a channel moved from channel: to channels: (another key) allows no one from the old one", () => {
    const r = rig(single(["a"]), "channels:\n  - id: telegram\n    type: telegram\n    access: { allowed_users: [a] }\n");
    keepWithdrawnFleetAccess(r.home, r.aside);
    expect(r.yaml().channel.access.allowed_users).toEqual([]);
  });

  it("idempotent: run again on its own output, nothing changes", () => {
    const r = rig(single(["a", "b"], "open"), single(["a"], "locked"));
    keepWithdrawnFleetAccess(r.home, r.aside);
    const once = r.text();
    expect(keepWithdrawnFleetAccess(r.home, r.aside)).toEqual({ ok: true, changed: [] });
    expect(r.text()).toBe(once);
  });

  it.each([
    ["the current file doesn't parse", single(["a"]), "channel: [unclosed\n"],
    ["the current file is missing", single(["a"]), null],
    ["the restored file doesn't parse", "channel: [unclosed\n", single(["a"])],
    ["a user that isn't an id", single(["a"]), "channel:\n  access:\n    allowed_users: [{ id: 1 }]\n"],
    ["an unknown mode", single(["a"]), single(["a"], "everyone")],
    ["channels isn't a list", single(["a"]), "channels: { tg: {} }\n"],
    ["two channels with one key", "channels:\n  - id: x\n    type: t\n  - id: x\n    type: t\n", single(["a"])],
  ] as const)("can't compare (%s): not ok, and the restored file is untouched", (_n, restored, current) => {
    const r = rig(restored, current);
    const res = keepWithdrawnFleetAccess(r.home, r.aside);
    expect(res.ok).toBe(false);
    expect(r.text()).toBe(restored);
  });

  it("a restored home without fleet.yaml has nothing to keep", () => {
    const r = rig("", single(["a"]));
    rmSync(join(r.home, "fleet.yaml"));
    expect(keepWithdrawnFleetAccess(r.home, r.aside)).toEqual({ ok: true, changed: [] });
  });

  it("a write that fails is not ok (the install fails and rolls back)", () => {
    const r = rig(single(["a", "b"]), single(["a"]));
    expect(keepWithdrawnFleetAccess(r.home, r.aside, () => { throw new Error("EROFS"); })).toEqual({ ok: false, reason: "fleet.yaml can't be written: EROFS" });
  });
});

describe("S-368: refused before anything moves when the files can't be compared", () => {
  function pre(snapshot: string | null, home: string | null) {
    const root = mkdtempSync(join(tmpdir(), "s368-pre-")); dirs.push(root);
    const s = join(root, "snapshot"), h = join(root, "home");
    mkdirSync(s); mkdirSync(h);
    if (snapshot !== null) writeFileSync(join(s, "fleet.yaml"), snapshot);
    if (home !== null) writeFileSync(join(h, "fleet.yaml"), home);
    return accessPlanRefusal(s, h);
  }
  it("comparable: no refusal", () => { expect(pre(single(["a"]), single(["b"]))).toBeNull(); });
  it("no fleet.yaml in the snapshot: nothing to bring back", () => { expect(pre(null, "channel: [bad\n")).toBeNull(); });
  it("the current one doesn't parse: refused, with why", () => {
    expect(pre(single(["a"]), "channel: [bad\n")).toMatch(/^who may use this fleet can't be compared with the version from before the update: the current fleet\.yaml doesn't parse$/);
  });
  it("the current one is missing: refused", () => { expect(pre(single(["a"]), null)).toMatch(/the current fleet\.yaml can't be read/); });
});
