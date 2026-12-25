/**
 * M-5487: a quickstart that is stopped goes on where it was, without asking again what was answered. Readline is scripted on
 * a scratch AGEND_HOME; the service, the bot checks and the last step (setup-check-m5487.test.ts) are recorders.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const x = vi.hoisted(() => ({ answers: [] as string[], asked: [] as string[], finish: vi.fn(async (_d: unknown, _o: { fleetStarting: boolean }) => "answered" as string), service: vi.fn(() => "/svc"), activate: vi.fn(),
  bot: vi.fn(async (token: string) => ({ valid: !token.includes("dead"), username: "demo_bot" })), group: vi.fn(async () => ({ offset: 0, found: { groupId: -100, userId: 7 } as { groupId: number; userId: number } | null })),
  dcBot: vi.fn(async (token: string) => ({ valid: !token.includes("dead"), username: "demo-dc" })), guilds: vi.fn(async () => [] as Array<{ id: string; name: string }>), seen: vi.fn(async () => null) }));
class Stopped extends Error {}
vi.mock("node:readline/promises", () => ({ createInterface: () => ({ question: async (q: string) => { x.asked.push(q.replace(/\x1b\[[0-9;]*m/g, "").trim());
  if (!x.answers.length) throw new Error(`unscripted question: ${q}`); const a = x.answers.shift()!; if (a === "^C") throw new Stopped("^C"); return a; }, close: () => {}, once: () => {}, off: () => {} }) }));
vi.mock("node:child_process", async load => ({ ...await load<typeof import("node:child_process")>(), execSync: (cmd: string) => { if (/^which (claude|codex)$/.test(cmd)) return Buffer.from("/bin/x"); throw Error("not found"); },
  spawnSync: () => ({ status: 0, stdout: "Code: ABCD-EFGH", stderr: "" }) }));   // `agend web --code`
vi.mock("../src/hub/init/identity.js", () => ({ hubIdentityProvider: () => ({ available: false }) }));
vi.mock("../src/tmux-binary.js", async load => ({ ...await load<typeof import("../src/tmux-binary.js")>(), resolveTmux: () => ({ path: "/bin/tmux" }) }));
vi.mock("../src/service-installer.js", async load => ({ ...await load<typeof import("../src/service-installer.js")>(), installService: x.service, activateService: x.activate }));
vi.mock("../src/completion-install.js", async load => ({ ...await load<typeof import("../src/completion-install.js")>(), detectShells: () => [] }));
vi.mock("../src/setup-finish.js", async load => ({ ...await load<typeof import("../src/setup-finish.js")>(), finishSetup: x.finish }));
vi.mock("../src/setup-wizard.js", async load => ({ ...await load<typeof import("../src/setup-wizard.js")>(), verifyBotToken: x.bot }));
vi.mock("../src/provider-probe.js", async load => ({ ...await load<typeof import("../src/provider-probe.js")>(), awaitTelegramGroupStart: x.group,
  verifyDiscordToken: x.dcBot, listDiscordGuilds: x.guilds, awaitDiscordUserMessage: x.seen }));

const dirs: string[] = [], TOKEN = `123456789:${"A".repeat(35)}`;
const home = () => { const d = mkdtempSync(join(tmpdir(), "m5487-qs-")); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); for (const f of [x.finish, x.service, x.activate, x.bot, x.group, x.dcBot, x.guilds, x.seen]) f.mockClear(); x.answers = []; x.asked = []; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** One run of quickstart with these answers; "^C" stops it at that question. */
async function run(dir: string, answers: string[]): Promise<{ text: string; asked: string[]; stopped: boolean }> {
  vi.resetModules(); vi.stubEnv("AGEND_HOME", dir); vi.stubEnv("HOME", dir); vi.stubGlobal("fetch", async () => { throw Error("no fleet"); });
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY"); Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  const out: string[] = []; vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.join(" ").replace(/\x1b\[[0-9;]*m/g, "")); });
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  x.answers = [...answers]; x.asked = []; let stopped = false;
  try {
    (await import("../src/locale.js")).setLocale("en");
    await (await import("../src/quickstart.js")).runQuickstart();
  } catch (err) { if (!(err instanceof Stopped)) throw err; stopped = true; } finally {
    if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; vi.unstubAllGlobals();
  }
  return { text: out.join("\n"), asked: [...x.asked], stopped };
}
const progress = (dir: string) => JSON.parse(readFileSync(join(dir, "setup-progress.json"), "utf8")) as { answers?: Record<string, unknown>; answeredAt?: string };
const yaml = (dir: string) => readFileSync(join(dir, "fleet.yaml"), "utf8");

