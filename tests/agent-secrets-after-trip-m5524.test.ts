/** M-5524: secrets entered on 2.4.x after `agend rollback` come in once, the newer value winning; nothing else opens a sealed folder. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrateAgentSecrets, takeSecretsAfterTrip, tripBefore25 } from "../src/agent-secret-migration.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { SECRETS_DIR, saveAgentSecret } from "../src/agent-secrets.js";
import { FleetManager } from "../src/fleet-manager.js";
import { getLocale, setLocale } from "../src/locale.js";

const dirs: string[] = [], locale = getLocale(), tick = () => new Promise(r => setTimeout(r, 25));
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "m5524-")); dirs.push(d); return d; };
afterEach(() => { setLocale(locale); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const record = (home: string, over: Record<string, unknown> = {}) => writeFileSync(join(home, "rollback.json"), JSON.stringify({ from: "2.5.0", to: "2.4.6", closedAt: new Date(Date.now() - 60_000).toISOString(), ...over }, null, 2));
/** 2.5 has moved `first`; the folder is sealed. */
async function sealed(agents = ["atlas"]) {
  const home = scratch(), work = scratch(), instances = Object.fromEntries(agents.map(a => [a, { working_directory: work }]));
  await saveAgentSecret(work, "first", "old-fixture"); migrateAgentSecrets(home, instances);
  const store = (a = agents[0]!) => new AgentSecretStore(home, a), value = (n: string, a?: string) => { try { return Object.values(store(a).use(n).fields)[0]; } catch { return null; } };
  const start = () => { const first = migrateAgentSecrets(home, instances); return { first, ...takeSecretsAfterTrip(home, instances, tripBefore25(home)) }; };
  return { home, work, instances, store, value, start, plain: () => readdirSync(join(work, SECRETS_DIR)).filter(f => !f.startsWith(".")).sort(), save: (n: string, v: string) => saveAgentSecret(work, n, v) };
}

