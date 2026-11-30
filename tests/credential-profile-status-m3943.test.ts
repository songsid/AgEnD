/**
 * M-3943: every agent's account (credential profile) on /status, the web status report and MCP — fleet instances and
 * ClassicBot rooms alike. "default" is the backend's shared login; a backend without profiles shows none.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { TopicCommands } from "../src/topic-commands.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { ListInstancesArgs } from "../src/outbound-schemas.js";

const roots: string[] = [];
afterEach(() => {
  setLocale("en");
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("FleetManager.credentialProfileLabel", () => {
  const fm = (extra: Record<string, unknown> = {}) => Object.assign(Object.create(FleetManager.prototype), {
    lifecycle: { daemons: new Map() },
    fleetConfig: { defaults: { backend_options: { codex: { credential_profile: "team" } } }, instances: {
      own: { backend: "claude-code", backend_options: { "claude-code": { credential_profile: "work" } } },
      shared: { backend: "claude-code" },
      inherits: { backend: "codex" },
      grok: { backend: "grok", backend_options: { grok: { credential_profile: "work" } } },
      win: { backend: "claude-code", runtime: "windows", machine_id: "m1", backend_options: { "claude-code": { credential_profile: "laptop" } } },
      winShared: { backend: "claude-code", runtime: "windows", machine_id: "m1" },
      winGrok: { backend: "grok", runtime: "windows", machine_id: "m1" },
      winBad: { backend: "claude-code", runtime: "windows", backend_options: { "claude-code": { credential_profile: "laptop" } } },
    } },
    ...extra,
  });

  it("fleet.yaml: its own profile, the defaults' profile, default for the shared login, null without profiles", () => {
    const f = fm();
    expect(f.credentialProfileLabel("own", "claude-code")).toBe("work");
    expect(f.credentialProfileLabel("shared", "claude-code")).toBe("default");
    expect(f.credentialProfileLabel("inherits", "codex"), "fleet defaults' profile").toBe("team");
    expect(f.credentialProfileLabel("grok", "grok"), "grok has no profiles: the option is ignored").toBeNull();
  });

  it("a Windows agent: the profile kept on its paired Runtime computer", () => {
    const f = fm();
    expect(f.credentialProfileLabel("win", "claude-code")).toBe("laptop");
    expect(f.credentialProfileLabel("winShared", "claude-code")).toBe("default");
    expect(f.credentialProfileLabel("winGrok", "grok")).toBeNull();
    expect(f.credentialProfileLabel("winBad", "claude-code"), "a profile without its paired computer cannot launch").toBe("invalid");
  });

  it("a ClassicBot room: launched, configured, shared, or invalid (which cannot launch)", () => {
    const profiles: Record<string, unknown> = {
      "room-work": { state: "profile", name: "work" },
      "room-shared": { state: "shared" },
      "room-bad": { state: "invalid", reason: "bad name" },
    };
    const f = fm({
      classicChannels: {
        getBackendByInstance: () => "claude-code",
        getCredentialProfileByInstance: (n: string) => profiles[n],
      },
    });
    f.lifecycle.daemons.set("room-running", { getConfigSnapshot: () => ({ backend: "claude-code", backend_options: { "claude-code": { credential_profile: "launched" } } }) });
    expect(f.credentialProfileLabel("room-running", "claude-code")).toBe("launched");
    expect(f.credentialProfileLabel("room-work", "claude-code")).toBe("work");
    expect(f.credentialProfileLabel("room-shared", "claude-code")).toBe("default");
    expect(f.credentialProfileLabel("room-bad", "claude-code")).toBe("invalid");
  });
});

function statusCommands() {
  const dir = mkdtempSync(join(tmpdir(), "agend-status-profile-"));
  roots.push(dir);
  const labels: Record<string, string | null> = { worker: "work", helper: "default", room: "team", grok: null };
  const calls: Array<[string, string | undefined]> = [];
  const commands = new TopicCommands({
    dataDir: dir,
    fleetConfig: { defaults: {}, instances: {
      worker: { backend: "codex", working_directory: dir },
      helper: { backend: "codex", working_directory: dir },
      grok: { backend: "grok", working_directory: dir },
    } },
    classicChannels: { getAll: () => [{ instanceName: "room" }], getBackendByInstance: () => "claude-code" },
    getInstanceStatus: () => "running",
    getInstanceExecutionState: () => "idle",
    modelDisplayForInstance: () => "example-model",
    credentialProfileLabel: (name: string, backend?: string) => { calls.push([name, backend]); return labels[name] ?? null; },
  } as any);
  return { commands, calls };
}

describe("/status: a Profile column after Backend", () => {
  it.each(["en", "zh-TW"] as const)("the platform text shows each agent's profile, rooms included (%s)", async lang => {
    setLocale(lang);
    const { commands, calls } = statusCommands();
    const text = await commands.getStatusText();
    const table = text.split("\n").filter(line => line.startsWith("|"));
    const cells = (line: string) => line.split("|").slice(1, -1).map(value => value.trim());
    expect(cells(table[0])[2]).toBe(lang === "en" ? "Profile" : "帳號設定檔");
    expect(cells(table[1]), "the separator matches the header").toHaveLength(cells(table[0]).length);
    const byName = Object.fromEntries(table.slice(2).map(line => [cells(line)[0], cells(line)]));
    expect(byName.worker.slice(0, 3)).toEqual(["worker", "codex", "work"]);
    expect(byName.helper[2]).toBe("default");
    expect(byName.room.slice(0, 3), "a ClassicBot room").toEqual(["room", "claude-code", "team"]);
    expect(byName.grok[2], "a backend without profiles").toBe("-");
    expect(calls).toContainEqual(["room", "claude-code"]);
  });

  it("the web report carries the same column, with State still last and its icon stripped", async () => {
    const { commands } = statusCommands();
    const { report } = await commands.getWebReport("status", "en");
    expect(report.columns).toEqual(["Instance", "Backend", "Profile", "Model", "Ctx", "Effort", "State"]);
    const worker = report.rows.find(row => row[0] === "worker")!;
    expect(worker).toEqual(["worker", "codex", "work", "example-model", "-", "-", "idle"]);
    expect(report.rows.find(row => row[0] === "room")![2]).toBe("team");
  });
});

function mcpContext(instances: Record<string, any>, labels: Record<string, string | null>, classic: Array<{ instanceName: string; channelId: string; name: string }> = []) {
  return {
    dataDir: "/mock/agend",
    fleetConfig: { defaults: { backend: "claude-code" }, instances },
    logger: { info() {}, warn() {}, error() {} },
    lifecycle: { daemons: new Map(), isPaused: () => false, has: () => false, getLastPausedAt: () => null },
    sessionRegistry: new Map(),
    classicChannels: {
      getAll: () => classic,
      getChannelIdByInstance: (n: string) => classic.find(ch => ch.instanceName === n)?.channelId,
      getBackendByInstance: () => "claude-code",
      getModel: () => undefined,
    },
    lastActivityMs: () => 0,
    getInstanceExecutionState: () => null,
    resolveInstanceModel: () => ({ model: "default", source: "unresolved", display: "default" }),
    credentialProfileLabel: (name: string) => labels[name] ?? null,
  };
}

async function call(tool: string, ctx: unknown, args: Record<string, unknown>): Promise<any> {
  let result: any, error: any;
  await outboundHandlers.get(tool)!(ctx as any, args, (r: unknown, e?: unknown) => { result = r; error = e; },
    { instanceName: "caller", requestId: 1, fleetRequestId: undefined, senderSessionName: undefined } as any);
  if (error) throw new Error(String(error));
  return result;
}

describe("MCP: list_instances and describe_instance name the profile", () => {
  const instances = {
    a: { working_directory: "/a", backend: "claude-code" },
    b: { working_directory: "/b", backend: "claude-code" },
    c: { working_directory: "/c", backend: "grok" },
  };
  const labels = { a: "work", b: "default", c: null, room: "work" };
  const classic = [{ instanceName: "room", channelId: "123", name: "lobby" }];

  it("each row carries credential_profile, ClassicBot rooms included", async () => {
    const result = await call("list_instances", mcpContext(instances, labels, classic), {});
    const by = Object.fromEntries(result.instances.map((i: any) => [i.name, i.credential_profile]));
    expect(by).toEqual({ a: "work", b: "default", c: null, room: "work" });
  });

  it("filters by profile: an exact name, or default for the shared login", async () => {
    const ctx = mcpContext(instances, labels, classic);
    expect((await call("list_instances", ctx, { credential_profile: "work" })).instances.map((i: any) => i.name)).toEqual(["a", "room"]);
    expect((await call("list_instances", ctx, { credential_profile: "default" })).instances.map((i: any) => i.name)).toEqual(["b"]);
    expect((await call("list_instances", ctx, { credential_profile: "work", backend: "grok" })).instances).toEqual([]);
    expect(ListInstancesArgs.safeParse({ credential_profile: 3 }).success).toBe(false);
  });

  it("the summary tier counts names an object would inherit (constructor, toString, __proto__) from zero", async () => {
    const names = ["constructor", "constructor", "toString", "hasOwnProperty", "__proto__", "work"];
    const many: Record<string, any> = {}, manyLabels: Record<string, string | null> = {};
    for (let i = 0; i < 400; i++) {
      many[`agent-${i}`] = { working_directory: `/w/${"p".repeat(40)}-${i}`, backend: "claude-code", description: "d".repeat(200),
        ...(i < names.length ? { tags: [names[i]] } : {}) };
      manyLabels[`agent-${i}`] = i < names.length ? names[i] : null;
    }
    const summary = await call("list_instances", mcpContext(many, manyLabels), {});
    expect(summary.total, "summary tier").toBe(400);
    const counts = (o: Record<string, number>) => JSON.parse(JSON.stringify(o));
    expect(counts(summary.by_profile)).toEqual({ constructor: 2, toString: 1, hasOwnProperty: 1, ["__proto__"]: 1, work: 1 });
    expect(counts(summary.by_tag)).toEqual({ constructor: 2, toString: 1, hasOwnProperty: 1, ["__proto__"]: 1, work: 1 });
    expect(counts(summary.by_backend)).toEqual({ "claude-code": 400 });
  });

  it("the compact tier keeps the profile and the summary tier counts by profile", async () => {
    const many: Record<string, any> = {}, manyLabels: Record<string, string | null> = {};
    for (let i = 0; i < 400; i++) {
      many[`agent-${i}`] = { working_directory: `/w/${"p".repeat(40)}-${i}`, backend: "claude-code", description: "d".repeat(200) };
      manyLabels[`agent-${i}`] = i % 4 === 0 ? "work" : i % 4 === 1 ? null : "default";
    }
    const summary = await call("list_instances", mcpContext(many, manyLabels), {});
    expect(summary.by_profile).toEqual({ work: 100, default: 200 });
    expect(summary._guidance).toContain("credential_profile");

    const some: Record<string, any> = {};
    for (let i = 0; i < 30; i++) some[`agent-${i}`] = { working_directory: `/w/${i}`, backend: "claude-code", description: "d".repeat(300) };
    const compact = await call("list_instances", mcpContext(some, { "agent-0": "work" }), {});
    expect(compact._guidance, "compact tier").toBeDefined();
    expect(compact.instances[0]).not.toHaveProperty("description");
    expect(compact.instances.find((i: any) => i.name === "agent-0").credential_profile).toBe("work");
    expect(compact.instances.find((i: any) => i.name === "agent-1").credential_profile).toBeNull();
  });

  it("describe_instance names it for a fleet agent and a ClassicBot room", async () => {
    const ctx = mcpContext(instances, labels, classic);
    expect((await call("describe_instance", ctx, { name: "a" })).credential_profile).toBe("work");
    expect((await call("describe_instance", ctx, { name: "c" })).credential_profile).toBeNull();
    const room = await call("describe_instance", ctx, { name: "room" });
    expect(room.kind).toBe("classic");
    expect(room.credential_profile).toBe("work");
  });
});