describe("a setup from start to end", () => {
  it("web only: the files are 'saved', not 'complete', and the last step runs once the service has started", async () => {
    const dir = home(), r = await run(dir, ["", "1", "helper", "", "", ""]);
    expect(r.text).toContain("Your settings are saved"); expect(r.text).not.toContain("Setup Complete"); expect(x.service).toHaveBeenCalledOnce();
    expect(x.finish).toHaveBeenCalledOnce(); expect(x.finish.mock.calls[0]![1]).toEqual({ fleetStarting: true }); expect(yaml(dir)).toContain("helper:"); expect(progress(dir).answers).toBeUndefined();
    expect(r.text).toContain("Then talk to helper");
  });
  it("an unfinished ending does not send the person off to talk to the agent", async () => {
    x.finish.mockResolvedValueOnce("unfinished"); const r = await run(home(), ["", "1", "helper", "", "", ""]); expect(r.text).not.toContain("Then talk to");
  });
});

describe("stopped before the files are written", () => {
  it("web only: goes on at the question where it was stopped", async () => {
    const dir = home(); expect((await run(dir, ["", "2", "helper", "", "^C"])).stopped).toBe(true); expect(existsSync(join(dir, "fleet.yaml"))).toBe(false);
    const r = await run(dir, ["", "", ""]);
    expect(r.asked.map(q => q.slice(0, 24))).toEqual(["A setup that was stopped", "Enter path (or leave bla", "Install as system servic"]);
    expect(r.text).not.toContain("How will you use AgEnD?");   // a kept answer is one line, not the question again
    expect(r.text).toContain("Codex"); expect(r.text).toContain("helper → "); expect(yaml(dir)).toMatch(/helper:[\s\S]*backend: codex/);
  });
  it("stopped at the folder: the agent's name is kept, and Enter doesn't turn it into agent-1", async () => {
    const dir = home(); expect((await run(dir, ["", "1", "atlas", "^C"])).stopped).toBe(true); expect(progress(dir).answers).toMatchObject({ agentName: "atlas" }); expect(progress(dir).answers).not.toHaveProperty("agent");
    const r = await run(dir, ["", "", "", ""]); expect(r.asked.some(q => q.startsWith("Agent name"))).toBe(false); expect(r.asked[1]).toMatch(/^Project folder/);
    expect(r.text).toContain("Agent: atlas (from last time)"); expect(yaml(dir)).toContain("atlas:"); expect(yaml(dir)).not.toContain("agent-1");
  });
  it("a kept name that is no name for an agent is asked for again", async () => {
    const dir = home(); await run(dir, ["", "1", "atlas", "^C"]); const p = progress(dir); writeFileSync(join(dir, "setup-progress.json"), JSON.stringify({ ...p, answers: { ...p.answers, agentName: "../x" } }));
    expect((await run(dir, ["", "helper", "", "", ""])).asked[1]).toMatch(/^Agent name/); expect(yaml(dir)).toContain("helper:");
  });
  it("a bot: the checked token is in .env only, and is not asked for again while the group is still missing", async () => {
    const dir = home(); x.group.mockRejectedValueOnce(new Stopped("closed at the group step"));
    expect((await run(dir, ["2", "1", "1", TOKEN])).stopped).toBe(true);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(`AGEND_BOT_TOKEN=${TOKEN}\n`); expect(statSync(join(dir, ".env")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "setup-progress.json"), "utf8")).not.toContain(TOKEN);
    const r = await run(dir, ["", "", ""]); expect(r.asked.some(q => q.startsWith("Paste token"))).toBe(false); expect(r.text).not.toContain(TOKEN);
    expect(r.text).toContain("@demo_bot (from last time)"); expect(yaml(dir)).toContain("-100"); expect(yaml(dir)).not.toContain(TOKEN);
  });
  it("a bot answered in full is not asked about again; a token that no longer works is", async () => {
    const dir = home(); await run(dir, ["2", "1", "1", TOKEN, "^C"]); x.group.mockClear();
    const r = await run(dir, ["", "", ""]); expect(x.group).not.toHaveBeenCalled(); expect(r.asked).toHaveLength(3);
    const dir2 = home(); await run(dir2, ["2", "1", "1", TOKEN, "^C"]); x.bot.mockResolvedValueOnce({ valid: false, username: "" }).mockResolvedValueOnce({ valid: false, username: "" });
    expect((await run(dir2, ["", TOKEN, "", ""])).asked[1]).toMatch(/^Paste token/);
  });
  it("no: starts over and asks everything, the token too", async () => {
    const dir = home(); await run(dir, ["2", "1", "1", TOKEN, "^C"]);
    const r = await run(dir, ["n", "2", "1", "1", "^C"]); expect(r.asked.at(-1)).toMatch(/^Paste token/); expect(progress(dir).answers).toEqual({ mode: "bot", backend: "claude-code", channels: ["telegram"] });
  });
});

