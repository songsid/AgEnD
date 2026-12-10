/**
 * M-4350 — sub-topic chats phase 0 (docs/design/sub-topic-chats.md §3):
 * 1. create_instance records the authenticated creating agent as `created_by` (never from arguments);
 * 2. that agent may delete what it created, and tear down a deployment made of its instances;
 * 3. deleting an agent whose own worktree holds uncommitted work is refused before anything stops, unless the caller
 *    chose to discard it; AgEnD's own files in the worktree don't count. The branch and its commits always stay.
 * Real FleetManager and real git; agent starts are stubbed (no CLI, no tmux).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { worktreeChanges } from "../src/worktree-changes.js";
import { recordAgendWrite } from "../src/agend-written.js";
import { writeKiroAgent, writeTaggedKiroSteering } from "../src/backend/kiro-agent.js";
import { requestContextSkillText, requestContextSteeringText } from "../src/request-context-knowledge.js";

/** What AgEnD's sync writes: a bundled skill's SKILL.md, the manifest, kiro's core-rules.md (mode null: the shipped bytes). */
const SKILL = (name: string) => readFileSync(join("src", "general-knowledge", "skills", name, "SKILL.md"), "utf8");
const MANIFEST = (...names: string[]) => JSON.stringify(names, null, 2) + "\n";
const CORE_RULES = readFileSync(join("src", "general-knowledge", "steering", "core-rules.md"), "utf8");

const dirs: string[] = [];
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

/** A repo with one commit: a tracked AGENTS.md (no final newline), README and a tracked .mcp.json with a person's server. */
function repo(): string {
  const root = temp("agend-m4350-repo-"), r = join(root, "proj"); mkdirSync(r);
  git(r, "init", "-q", "-b", "main");
  writeFileSync(join(r, "README.md"), "hello\n");
  writeFileSync(join(r, "AGENTS.md"), "# Project rules\nBe kind.");
  writeFileSync(join(r, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "my-server" } } }, null, 2));
  git(r, "add", "-A"); git(r, "commit", "-q", "-m", "init");
  return r;
}

async function fleet(extra: Record<string, Record<string, unknown>> = {}) {
  const dataDir = temp("agend-m4350-fleet-");
  const configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, yaml.dump({
    instances: { lead: { working_directory: temp("agend-m4350-lead-"), tool_set: "coordinator" }, other: { working_directory: temp("agend-m4350-other-") },
      admin: { working_directory: temp("agend-m4350-admin-"), general_topic: true }, ...extra },
  }));
  const fm = new FleetManager(dataDir);
  vi.spyOn(fm as any, "startCliEnvProbeWorker").mockReturnValue({ promise: Promise.resolve(null), stopped: Promise.resolve(), terminate() {} });
  fm.loadConfig(configPath);
  vi.spyOn(fm, "createForumTopic").mockResolvedValue("901" as never);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  const saved = () => (yaml.load(readFileSync(configPath, "utf8")) as { instances: Record<string, Record<string, unknown>> }).instances;
  const call = async (tool: string, args: Record<string, unknown>, caller: string) => {
    let result: any, error: string | undefined;
    await outboundHandlers.get(tool)!(fm as never, args, (r, e) => { result = r; error = e; }, { instanceName: caller } as any);
    return { result, error };
  };
  return { fm, saved, call };
}

describe("created_by: written by the Fleet from the caller", () => {
  it("create_instance records the creating agent; arguments and update_instance_config can't set it", async () => {
    const { saved, call } = await fleet();
    const out = await call("create_instance", { directory: temp("agend-m4350-dir-"), created_by: "other" }, "lead");
    expect(out.error).toBeUndefined();
    const name = out.result.name as string;
    expect(saved()[name]!.created_by).toBe("lead");
    await call("update_instance_config", { name, config: { created_by: "other" } }, "lead");
    expect(saved()[name]!.created_by).toBe("lead");
    expect(saved().lead!.created_by).toBeUndefined();
  });
});