describe("a trip back", () => {
  it("the newer value is used, a new name comes in, and no plaintext is left", async () => {
    const x = await sealed(); record(x.home); await x.save("first", "new-fixture"); await x.save("second", "added-fixture"); const r = x.start();
    expect([...r.taken]).toEqual([["atlas", { replaced: ["first"], added: ["second"] }]]); expect([x.value("first"), x.value("second")]).toEqual(["new-fixture", "added-fixture"]);
    expect(x.plain()).toEqual([]); expect(r.retained).toEqual([]); expect(r.unread).toEqual([]);
  });
  it("opens each folder once: what turns up after that stays outside and is told", async () => {
    const x = await sealed(); record(x.home); await x.save("second", "a"); x.start(); await x.save("third", "planted"); const r = x.start();
    expect(r.taken.size).toBe(0); expect(x.value("third")).toBeNull(); expect(x.plain()).toEqual(["third"]); expect(r.unread).toEqual([{ agents: ["atlas"], folder: join(x.work, SECRETS_DIR), count: 1 }]);
  });
  it("another trip opens it once more", async () => {
    const x = await sealed(); record(x.home); x.start(); await tick(); record(x.home, { closedAt: new Date().toISOString() }); await tick(); await x.save("second", "b"); expect(x.start().taken.get("atlas")).toEqual({ added: ["second"], replaced: [] });
  });
  it("a file from before the trip stays outside, one from during it comes in", async () => {
    const x = await sealed(); await x.save("planted", "p"); await tick(); record(x.home, { closedAt: new Date().toISOString() }); await tick(); await x.save("entered", "e"); const r = x.start();
    expect([...r.taken]).toEqual([["atlas", { added: ["entered"], replaced: [] }]]); expect(x.value("planted")).toBeNull(); expect(x.plain()).toEqual(["planted"]); expect(r.unread[0]!.count).toBe(1);
  });
  it("the same value entered again is nothing to tell, and its file goes too", async () => { const x = await sealed(); record(x.home); await x.save("first", "old-fixture"); const r = x.start(); expect(r.taken.size).toBe(0); expect(x.plain()).toEqual([]); });
  it("a top secret stays one, with the newer value", async () => {
    const x = await sealed(); x.store().put("key", "one", { savedBy: "owner", level: "top_secret" }); record(x.home); await x.save("key", "two"); x.start(); expect(x.store().use("key")).toMatchObject({ level: "top_secret", fields: { value: "two" } });
  });
  it("every agent sharing the folder gets it, each named with what is new for it", async () => {
    const x = await sealed(["atlas", "beacon"]); x.store("beacon").delete("first"); record(x.home); await x.save("first", "new-fixture"); const r = x.start();
    expect(r.taken.get("atlas")).toEqual({ replaced: ["first"], added: [] }); expect(r.taken.get("beacon")).toEqual({ replaced: [], added: ["first"] }); expect(x.value("first", "beacon")).toBe("new-fixture");
  });
  it("interrupted: finishes exactly its list on the next start, also when another trip was recorded meanwhile", async () => {
    const x = await sealed(); record(x.home); await x.save("a-key", "a"); await x.save("b-key", "b");
    const real = AgentSecretStore.prototype.adopt; vi.spyOn(AgentSecretStore.prototype, "adopt").mockImplementation(function (this: AgentSecretStore, n: unknown, v: string) { if (n === "b-key") throw Error("disk full"); return real.call(this, n, v); });
    expect(x.start()).toMatchObject({ retained: [["atlas"]] }); expect(x.plain()).toEqual(["b-key"]); vi.restoreAllMocks();
    await x.save("later", "l"); const r = x.start(); expect(r.taken.get("atlas")).toEqual({ added: ["b-key"], replaced: [] }); expect(x.value("later")).toBeNull();
  });
  it("a file open to others is not taken and stays where it is", async () => { const x = await sealed(); record(x.home); chmodSync((await x.save("loose", "v")).path, 0o644); const r = x.start(); expect(r.unmoved).toMatchObject([{ agents: ["atlas"], names: ["loose"] }]); expect(r.retained).toEqual([]); expect(x.value("loose")).toBeNull(); expect(x.plain()).toEqual(["loose"]); });
});

