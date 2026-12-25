/** M-5523: going back below 2.5 says beforehand which agents lose their secrets; nothing is stopped or installed before the yes. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { agentsWithSecrets, beforeSecretStore, olderVersionSecretsOk } from "../src/older-version-secrets.js";
import { getLocale, setLocale } from "../src/locale.js";
import { rollback, rollbackVersionRefusal } from "../src/tmux-rollback.js";

const dirs: string[] = [], locale = getLocale(), VALUE = "fixture-value-never-shown", NAME = "deploy-key";
const home = () => { const d = mkdtempSync(join(tmpdir(), "m5523-")); dirs.push(d); return d; };
const save = (dir: string, agent: string) => new AgentSecretStore(dir, agent).put(NAME, VALUE, { savedBy: "fixture" });
afterEach(() => { setLocale(locale); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

it.each([["2.4.6", true], ["v2.4.0-beta.1", true], ["2.3.5", true], ["1.22.0", true], ["2.5.0-beta.9", false], ["2.5.0", false], ["2.10.0", false], ["3.0.0", false], ["latest", false], ["", false],
  ["2.4", true], ["2.4.x", true], ["v2.4", true], ["1.22.x", true], ["2.5", false], ["2.5.x", false], ["2.10", false], ["2", false], ["^2.4", false], ["~2.4.6", false], [">=2.4.0", false], ["2.4.6 || 2.5.0", false], ["2.4 || 2.5", false], ["2.4.0 - 2.5.0", false], ["2.4.6.1", false]])("%s is from before the store: %s", (v, older) => expect(beforeSecretStore(v)).toBe(older));

describe("the agents with a secret", () => {
  it("are found by their configured name, whatever script it is in, and by their folder when they are not configured", () => {
    const dir = home(); save(dir, "atlas"); save(dir, "開發-test"); save(dir, "room-1"); mkdirSync(join(dir, "agent-secrets", "empty"));
    expect(agentsWithSecrets(dir, ["atlas", "beacon", "開發-test"])).toEqual(["atlas", "room-1", "開發-test"]);
  });
  it("are none without a store, without a secret, and after the last one was deleted", () => {
    const dir = home(); expect(agentsWithSecrets(dir, ["atlas"])).toEqual([]); expect(existsSync(join(dir, "agent-secrets"))).toBe(false);
    save(dir, "atlas"); new AgentSecretStore(dir, "atlas").delete(NAME); expect(agentsWithSecrets(dir, ["atlas"])).toEqual([]);
  });
});

describe("before going back", () => {
  const run = async (dir: string, to: string, answer: string | null) => { const out: string[] = [], ask = vi.fn(async (_q: string) => answer ?? ""); const ok = await olderVersionSecretsOk({ home: dir, to, configured: ["atlas", "beacon"], say: l => out.push(l), ask: answer === null ? null : ask }); return { ok, text: out.join("\n"), ask }; };
  it.each([["en", "Until you enter them again there, these agents have none: atlas, beacon."], ["zh-TW", "下列 Agent 沒有機密可用：atlas、beacon。"]] as const)("%s: names the version and the agents, never a secret", async (lang, line) => {
    setLocale(lang); const dir = home(); save(dir, "atlas"); save(dir, "beacon"); const r = await run(dir, "v2.4.6", "y");
    expect(r.ok).toBe(true); expect(r.text).toContain(line); expect(r.text).toContain("AgEnD 2.4.6 "); expect(r.text + r.ask.mock.calls.join()).not.toMatch(new RegExp(`${VALUE}|${NAME}`)); expect(r.ask).toHaveBeenCalledOnce();
  });
  it.each(["", "n", "no", "later"])("%j is a no: it says that nothing was changed", async answer => { setLocale("en"); const dir = home(); save(dir, "atlas"); const r = await run(dir, "2.4.6", answer); expect(r.ok).toBe(false); expect(r.text).toContain("Nothing was changed."); });
  it("a script is told and goes on", async () => { setLocale("en"); const dir = home(); save(dir, "atlas"); const r = await run(dir, "2.4.6", null); expect(r.ok).toBe(true); expect(r.text).toContain("atlas"); });
  it.each([["another 2.5", "2.5.0-beta.10", true], ["no secrets", "2.4.6", false]])("%s: nothing is said and nobody is asked", async (_n, to, secret) => { const dir = home(); if (secret) save(dir, "atlas"); const r = await run(dir, to, "n"); expect(r).toMatchObject({ ok: true, text: "" }); expect(r.ask).not.toHaveBeenCalled(); });
  it("a store that can't be read doesn't stop the way back", async () => { const dir = home(); writeFileSync(join(dir, "agent-secrets"), "not a folder"); expect((await run(dir, "2.4.6", "n")).ok).toBe(true); });
});

it("both ways back ask before anything is stopped, installed or recorded", () => {
  const src = readFileSync("src/cli.ts", "utf8"), back = src.slice(src.indexOf('.command("rollback")')), up = src.slice(src.indexOf("if (isUnrequestedDowngrade(pkgVersion, targetVersion, opts))"));
  expect(back.indexOf("await olderSecretsOk(version, opts.yes)")).toBeGreaterThan(back.indexOf("gateFleetControl(")); expect(back.indexOf("await olderSecretsOk(version, opts.yes)")).toBeLessThan(back.indexOf("await rollback({"));
  const refusal = back.indexOf("rollbackVersionRefusal(version)"); expect(refusal).toBeGreaterThan(0); expect(refusal, "M-5531: no question for a version it can't go back to").toBeLessThan(back.indexOf("await olderSecretsOk(version, opts.yes)"));
  expect(up.indexOf("await olderSecretsOk(goingTo, opts.yes)")).toBeGreaterThan(0); expect(up.indexOf("await olderSecretsOk(goingTo, opts.yes)")).toBeLessThan(up.indexOf("linuxInstallRefusal"));
});

it.each(["2.4", "2.4.x", "latest", "v2.4.6", ""])("rollback refuses %j as no version, with the same words before the question and in the command itself", async to => {
  const said = rollbackVersionRefusal(to); expect(said).toBe(`"${to}" is not a version (e.g. 2.3.4).`);
  expect(await rollback({ to } as never)).toEqual({ ok: false, stage: "stop", message: said });
});
it.each(["2.4.6", "2.5.0-beta.13"])("rollback takes %s", to => expect(rollbackVersionRefusal(to)).toBeNull());