describe("delete_instance: self, General, or the agent that created it", () => {
  it("the creator may delete; another agent may not; General and the agent itself still may", async () => {
    const { saved, call } = await fleet();
    const made = async () => (await call("create_instance", { directory: temp("agend-m4350-dir-") }, "lead")).result.name as string;
    const a = await made();
    const denied = await call("delete_instance", { name: a }, "other");
    expect(denied.error).toBe("delete_instance denied: 'other' may delete only itself and the agents it created (General may delete any)");
    expect(saved()[a]).toBeDefined();
    expect((await call("delete_instance", { name: a }, "lead")).error).toBeUndefined();
    expect(saved()[a]).toBeUndefined();
    const b = await made();
    expect((await call("delete_instance", { name: b }, "admin")).error).toBeUndefined();
    const c = await made();
    expect((await call("delete_instance", { name: c }, c)).error).toBeUndefined();
    expect(Object.keys(saved()).sort()).toEqual(["admin", "lead", "other"]);
  });

  it("#5082 review F1: a removed creator's name, given to a new agent, brings no authority over what the old one made", async () => {
    const { saved, call } = await fleet();
    const mid = (await call("create_instance", { directory: temp("agend-m4350-dir-"), topic_name: "mid" }, "lead")).result.name as string;
    const child = (await call("create_instance", { directory: temp("agend-m4350-dir-") }, mid)).result.name as string;
    expect(saved()[child]!.created_by).toBe(mid);
    expect((await call("delete_instance", { name: mid }, "lead")).error).toBeUndefined();
    expect(saved()[child]!.created_by, "cleared with its creator").toBeUndefined();
    const again = (await call("create_instance", { directory: temp("agend-m4350-dir-"), topic_name: "mid" }, "other")).result.name as string;
    expect(again).toBe(mid);
    expect((await call("delete_instance", { name: child }, again)).error).toMatch(/denied/);
    expect(saved()[child]).toBeDefined();
  });

  it("#5082 review F1: an older deployed_by naming a removed agent goes too", async () => {
    const { saved, call } = await fleet({ dep: { working_directory: temp("agend-m4350-dep-"), deployed_by: "other" } });
    expect((await call("delete_instance", { name: "other" }, "admin")).error).toBeUndefined();
    expect(saved().dep!.deployed_by).toBeUndefined();
  });

  it("an older entry's deployed_by still counts as its creator", async () => {
    const { saved, call } = await fleet({ old: { working_directory: temp("agend-m4350-old-"), deployed_by: "lead" } });
    expect((await call("delete_instance", { name: "old" }, "other")).error).toMatch(/denied/);
    expect((await call("delete_instance", { name: "old" }, "lead")).error).toBeUndefined();
    expect(saved().old).toBeUndefined();
  });

  it("teardown_deployment: a deployment whose agents the caller created with create_instance is its to tear down", async () => {
    const { saved, call } = await fleet();
    for (let i = 0; i < 2; i++) await call("create_instance", { directory: temp("agend-m4350-dir-"), tags: ["deployment:pack"] }, "lead");
    expect((await call("teardown_deployment", { name: "pack" }, "other")).error).toMatch(/only the agent that deployed/);
    expect((await call("teardown_deployment", { name: "pack" }, "lead")).error).toBeUndefined();
    expect(Object.keys(saved()).sort()).toEqual(["admin", "lead", "other"]);
  });
});