describe("a listed file that can never come in (M-5531)", () => {
  type X = Awaited<ReturnType<typeof sealed>>;
  const again = async (x: X) => { await tick(); record(x.home, { closedAt: new Date().toISOString() }); await tick(); await x.save("next", "next-fixture"); };
  const storeFails = (x: X) => { const spy = vi.spyOn(AgentSecretStore.prototype, "adopt").mockImplementation(() => { throw Error("disk full"); }); const r = x.start(); spy.mockRestore(); return r; };
  const as = (x: X, agents: string[]) => takeSecretsAfterTrip(x.home, Object.fromEntries(agents.map(a => [a, { working_directory: x.work }])), tripBefore25(x.home));
  const kept = (x: X, end: string) => { const dir = join(x.home, "secret-migrations"), f = readdirSync(dir).find(f => f.endsWith(end)); return f ? JSON.parse(readFileSync(join(dir, f), "utf8")) : null; };

  it.each<[string, (x: X, path: string) => void]>([
    ["open to others", (_x, path) => chmodSync(path, 0o644)],
    ["touched after it was listed, also by making it owner-only", (x, path) => { storeFails(x); chmodSync(path, 0o600); }],
  ])("%s: given up at once, the others come in, and the next trip goes on", async (_what, spoil) => {
    const x = await sealed(); record(x.home); await x.save("fine", "f-fixture"); const { path } = await x.save("stuck", "s-fixture"); await tick(); spoil(x, path); const r = x.start();
    expect(r.unmoved).toMatchObject([{ agents: ["atlas"], folder: join(x.work, SECRETS_DIR), names: ["stuck"], open: false }]); expect(r.retained).toEqual([]); expect(r.unread, "not counted once more").toEqual([]); expect([x.value("fine"), x.value("stuck")]).toEqual(["f-fixture", null]);
    await again(x); expect(x.start().taken.get("atlas")).toEqual({ added: ["next"], replaced: [] }); expect(x.value("stuck")).toBeNull(); expect(x.plain()).toEqual(["stuck"]);
  });
  it("other agents share the folder now: the whole list, for all of them, and the next trip goes on", async () => {
    const x = await sealed(); record(x.home); await x.save("a-key", "a-fixture"); await x.save("b-key", "b-fixture"); storeFails(x); const r = as(x, ["atlas", "beacon"]);
    expect(r).toMatchObject({ retained: [], unread: [], unmoved: [{ agents: ["atlas", "beacon"], names: ["a-key", "b-key"] }] }); expect(r.taken.size).toBe(0); expect([x.value("a-key"), x.value("a-key", "beacon")]).toEqual([null, null]);
    await again(x); const next = as(x, ["atlas", "beacon"]); expect([...next.taken.keys()]).toEqual(["atlas", "beacon"]); expect(x.value("next", "beacon")).toBe("next-fixture"); expect(x.value("a-key")).toBeNull();
  });
  it("only a later trip, and only a change after it, can bring a given-up file in", async () => {
    const x = await sealed(); record(x.home); const { path } = await x.save("stuck", "s-fixture"); chmodSync(path, 0o644); x.start(); chmodSync(path, 0o600); expect(x.start().taken.size).toBe(0);
    await again(x); x.start(); expect(x.value("stuck"), "fixed before that trip").toBeNull(); await tick(); record(x.home, { closedAt: new Date().toISOString() }); await tick(); rmSync(path); await x.save("stuck", "new-fixture"); expect(x.start().taken.get("atlas")).toEqual({ added: ["stuck"], replaced: [] });
  });
  it("AgEnD's own store failed: the file stays on the list and comes in later, beside one that was given up", async () => {
    const x = await sealed(); record(x.home); chmodSync((await x.save("stuck", "s")).path, 0o644); await x.save("waits", "w-fixture"); const r = storeFails(x);
    expect(r.retained).toEqual([["atlas"]]); expect(r.unmoved).toMatchObject([{ names: ["stuck"] }]); expect(kept(x, ".trip").files.map((f: { name: string }) => f.name)).toEqual(["waits"]); expect(x.start().taken.get("atlas")).toEqual({ added: ["waits"], replaced: [] });
  });
  it("told until the caller has told it, once after that, and never again by number", async () => {
    const x = await sealed(); record(x.home); chmodSync((await x.save("stuck", "s")).path, 0o644); await x.save("other", "o"); expect(x.start().unmoved).toHaveLength(1); const r = x.start(); expect(r.unmoved, "a crash before the message loses nothing").toHaveLength(1);
    r.unmoved[0]!.told(); expect(x.start()).toMatchObject({ unmoved: [], unread: [] }); await x.save("planted", "p"); expect(x.start()).toMatchObject({ unmoved: [], unread: [{ count: 1 }] });
  });
  it("the folder itself is open to others: what was entered on that trip is told by name, once, and nothing comes in (M-5574)", async () => {
    const x = await sealed(); await x.save("before", "b-fixture"); await tick(); record(x.home, { closedAt: new Date().toISOString() }); await tick(); await x.save("second", "s-fixture"); chmodSync((await x.save("third", "t-fixture")).path, 0o644); chmodSync(join(x.work, SECRETS_DIR), 0o755); const r = x.start();
    expect(r.unmoved).toMatchObject([{ agents: ["atlas"], folder: join(x.work, SECRETS_DIR), names: ["second", "third"], open: true }]); expect(r.retained).toEqual([["atlas"]]); expect(r.taken.size).toBe(0); expect(x.plain()).toEqual(["before", "second", "third"]); expect(kept(x, ".trip")).toBeNull();
    expect(x.start().unmoved, "not told yet").toHaveLength(1); r.unmoved[0]!.told(); expect(x.start().unmoved).toEqual([]);
    chmodSync(join(x.work, SECRETS_DIR), 0o700); expect(x.start().taken.get("atlas"), "closed again: the trip's list is made, except for the file that is open itself").toEqual({ added: ["second"], replaced: [] });
  });
  it.each([0o777, 0o775, 0o757])("others can write to the folder (%o): a file in there may be theirs, so none is named", async mode => {
    const x = await sealed(); record(x.home); await x.save("second", "s-fixture"); await x.save("planted", "p-fixture"); chmodSync(join(x.work, SECRETS_DIR), mode); const r = x.start();
    expect(r.unmoved).toEqual([]); expect(r.retained, "the log's line stays").toEqual([["atlas"]]); expect(r.taken.size).toBe(0); expect(x.plain()).toEqual(["planted", "second"]);
    chmodSync(join(x.work, SECRETS_DIR), 0o755); expect(x.start().unmoved, "the same files, once only this account can write there").toMatchObject([{ names: ["planted", "second"] }]);
  });
  it("only plain files are named: no link and no folder with a secret's name", async () => {
    const x = await sealed(), dir = join(x.work, SECRETS_DIR); record(x.home); const { path } = await x.save("second", "s-fixture"); symlinkSync(path, join(dir, "a-link")); mkdirSync(join(dir, "a-folder")); chmodSync(dir, 0o755);
    expect(x.start().unmoved).toMatchObject([{ names: ["second"] }]);
  });
  it("an open folder without a trip, or after that trip was done, is not told that way", async () => {
    const x = await sealed(); await x.save("planted", "p"); chmodSync(join(x.work, SECRETS_DIR), 0o755); expect(x.start().unmoved).toEqual([]);
    const y = await sealed(); record(y.home); await y.save("second", "s-fixture"); y.start(); await y.save("planted", "p"); chmodSync(join(y.work, SECRETS_DIR), 0o755); expect(y.start().unmoved).toEqual([]);
  });
  it("2.5.0 can still read what is kept: nothing new in the trip's own file, and no value anywhere", async () => {
    const x = await sealed(); record(x.home); chmodSync((await x.save("stuck", "s-fixture")).path, 0o644); x.start(); expect(Object.keys(kept(x, ".trip")).sort()).toEqual(["done", "files", "recipients", "trip", "v"]); expect(kept(x, ".trip")).toMatchObject({ done: true, files: [] });
    expect(JSON.stringify(kept(x, ".given-up"))).not.toContain("fixture"); const dir = join(x.home, "secret-migrations"); for (const f of readdirSync(dir).filter(f => /^[0-9a-f]{64}/.test(f))) expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
  });
});