describe("stopped after the files were written", () => {
  const written = async () => { const dir = home(); expect((await run(dir, ["", "1", "helper", "", "", "^C"])).stopped).toBe(true); expect(existsSync(join(dir, "fleet.yaml"))).toBe(true); return dir; };
  it("goes on with the service and the last step; fleet.yaml stays as it is", async () => {
    const dir = await written(), before = yaml(dir), r = await run(dir, ["", ""]);
    expect(r.asked.map(q => q.slice(0, 22))).toEqual(["Your last setup isn't ", "Install as system serv"]); expect(yaml(dir)).toBe(before); expect(x.finish).toHaveBeenCalledOnce();
  });
  it("no: the menu for an existing fleet, as before", async () => {
    const r = await run(await written(), ["n", "5"]); expect(r.text).toContain("fleet.yaml already exists."); expect(r.text).toContain("═══ Done ═══"); expect(x.finish).not.toHaveBeenCalled();
  });
  it("complete, or set up before this version: straight to the menu", async () => {
    const dir = await written(); const p = progress(dir); writeFileSync(join(dir, "setup-progress.json"), JSON.stringify({ ...p, answeredAt: "2026-12-24T00:00:00Z" }));
    expect((await run(dir, ["5"])).asked).toHaveLength(1);
    const old = home(); writeFileSync(join(old, "fleet.yaml"), "instances: {}\n"); expect((await run(old, ["5"])).asked).toHaveLength(1); expect(existsSync(join(old, "setup-progress.json"))).toBe(false);
  });
});

