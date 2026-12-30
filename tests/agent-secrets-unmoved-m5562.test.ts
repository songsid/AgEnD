/** M-5562: a 2.4 secret file that can never be moved stays where it is, and the owner hears of it once, by name. The move itself is as before. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrateAgentSecrets } from "../src/agent-secret-migration.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { SECRETS_DIR, saveAgentSecret } from "../src/agent-secrets.js";
import { FleetManager } from "../src/fleet-manager.js";
import { getLocale, setLocale } from "../src/locale.js";

const dirs: string[] = [], locale = getLocale();
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "m5562-")); dirs.push(d); return d; };
afterEach(() => { setLocale(locale); vi.restoreAllMocks(); for (const d of dirs.splice(0)) { try { chmodSync(join(d, SECRETS_DIR), 0o700); } catch { /* not a working folder */ } rmSync(d, { recursive: true, force: true }); } });

function fleet(agents = ["atlas"]) {
  const home = scratch(), work = scratch(), folder = join(work, SECRETS_DIR), entries = (names: string[]) => Object.fromEntries(names.map(a => [a, { working_directory: work }]));
  return { home, work, folder, save: async (name: string, value = "v-fixture") => (await saveAgentSecret(work, name, value)).path,
    start: (names = agents) => migrateAgentSecrets(home, entries(names)), has: (name: string, agent = agents[0]!) => { try { return new AgentSecretStore(home, agent).use(name).fields.value ?? null; } catch { return null; } },
    lists: () => existsSync(join(home, "secret-migrations")) ? readdirSync(join(home, "secret-migrations")).filter(f => /^[0-9a-f]{64}$/.test(f)).map(f => readFileSync(join(home, "secret-migrations", f), "utf8")) : [] };
}
/** The first attempt lists the files, and AgEnD's own store fails for all of them. */
const listed = (x: ReturnType<typeof fleet>, names?: string[]) => { const spy = vi.spyOn(AgentSecretStore.prototype, "migrate").mockImplementation(() => { throw Error("disk full"); }); const r = x.start(names); spy.mockRestore(); return r; };

describe("what can never be moved is told", () => {
  it("a file other accounts can read; the others are moved", async () => {
    const x = fleet(); chmodSync(await x.save("loose"), 0o644); await x.save("fine"); const r = x.start();
    expect(r.unmoved).toMatchObject([{ agents: ["atlas"], folder: x.folder, names: ["loose"] }]); expect([x.has("fine"), x.has("loose")]).toEqual(["v-fixture", null]); expect(existsSync(join(x.folder, "loose"))).toBe(true);
  });
  it.each([[0o755, 0o644, true], [0o755, 0o600, false], [0o700, 0o644, false], [0o700, 0o620, false]])("folder %o, file %o: others can read it: %s", async (dir, file, open) => {
    const x = fleet(); chmodSync(await x.save("key"), file); chmodSync(x.folder, dir); expect(x.start().unmoved).toMatchObject([{ names: ["key"], open }]); expect(x.has("key")).toBeNull();
  });
  it("a file changed since it was listed, also by making it owner-only", async () => {
    const x = fleet(), path = await x.save("key"); await x.save("same"); expect(listed(x).unmoved).toEqual([]);
    await new Promise(r => setTimeout(r, 25)); chmodSync(path, 0o600); const r = x.start(); expect(r.unmoved).toMatchObject([{ names: ["key"], open: false }]); expect([x.has("key"), x.has("same")]).toEqual([null, "v-fixture"]);
  });
  it("another agent shares the folder now: the whole list", async () => {
    const x = fleet(); await x.save("a-key"); await x.save("b-key"); listed(x); const r = x.start(["atlas", "beacon"]); expect(r.unmoved).toMatchObject([{ agents: ["atlas", "beacon"], names: ["a-key", "b-key"] }]); expect(x.has("a-key")).toBeNull();
  });
  it("a link, a value that is no text, one that is too long", async () => {
    const x = fleet(); await x.save("fine"); writeFileSync(join(x.work, "elsewhere"), "v"); symlinkSync(join(x.work, "elsewhere"), join(x.folder, "link"));
    writeFileSync(join(x.folder, "bytes"), Buffer.from([0xff, 0xfe, 0x00]), { mode: 0o600 }); writeFileSync(join(x.folder, "long"), "x".repeat(17 * 1024), { mode: 0o600 });
    expect(x.start().unmoved).toMatchObject([{ names: ["bytes", "link", "long"], open: false }]); expect(x.has("fine")).toBe("v-fixture");
  });
});