describe("what doesn't open a sealed folder", () => {
  it.each<[string, (home: string) => void]>([
    ["no record", () => {}], ["a trip within 2.5", h => record(h, { to: "2.5.0-beta.9" })], ["a trip that began before 2.5", h => record(h, { from: "2.4.6", to: "2.3.5" })], ["a time in the future", h => record(h, { closedAt: new Date(Date.now() + 3_600_000).toISOString() })],
    ["a time that is none", h => record(h, { closedAt: "yesterday" })], ["a version that is none", h => record(h, { from: "latest" })], ["another field", h => record(h, { open: true })], ["not JSON", h => writeFileSync(join(h, "rollback.json"), "{")], ["too long", h => record(h, { from: "2.5.0" + " ".repeat(5000) })],
  ])("%s", async (_n, write) => { const x = await sealed(); write(x.home); await x.save("second", "v"); const r = x.start(); expect(r.taken.size).toBe(0); expect(x.value("second")).toBeNull(); expect(x.plain()).toEqual(["second"]); expect(r.unread).toHaveLength(1); });
  it("a record in the working folder", async () => { const x = await sealed(); record(x.work); await x.save("second", "v"); expect(x.start().taken.size).toBe(0); });
});

it("a beta that doesn't know trips still reads the folder as done: its receipt is unchanged", async () => {
  const x = await sealed(); record(x.home); await x.save("second", "v"); x.start(); const dir = join(x.home, "secret-migrations"), files = readdirSync(dir).filter(f => /^[0-9a-f]{64}/.test(f)).sort();
  expect(files.map(f => f.slice(64))).toEqual(["", ".trip"]); expect(readFileSync(join(dir, files[0]!), "utf8")).toBe("complete-v1\n");
  for (const f of files) { expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600); expect(readFileSync(join(dir, f), "utf8")).not.toMatch(/fixture|"v"\s*:\s*"v"/); } expect(migrateAgentSecrets(x.home, x.instances).retained).toEqual([]);
});
it("files left over are told once per set, and again when it changes", async () => {
  const x = await sealed(); await x.save("one", "1"); expect(x.start().unread).toHaveLength(1); expect(x.start().unread).toEqual([]); await x.save("two", "2"); expect(x.start().unread[0]!.count).toBe(2);
  for (const f of x.plain()) rmSync(join(x.work, SECRETS_DIR, f)); expect(x.start().unread).toEqual([]); await x.save("one", "1"); expect(x.start().unread).toHaveLength(1);
});
it("a folder that was never moved is the first move's, trip or not", async () => { const home = scratch(), work = scratch(), instances = { atlas: { working_directory: work } }; record(home); await saveAgentSecret(work, "k", "v"); expect(migrateAgentSecrets(home, instances).moved.get("atlas")).toEqual(["k"]); expect(takeSecretsAfterTrip(home, instances, tripBefore25(home))).toMatchObject({ unread: [], retained: [] }); expect(existsSync(join(work, SECRETS_DIR, "k"))).toBe(false); });