describe("deleting an agent with uncommitted work in its worktree", () => {
  async function withWorktree() {
    const r = repo(), f = await fleet();
    const out = await f.call("create_instance", { directory: r, branch: "feat/x" }, "lead");
    expect(out.error).toBeUndefined();
    const name = out.result.name as string, wt = f.saved()[name]!.working_directory as string;
    expect(wt).not.toBe(r);
    expect(existsSync(wt)).toBe(true);
    return { ...f, r, name, wt };
  }

  it("refuses before anything stops, says what and how; discard_changes deletes; the branch and its commits stay", async () => {
    const { fm, call, saved, r, name, wt } = await withWorktree();
    writeFileSync(join(wt, "notes.txt"), "work in progress\n");
    writeFileSync(join(wt, "README.md"), "hello, edited\n");
    git(wt, "add", "README.md"); git(wt, "commit", "-q", "-m", "keep me");
    writeFileSync(join(wt, "README.md"), "edited again\n");
    const stop = vi.spyOn(fm.lifecycle, "stop");
    const refused = await call("delete_instance", { name }, "lead");
    expect(refused.error).toBe(`delete_instance refused: ${name}: its worktree ${wt} has 2 uncommitted changes, so nothing was deleted. `
      + "Commit the work on its branch, or call again with discard_changes: true to discard it (its branch and commits stay).");
    expect(stop).not.toHaveBeenCalled();
    expect(saved()[name]).toBeDefined();
    expect(readFileSync(join(wt, "notes.txt"), "utf8")).toBe("work in progress\n");

    expect((await call("delete_instance", { name, discard_changes: true }, "lead")).error).toBeUndefined();
    expect(saved()[name]).toBeUndefined();
    expect(existsSync(wt)).toBe(false);
    expect(git(r, "log", "--format=%s", "feat/x").split("\n")[0]).toBe("keep me");
  });

  it("#5082 review: a refusal changes nothing in the fleet — its teams, schedules and Hub incarnation stay", async () => {
    const { fm, call, saved, name, wt } = await withWorktree();
    (fm.fleetConfig as any).teams = { crew: { members: [name, "lead"] } };
    const forgetHub = vi.spyOn(fm as any, "forgetHubAgentIncarnation");
    const schedules = (fm as any).scheduler ? vi.spyOn((fm as any).scheduler, "deleteByInstanceOrThread") : null;
    writeFileSync(join(wt, "notes.txt"), "mine\n");
    expect((await call("delete_instance", { name }, "lead")).error).toMatch(/refused/);
    expect((fm.fleetConfig as any).teams.crew.members).toEqual([name, "lead"]);
    expect(forgetHub).not.toHaveBeenCalled();
    if (schedules) expect(schedules).not.toHaveBeenCalled();
    expect(saved()[name]).toBeDefined();
  });

  it("#5082 review: work written while the agent stops is caught after it stopped — refused, the agent stopped and kept", async () => {
    const { fm, call, saved, name, wt } = await withWorktree();
    (fm.fleetConfig as any).teams = { crew: { members: [name, "lead"] } };
    const stop = vi.spyOn(fm.lifecycle, "stop").mockImplementation(async () => { writeFileSync(join(wt, "last-words.txt"), "written while stopping\n"); });
    const out = await call("delete_instance", { name }, "lead");
    expect(stop).toHaveBeenCalled();
    expect(out.error).toBe(`delete_instance refused: ${name}: its worktree ${wt} has 1 uncommitted change, so nothing was deleted. `
      + "Commit the work on its branch, or call again with discard_changes: true to discard it (its branch and commits stay).");
    expect(readFileSync(join(wt, "last-words.txt"), "utf8")).toBe("written while stopping\n");
    expect(saved()[name]).toBeDefined();
    expect((fm.fleetConfig as any).teams.crew.members).toEqual([name, "lead"]);
  });

  it("a worktree git can't read is refused as unknown, never deleted unasked", async () => {
    const { call, saved, name, wt } = await withWorktree();
    writeFileSync(join(wt, ".git"), "gitdir: /nowhere/at/all\n");
    expect((await call("delete_instance", { name }, "lead")).error).toBe(`delete_instance refused: ${name}: AgEnD couldn't read whether its worktree ${wt} `
      + "has uncommitted changes, so nothing was deleted. Commit the work on its branch, or call again with discard_changes: true to discard it (its branch and commits stay).");
    expect(saved()[name]).toBeDefined();
    expect(existsSync(wt)).toBe(true);
  });

  it("AgEnD's own files and blocks in the worktree don't count: the delete goes ahead", async () => {
    const { fm, call, saved, name, wt } = await withWorktree();
    const instanceDir = fm.getInstanceDir(name);
    // A managed skill and its manifest; the per-agent block in a tracked AGENTS.md (appended the way marker-utils does,
    // after a file with no final newline); AgEnD's MCP entry beside the person's in the tracked .mcp.json; kiro's own files.
    mkdirSync(join(wt, ".claude", "skills", "scheduling"), { recursive: true });
    writeFileSync(join(wt, ".claude", "skills", "scheduling", "SKILL.md"), SKILL("scheduling"));
    writeFileSync(join(wt, ".claude", "skills", ".agend-managed-skills.json"), MANIFEST("scheduling"));
    writeFileSync(join(wt, "AGENTS.md"), `# Project rules\nBe kind.\n\n<!-- AGEND:${name}:BEGIN -->\nfleet text\n<!-- AGEND:${name}:END -->\n`);
    writeFileSync(join(wt, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "my-server" },
      agend: { command: "/bin/bash", args: ["-c", "exec \"$AGEND_GROK_MCP_DIR/agend\""] } } }, null, 2));
    mkdirSync(join(wt, ".kiro", "agents"), { recursive: true });
    writeFileSync(join(wt, ".kiro", "agents", `agend-${name}-f.json`), "{}");
    mkdirSync(instanceDir, { recursive: true });          // kiro's wrappers live there; so does its record of writes
    recordAgendWrite(instanceDir, wt, join(wt, ".kiro", "agents", `agend-${name}-f.json`), "{}");
    mkdirSync(join(wt, ".kiro", "settings"), { recursive: true });
    writeFileSync(join(wt, ".kiro", "settings", "mcp.json"), JSON.stringify({ mcpServers: { [`agend-${name}`]: { command: join(instanceDir, "kiro-mcp-wrapper") } } }));
    expect(await worktreeChanges({ worktree_source: "x", working_directory: wt }, instanceDir)).toMatchObject({ path: wt, changes: 0 });
    expect((await call("delete_instance", { name }, "lead")).error).toBeUndefined();
    expect(saved()[name]).toBeUndefined();
    expect(existsSync(wt)).toBe(false);
  });

  it("an agent with no worktree of its own deletes as before", async () => {
    const { call, saved } = await fleet();
    const dir = temp("agend-m4350-plain-");
    const name = (await call("create_instance", { directory: dir }, "lead")).result.name as string;
    writeFileSync(join(dir, "notes.txt"), "mine");
    expect((await call("delete_instance", { name }, "lead")).error).toBeUndefined();
    expect(saved()[name]).toBeUndefined();
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("mine");
  });
});