describe("what isn't told", () => {
  it("a failure of AgEnD's own store: the next start moves the file", async () => { const x = fleet(); await x.save("key"); const r = listed(x); expect(r.retained).toEqual([["atlas"]]); expect(r.unmoved).toEqual([]); expect(x.start()).toMatchObject({ retained: [], unmoved: [] }); expect(x.has("key")).toBe("v-fixture"); });
  it("a read that failed this time", async () => {
    const x = fleet(); await x.save("key"); listed(x); const real = TextDecoder.prototype.decode;
    vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, ...a: any[]) { if (Buffer.isBuffer(a[0]) && a[0].toString() === "v-fixture") throw Object.assign(Error("EIO: i/o error, read"), { code: "EIO" }); return (real as any).apply(this, a); });
    const r = x.start(); expect(r.retained).toEqual([["atlas"]]); expect(r.unmoved).toEqual([]); vi.restoreAllMocks(); expect(x.start().retained).toEqual([]);
  });
  it("a secrets folder that is a link: nothing in it is looked at", async () => { const x = fleet(), away = scratch(); await x.save("key"); renameSync(x.folder, join(away, "moved")); symlinkSync(join(away, "moved"), x.folder); const r = x.start(); expect(r.retained).toEqual([["atlas"]]); expect(r.unmoved).toEqual([]); });
  it("nothing left behind, and no folder at all", async () => { const x = fleet(); expect(x.start()).toMatchObject({ retained: [], unmoved: [] }); await fleet().save("key"); const y = fleet(); await y.save("key"); expect(y.start().unmoved).toEqual([]); });
});

it("the list, the seal and the files are as without the notice; deleting the file finishes the move", async () => {
  const x = fleet(); chmodSync(await x.save("loose"), 0o644); const r = x.start(), before = x.lists(); expect(before).toHaveLength(1); expect(before[0]).toContain('"loose"');
  r.unmoved[0]!.told(); x.start(); expect(x.lists()).toEqual(before); rmSync(join(x.folder, "loose")); expect(x.start()).toMatchObject({ retained: [], unmoved: [] }); expect(x.lists()).toEqual(["complete-v1\n"]);
});
it("told once for the same files, again until it was told, and again when the files change", async () => {
  const x = fleet(); chmodSync(await x.save("one"), 0o644); chmodSync(await x.save("two"), 0o644); expect(x.start().unmoved).toHaveLength(1); const again = x.start().unmoved; expect(again, "not told yet: a crash before the message loses nothing").toHaveLength(1);
  again[0]!.told(); expect(x.start().unmoved).toEqual([]); rmSync(join(x.folder, "one")); expect(x.start().unmoved).toMatchObject([{ names: ["two"] }]);
});