describe("the Discord step, stopped between its IDs (M-5507)", () => {
  const G = "900000000000000001", G2 = "900000000000000002", U = "900000000000000007", C = "900000000000000009", DC = "discord.token.one";
  // After the IDs: project folders (none), ClassicBot (no), the service.
  const START = ["2", "1", "2", DC], asks = (r: { asked: string[] }) => r.asked.filter(q => /Paste|Choose|Is this/.test(q)).map(q => q.replace(/ .*?(Guild ID|user ID|Channel ID|bot token).*/, " $1"));
  const done = (dir: string) => { expect(yaml(dir)).toContain(G); expect(yaml(dir)).toContain(U); expect(yaml(dir)).toContain(C); expect(progress(dir).answers).toBeUndefined(); expect(readFileSync(join(dir, ".env"), "utf8")).toContain(`AGEND_DISCORD_TOKEN=${DC}\n`); };
  it("after the token: asks for all three IDs, not the token", async () => {
    const dir = home(); expect((await run(dir, [...START, "^C"])).stopped).toBe(true); const r = await run(dir, ["", G, U, C, "", "n", ""]);
    expect(asks(r)).toEqual(["Paste Guild ID", "Paste user ID", "Paste Channel ID"]); done(dir);
  });
  it("after the server: asks for the user and the channel only", async () => {
    const dir = home(); await run(dir, [...START, G, "^C"]); expect(progress(dir).answers).toMatchObject({ discord: { groupId: G } });
    const r = await run(dir, ["", U, C, "", "n", ""]); expect(asks(r)).toEqual(["Paste user ID", "Paste Channel ID"]); expect(r.text).toContain(`Guild: ${G} (from last time)`); done(dir);
  });
  it("after the user: asks for the channel only, and doesn't watch the server for the account again", async () => {
    const dir = home(); await run(dir, [...START, G, U, "^C"]); expect(progress(dir).answers).toMatchObject({ discord: { groupId: G, userId: U } }); x.seen.mockClear();
    const r = await run(dir, ["", C, "", "n", ""]); expect(asks(r)).toEqual(["Paste Channel ID"]); expect(r.text).toContain(`User: ${U} (from last time)`); expect(x.seen).not.toHaveBeenCalled(); done(dir);
  });
  it("after the channel: asks nothing of the Discord step, and its IDs are kept once", async () => {
    const dir = home(); await run(dir, [...START, G, U, C, "^C"]); expect(progress(dir).answers).not.toHaveProperty("discord"); expect(progress(dir).answers).toHaveProperty("platforms");
    expect(asks(await run(dir, ["", "", "n", ""]))).toEqual([]); done(dir);
  });
  it("a server chosen from several is kept by name; one the bot has left is asked for again", async () => {
    const dir = home(); x.guilds.mockResolvedValue([{ id: G2, name: "Other" }, { id: G, name: "Mine" }]); await run(dir, [...START, "2", "^C"]);
    const r = await run(dir, ["", "^C"]); expect(asks(r)).toEqual(["Paste user ID"]); expect(r.text).toContain(`Guild: Mine (${G}) (from last time)`);
    x.guilds.mockResolvedValue([{ id: G2, name: "Other" }]); const left = await run(dir, ["", "^C"]); expect(left.text).toContain(`Guild: Other (${G2})`); expect(left.text).not.toContain("Mine"); x.guilds.mockResolvedValue([]);
  });
  it("another bot gets none of the IDs, also when it is stopped right after its token", async () => {
    const dir = home(); await run(dir, [...START, G, U, "^C"]); writeFileSync(join(dir, ".env"), "AGEND_DISCORD_TOKEN=dead.one\n");
    expect(asks(await run(dir, ["", "discord.token.two", "^C"]))).toEqual(["Paste bot token", "Paste Guild ID"]); expect(progress(dir).answers).not.toHaveProperty("discord");
    expect(asks(await run(dir, ["", "^C"]))).toEqual(["Paste Guild ID"]);
  });
  it.each([["the bot's token", DC], ["a name", "My server"], ["nothing", ""], ["too few digits", "12345"], ["a leading zero", `0${G}`]])("%s at the server's question is refused with a hint, asked for again and written nowhere", async (_what, wrong) => {
    const dir = home(), files = () => ["setup-progress.json", "fleet.yaml"].map(f => existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "").join("\n");
    const stopped = await run(dir, [...START, wrong, "^C"]); expect(asks(stopped).slice(-3)).toEqual(["Paste bot token", "Paste Guild ID", "Paste Guild ID"]); expect(stopped.text).toContain("That isn't a Discord ID.");
    expect(progress(dir).answers).not.toHaveProperty("discord"); if (wrong) expect(files()).not.toContain(wrong);
    const r = await run(dir, ["", wrong, G, U, C, "", "n", ""]); expect(asks(r)).toEqual(["Paste Guild ID", "Paste Guild ID", "Paste user ID", "Paste Channel ID"]); if (wrong) expect(files()).not.toContain(wrong); done(dir);
  });
  it.each([["the bot's token", DC], ["a name", "general"], ["too few digits", "12345"]])("%s at the channel's question is refused the same way", async (_what, wrong) => {
    const dir = home(), files = () => ["setup-progress.json", "fleet.yaml"].map(f => existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "").join("\n");
    const stopped = await run(dir, [...START, G, U, wrong, "^C"]); expect(asks(stopped).slice(-2)).toEqual(["Paste Channel ID", "Paste Channel ID"]); expect(stopped.text).toContain("That isn't a Discord ID.");
    expect(progress(dir).answers).toMatchObject({ discord: { groupId: G, userId: U } }); expect(JSON.stringify(progress(dir).answers)).not.toContain(`"${wrong}"`);
    const r = await run(dir, ["", wrong, C, "", "n", ""]); expect(asks(r)).toEqual(["Paste Channel ID", "Paste Channel ID"]); expect(yaml(dir)).toContain(`general_channel_id: "${C}"`); expect(files()).not.toContain(DC); done(dir);
  });
  it("an answers file that holds something else as an ID: it isn't used, and is gone with the next answer", async () => {
    const dir = home(); await run(dir, [...START, G, U, "^C"]); const p = progress(dir), at = join(dir, "setup-progress.json");
    writeFileSync(at, JSON.stringify({ ...p, answers: { ...p.answers, discord: { groupId: DC, userId: U } } }));
    expect(asks(await run(dir, ["", G, "^C"]))).toEqual(["Paste Guild ID", "Paste Channel ID"]); expect(readFileSync(at, "utf8")).not.toContain(DC);
  });
  it("IDs of the wrong shape are asked for again; the file never holds the token", async () => {
    const dir = home(); await run(dir, [...START, G, U, "^C"]); expect(readFileSync(join(dir, "setup-progress.json"), "utf8")).not.toContain(DC);
    const p = progress(dir); writeFileSync(join(dir, "setup-progress.json"), JSON.stringify({ ...p, answers: { ...p.answers, discord: { groupId: 5, userId: "everyone" } } }));
    expect(asks(await run(dir, ["", G, U, "^C"]))).toEqual(["Paste Guild ID", "Paste user ID", "Paste Channel ID"]);
  });
});

describe("a service that can't be installed", () => {
  it("the last step is told which start works", async () => {
    x.activate.mockImplementationOnce(() => { throw Error("no bus"); }); await run(home(), ["", "1", "helper", "", "", ""]);
    expect(x.finish.mock.calls[0]![0]).toMatchObject({ startCommand: "agend fleet start --direct" }); expect(x.finish.mock.calls[0]![1]).toEqual({ fleetStarting: false });
  });
});

describe("replacing an existing fleet", () => {
  it("stopped halfway, the old fleet, its token and its state stay as they were", async () => {
    const dir = home(), old = "channel: { type: telegram, bot_token_env: AGEND_BOT_TOKEN, group_id: \"-1\" }\n"; writeFileSync(join(dir, "fleet.yaml"), old); writeFileSync(join(dir, ".env"), "AGEND_BOT_TOKEN=old\n");
    expect((await run(dir, ["4", "2", "1", "1", TOKEN, "^C"])).stopped).toBe(true);
    expect([yaml(dir), readFileSync(join(dir, ".env"), "utf8"), existsSync(join(dir, "setup-progress.json"))]).toEqual([old, "AGEND_BOT_TOKEN=old\n", false]);
  });
});