describe("the notices", () => {
  const told = async (lang: "en" | "zh-TW", prepare: (x: Awaited<ReturnType<typeof sealed>>) => Promise<unknown>) => {
    setLocale(lang); const x = await sealed(); await prepare(x); const owner: string[] = [], agent: string[] = [], log = vi.fn();
    (FleetManager.prototype as any).takeSecretsAfterTrip.call({ tellUnmovedSecrets: (FleetManager.prototype as any).tellUnmovedSecrets, dataDir: x.home, deliverOwnerNotice: (s: string) => owner.push(s), deliveryOutbox: { admitSystemNotice: (_i: string, _k: string, s: string) => agent.push(s) }, logger: { warn: log, info: log } }, { instances: x.instances });
    expect(owner.join() + agent.join()).not.toMatch(/fixture/); expect(JSON.stringify(log.mock.calls)).not.toMatch(/fixture|first|second/); return { owner, agent, x };
  };
  const trip = async (x: Awaited<ReturnType<typeof sealed>>) => { record(x.home); await x.save("first", "new-fixture"); await x.save("second", "s-fixture"); };
  it("en: names what was replaced and added, never a value", async () => { const { owner, agent } = await told("en", trip); expect(owner).toEqual(["🔒 AgEnD took over the secrets entered while an older version was running:\natlas: replaced first, added second\nA replaced secret has the newer value. Test it again. If you had split it into fields, it is one value again."]); expect(agent[0]).toContain("first, second"); });
  it("zh-TW", async () => { const { owner } = await told("zh-TW", trip); expect(owner[0]).toContain("atlas：已更新 first，已新增 second"); });
  it("a file that can never come in: by name, with what to do", async () => {
    const { owner, x } = await told("en", async x => { record(x.home); chmodSync((await x.save("second", "s-fixture")).path, 0o644); });
    expect(owner).toEqual([`🔒 AgEnD couldn't move 1 secret of atlas into the encrypted store: second. Save it again in the agent's settings, then delete the file in ${join(x.work, SECRETS_DIR)}.`]); expect(x.start().unmoved, "marked as told").toEqual([]);
  });
  it("a file left over: which agent, how many, where", async () => { const { owner, x } = await told("en", x => x.save("second", "s-fixture")); expect(owner).toEqual([`🔒 AgEnD doesn't use 1 secret file in the working folder of atlas. If you need it, save it as a secret in the agent's settings. Then delete the file: ${join(x.work, SECRETS_DIR)}`]); });
});