describe("the owner's message", () => {
  async function started(lang: "en" | "zh-TW", names: string[], mode = 0o644) {
    setLocale(lang); const x = fleet(); for (const n of names) chmodSync(await x.save(n), mode); chmodSync(x.folder, 0o755);
    writeFileSync(join(x.home, "fleet.yaml"), "instances: {}\n"); const fm = new FleetManager(x.home) as any, lines: string[] = [], sent: string[] = [];
    fm.fleetConfig = { defaults: {}, instances: {} }; for (const level of ["trace", "debug", "info", "warn", "error"]) vi.spyOn(fm.logger, level).mockImplementation((...a: unknown[]) => { lines.push(inspect(a, { depth: 8 })); });
    const real = fm.deliverOwnerNotice.bind(fm); fm.deliverOwnerNotice = (text: string) => { sent.push(text); real(text); };
    const start = () => { fm.startAgentSecrets({ instances: { atlas: { working_directory: x.work } } }); clearInterval(fm.secretNoticeTimer); clearTimeout(fm.ownerNoticeTimer); };
    start(); start(); return { x, sent, log: lines.join("\n") };
  }
  it("en: one, readable by others, once over two starts; no name in the log", async () => {
    const { x, sent, log } = await started("en", ["deploy-key"]);
    expect(sent).toEqual([`🔒 AgEnD couldn't move 1 secret of atlas into the encrypted store: deploy-key. Save it again in the agent's settings, then delete the file in ${x.folder}.\nOther accounts on the AgEnD computer can read it.`]); expect(log).not.toMatch(/deploy-key|v-fixture/); expect(log).toContain("could not move some agent secrets");
  });
  it("the mark can't be written: the whole start goes on, the log says so without a name, and the owner is told again next time", async () => {
    const x = fleet(); chmodSync(await x.save("deploy-key"), 0o644); writeFileSync(join(x.home, "fleet.yaml"), "instances: {}\n"); const fm = new FleetManager(x.home) as any, sent: string[] = [], dir = join(x.home, "secret-migrations");
    const warn = vi.spyOn(fm.logger, "warn").mockImplementation(() => {}), mark = () => join(dir, `${readdirSync(dir).find(f => /^[0-9a-f]{64}$/.test(f))}.unmoved`);
    fm.deliverOwnerNotice = (s: string) => { sent.push(s); mkdirSync(mark()); };   // from here on something else stands where the mark goes
    const start = () => { fm.secretNoticeTimer = null; fm.startAgentSecrets({ instances: { atlas: { working_directory: x.work } } }); const ran = !!fm.secretNoticeTimer; clearInterval(fm.secretNoticeTimer); return ran; };
    expect(start(), "what comes after it in the start has run").toBe(true); expect(sent).toHaveLength(1); expect(inspect(warn.mock.calls, { depth: 8 })).toContain("could not note that the owner was told"); expect(inspect(warn.mock.calls, { depth: 8 })).not.toMatch(/deploy-key|v-fixture/);
    rmSync(mark(), { recursive: true }); expect(start()).toBe(true); expect(sent).toHaveLength(2);
  });
  it("a mark that throws: the start goes on, the log says so without a name", async () => {
    const x = fleet(); writeFileSync(join(x.home, "fleet.yaml"), "instances: {}\n"); const fm = new FleetManager(x.home) as any, warn = vi.spyOn(fm.logger, "warn").mockImplementation(() => {}), sent: string[] = []; fm.deliverOwnerNotice = (s: string) => sent.push(s);
    expect(() => fm.tellUnmovedSecrets({ agents: ["atlas"], folder: x.folder, names: ["deploy-key"], open: false, told: () => { throw Error("ENOSPC: no space left on device, write"); } })).not.toThrow();
    expect(sent).toHaveLength(1); expect(inspect(warn.mock.calls)).toContain("ENOSPC"); expect(inspect(warn.mock.calls)).not.toContain("deploy-key");
  });
  it("en: a long list is cut after ten names", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `key-${String(i).padStart(2, "0")}`), { sent } = await started("en", names, 0o600);
    expect(sent[0]).toContain(`couldn't move 12 secrets of atlas into the encrypted store: ${names.slice(0, 10).join(", ")} and 2 more.`); expect(sent[0]).not.toContain("Other accounts");
  });
  it("en: several, readable by others", async () => {
    const { x, sent } = await started("en", ["a-key", "b-key"]);
    expect(sent).toEqual([`🔒 AgEnD couldn't move 2 secrets of atlas into the encrypted store: a-key, b-key. Save them again in the agent's settings, then delete the files in ${x.folder}.\nOther accounts on the AgEnD computer can read them.`]);
  });
  it("zh-TW: one", async () => {
    const { x, sent } = await started("zh-TW", ["a-key"]);
    expect(sent).toEqual([`🔒 AgEnD 無法把 atlas 的 1 筆機密移到加密的儲存區：a-key。請到 Agent 的設定重新存成機密，再刪除 ${x.folder} 裡的檔案。\nAgEnD 電腦上的其他帳號也讀得到這個檔案。`]);
  });
  it("zh-TW: several", async () => {
    const { x, sent } = await started("zh-TW", ["a-key", "b-key"]);
    expect(sent).toEqual([`🔒 AgEnD 無法把 atlas 的 2 筆機密移到加密的儲存區：a-key、b-key。請到 Agent 的設定重新存成機密，再刪除 ${x.folder} 裡的檔案。\nAgEnD 電腦上的其他帳號也讀得到這些檔案。`]);
  });
});