describe("worktreeChanges: what counts", () => {
  async function wt() {
    const r = repo(), w = join(temp("agend-m4350-wt-"), "w");
    git(r, "worktree", "add", "-q", "-b", "b1", w);
    const at = (s?: string) => worktreeChanges({ worktree_source: r, working_directory: w }, "/srv/agend/instances/dev");
    return { r, w, at };
  }

  it("clean → 0; a person's untracked file, edit or deletion each count", async () => {
    const { w, at } = await wt();
    expect(await at()).toMatchObject({ path: w, changes: 0 });
    writeFileSync(join(w, "new.txt"), "x"); expect((await at())!.changes).toBe(1);
    rmSync(join(w, "README.md")); expect((await at())!.changes).toBe(2);
  });

  it("AGENTS.md: the block alone is AgEnD's; a person's line outside it counts; an untracked block-only file is AgEnD's", async () => {
    const { w, at } = await wt();
    const block = "<!-- AGEND:dev:BEGIN -->\nx\n<!-- AGEND:dev:END -->\n";
    writeFileSync(join(w, "AGENTS.md"), `# Project rules\nBe kind.\n\n${block}`); expect((await at())!.changes).toBe(0);
    writeFileSync(join(w, "AGENTS.md"), `# Project rules\nBe kind.\nAnd brave.\n\n${block}`); expect((await at())!.changes).toBe(1);
    writeFileSync(join(w, "AGENTS.md"), "# Project rules\nBe kind.");
    mkdirSync(join(w, ".agents")); writeFileSync(join(w, ".agents", "AGENTS.md"), block); expect((await at())!.changes).toBe(0);
    writeFileSync(join(w, ".agents", "AGENTS.md"), ""); expect((await at())!.changes).toBe(0);   // grok/muse leave it empty
    const role = "<!-- >>> agend:general-role — managed by AgEnD; edits inside this block are overwritten -->\nr\n<!-- <<< agend:general-role -->\n";
    writeFileSync(join(w, "CLAUDE.md"), role); expect((await at())!.changes).toBe(0);
  });

  it("MCP files: AgEnD's entries (naming its instance folder) are left out; the person's changes and unreadable JSON count", async () => {
    const { w, at } = await wt();
    const ours = { command: ["/srv/agend/instances/dev/opencode-mcp-agend"] };
    writeFileSync(join(w, "opencode.json"), JSON.stringify({ mcp: { "agend-dev": ours }, instructions: ["/srv/agend/instances/dev/fleet-instructions.md"] }));
    expect((await at())!.changes).toBe(0);
    writeFileSync(join(w, "opencode.json"), JSON.stringify({ mcp: { "agend-dev": ours }, theme: "dark" })); expect((await at())!.changes).toBe(1);
    writeFileSync(join(w, "opencode.json"), "{ not json"); expect((await at())!.changes).toBe(1);
    rmSync(join(w, "opencode.json"));
    writeFileSync(join(w, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "other-server" } } })); expect((await at())!.changes).toBe(1);
  });

  it("#5082 review: an entry naming another agent's folder that shares the prefix (dev-2 beside dev) is not this agent's", async () => {
    const { w, at } = await wt();
    writeFileSync(join(w, "opencode.json"), JSON.stringify({ mcp: { "agend-dev-2": { command: ["/srv/agend/instances/dev-2/opencode-mcp-agend"] } } }));
    expect((await at())!.changes).toBe(1);
    writeFileSync(join(w, "opencode.json"), JSON.stringify({ mcp: { "agend-dev": { command: ["x"], environment: { AGEND_INSTANCE_DIR: "/srv/agend/instances/dev" } } } }));
    expect((await at())!.changes, "the folder itself, as a whole value").toBe(0);
  });

  it("#5082 review r3: skills by content — a bundled skill's SKILL.md as AgEnD renders it is AgEnD's; edited, a person's own skill, a file beside it, or an altered manifest counts", async () => {
    const { w, at } = await wt();
    const skills = join(w, ".agents", "skills"); mkdirSync(join(skills, "scheduling"), { recursive: true }); mkdirSync(join(skills, "mine"));
    writeFileSync(join(skills, "scheduling", "SKILL.md"), SKILL("scheduling")); writeFileSync(join(skills, "mine", "SKILL.md"), "b");
    writeFileSync(join(skills, ".agend-managed-skills.json"), MANIFEST("scheduling"));
    expect((await at())!.changes, "only the person's own skill").toBe(1);
    writeFileSync(join(skills, "scheduling", "SKILL.md"), SKILL("scheduling") + "\nMy own note.\n");
    expect((await at())!.changes, "a hand edit to a published SKILL.md is the person's").toBe(2);
    writeFileSync(join(skills, "scheduling", "SKILL.md"), requestContextSkillText("cross-instance-messaging", SKILL("cross-instance-messaging"), "active"));
    expect((await at())!.changes, "another skill's text under this name").toBe(2);
    mkdirSync(join(skills, "cross-instance-messaging"));
    writeFileSync(join(skills, "cross-instance-messaging", "SKILL.md"), requestContextSkillText("cross-instance-messaging", SKILL("cross-instance-messaging"), "active"));
    writeFileSync(join(skills, "scheduling", "SKILL.md"), SKILL("scheduling"));
    writeFileSync(join(skills, ".agend-managed-skills.json"), MANIFEST("cross-instance-messaging", "scheduling"));
    expect((await at())!.changes, "a request-context rendering is AgEnD's too").toBe(1);
    writeFileSync(join(skills, "scheduling", "notes.md"), "my notes"); expect((await at())!.changes).toBe(2);
    writeFileSync(join(skills, ".agend-managed-skills.json"), MANIFEST("cross-instance-messaging", "mine", "scheduling"));
    expect((await at())!.changes, "a manifest claiming a name AgEnD doesn't ship").toBe(3);
  });

  it("#5082 review r3: kiro by content — core-rules.md as rendered, per-agent files only while their bytes are a recorded write (a .bak: an earlier one); staged copies are the person's", async () => {
    const { w, at } = await wt();
    mkdirSync(join(w, ".kiro", "steering"), { recursive: true }); mkdirSync(join(w, ".kiro", "agents"), { recursive: true });
    writeFileSync(join(w, ".kiro", "steering", "core-rules.md"), requestContextSteeringText(CORE_RULES, "draining"));
    expect((await at())!.changes).toBe(0);
    writeFileSync(join(w, ".kiro", "steering", "core-rules.md"), CORE_RULES + "mine\n"); expect((await at())!.changes).toBe(1);
    writeFileSync(join(w, ".kiro", "steering", "core-rules.md"), CORE_RULES);
    const agent = join(w, ".kiro", "agents", "agend-dev.json"), steering = join(w, ".kiro", "steering", "agend-dev.md");
    writeFileSync(agent, '{"v":2}'); writeFileSync(`${agent}.bak`, '{"v":1}'); writeFileSync(steering, "<!-- agend-agent:x -->\nhi");
    expect((await at())!.changes, "nothing recorded: the person's").toBe(3);
    const ledger = temp("agend-m4350-ledger-");
    const atDir = () => worktreeChanges({ worktree_source: "x", working_directory: w }, ledger);
    recordAgendWrite(ledger, w, agent, '{"v":1}'); recordAgendWrite(ledger, w, agent, '{"v":2}'); recordAgendWrite(ledger, w, steering, "<!-- agend-agent:x -->\nhi");
    expect((await atDir())!.changes).toBe(0);
    writeFileSync(steering, "<!-- agend-agent:x -->\nhi, edited"); expect((await atDir())!.changes, "a hand edit under the tag").toBe(1);
    writeFileSync(steering, "<!-- agend-agent:x -->\nhi");
    writeFileSync(`${agent}.bak`, '{"v":0}'); expect((await atDir())!.changes, "a .bak AgEnD never wrote").toBe(1);
    writeFileSync(`${agent}.bak`, '{"v":1}');
    git(w, "add", "-f", ".kiro/steering/core-rules.md"); expect((await atDir())!.changes, "staged: the person's").toBe(1);
  });

  it("#5082 review r3: kiro's real writers record what they write — its agent and steering files are AgEnD's until edited", async () => {
    const { w } = await wt();
    const instanceDir = temp("agend-m4350-kiro-inst-");
    const spec = { workingDirectory: w, instance: "dev", fleet: "f", instanceDir, serverNames: ["agend"] };
    const agentFile = writeKiroAgent(spec, "Be useful.");
    expect(writeTaggedKiroSteering(spec, "Be useful.")).toBe("written");
    const atKiro = () => worktreeChanges({ worktree_source: "x", working_directory: w }, instanceDir);
    expect((await atKiro())!.changes).toBe(0);
    appendFileSync(agentFile, " ");
    expect((await atKiro())!.changes).toBe(1);
  });

  it("#5082 review: a staged edit counts even when the worktree copy was put back (instructions and MCP files)", async () => {
    const { w, at } = await wt();
    writeFileSync(join(w, "AGENTS.md"), "# Project rules\nBe kind.\nStaged rule."); git(w, "add", "AGENTS.md");
    writeFileSync(join(w, "AGENTS.md"), "# Project rules\nBe kind.");
    expect((await at())!.changes).toBe(1);
    git(w, "reset", "-q", "AGENTS.md"); expect((await at())!.changes).toBe(0);
    writeFileSync(join(w, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "staged-server" } } })); git(w, "add", ".mcp.json");
    writeFileSync(join(w, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "my-server" } } }, null, 2));
    expect((await at())!.changes).toBe(1);
    git(w, "reset", "-q", ".mcp.json");
    // A new instruction file staged with a person's text counts; staged with AgEnD's block alone it doesn't.
    writeFileSync(join(w, "CLAUDE.md"), "Mine."); git(w, "add", "CLAUDE.md"); writeFileSync(join(w, "CLAUDE.md"), "");
    expect((await at())!.changes).toBe(1);
  });

  it("a deleted file counts even where AgEnD's own files live (a tracked managed SKILL.md, kiro's core rules)", async () => {
    const r = repo(); mkdirSync(join(r, ".kiro", "steering"), { recursive: true }); writeFileSync(join(r, ".kiro", "steering", "core-rules.md"), "rules");
    mkdirSync(join(r, ".claude", "skills", "kept"), { recursive: true }); writeFileSync(join(r, ".claude", "skills", "kept", "SKILL.md"), "s");
    writeFileSync(join(r, ".claude", "skills", ".agend-managed-skills.json"), JSON.stringify(["kept"]));
    git(r, "add", "-A"); git(r, "commit", "-q", "-m", "tracked");
    const w = join(temp("agend-m4350-wt-"), "w"); git(r, "worktree", "add", "-q", "-b", "b2", w);
    const at = () => worktreeChanges({ worktree_source: r, working_directory: w }, "/srv/agend/instances/dev");
    expect((await at())!.changes).toBe(0);
    rmSync(join(w, ".kiro", "steering", "core-rules.md")); rmSync(join(w, ".claude", "skills", "kept", "SKILL.md"));
    expect((await at())!.changes).toBe(2);
  });

  it("ignored files don't count, as git's own clean worktree (build output, dependencies)", async () => {
    const { w, at } = await wt();
    writeFileSync(join(w, ".gitignore"), "dist/\n"); git(w, "add", ".gitignore"); git(w, "commit", "-q", "-m", "ignore");
    mkdirSync(join(w, "dist")); writeFileSync(join(w, "dist", "out.js"), "x");
    expect((await at())!.changes).toBe(0);
  });

  it("no worktree of its own, or its folder gone → null; a folder git can't read → changes null", async () => {
    const { w } = await wt();
    expect(await worktreeChanges({ working_directory: w }, "/x")).toBeNull();
    expect(await worktreeChanges({ worktree_source: "/r", working_directory: join(w, "gone") }, "/x")).toBeNull();
    const notGit = temp("agend-m4350-notgit-");
    expect(await worktreeChanges({ worktree_source: "/r", working_directory: notGit }, "/x")).toEqual({ path: notGit, changes: null });
  });
});
