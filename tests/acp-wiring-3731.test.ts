/**
 * #3731 review section 5, PR C: `cli_adapter: acp` wired for grok and antigravity. What this file pins:
 *  - only grok and antigravity take `acp`; any other backend or value is refused, and `acp` that cannot start never becomes tmux;
 *  - POST /ui/permission takes a fleet admin's answer named by the step id AgEnD gave the request (review must-fix 2);
 *  - asking for permission is gated by release: `skipPermissions: false` on a release not verified to ask is not started;
 *  - a waiting permission request is a "permission" item under Needs you;
 *  - a sub-topic of an ACP agent is ACP, with the parent's permission policy, through `selectAdapter`, and its permission card goes to the
 *    dashboard (its own chat), never the parent's group.
 */
import { createServer, request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { ADAPTER_BACKENDS, cliAdapterProblem } from "../src/adapters/config.js";
import { selectAdapter, UnsupportedAdapterError } from "../src/adapters/select.js";
import { AcpAdapter, AcpPermissionsUnverifiedError, AcpVersionRefusedError } from "../src/adapters/acp/acp-adapter.js";
import { UnsupportedCliError } from "../src/backend/types.js";
import { AcpRunner } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE, GROK_PROFILE, checkVersion, cliList, cliText, type AcpProfile } from "../src/adapters/acp/profiles.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { countNeeds, isRead, occurrence, personalNotice } from "/assets/needs-read.js";
import { AcpStepStore } from "../src/adapters/acp/steps.js";
import { UpdateTranslator } from "../src/adapters/acp/translate.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { FleetManager } from "../src/fleet-manager.js";
import type { SubTopicRecord } from "../src/sub-topic.js";
import { SubTopicController } from "../src/sub-topic-controller.js";
import type { InstanceConfig } from "../src/types.js";

const backendFactory = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../src/backend/factory.js", async original => {
  const real = await original<typeof import("../src/backend/factory.js")>();
  return { ...real, createBackend: (...args: Parameters<typeof real.createBackend>) => { backendFactory.calls++; return real.createBackend(...args); } };
});

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const servers: Server[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acp-c-")); dirs.push(d); return d; };
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  backendFactory.calls = 0;
});

describe("which backends take cli_adapter: acp", () => {
  it("grok and antigravity only; every other backend, an unknown value and defaults.cli_adapter: acp are refused", () => {
    expect(ADAPTER_BACKENDS.acp).toEqual(["grok", "antigravity"]);
    for (const backend of ["grok", "antigravity"]) expect(cliAdapterProblem("acp", backend)).toBeNull();
    for (const backend of ["claude-code", "codex", "opencode", "kiro-cli", "muse"]) expect(cliAdapterProblem("acp", backend)).toMatch(/not supported yet for backend/);
    expect(cliAdapterProblem("stream-json", "grok")).toMatch(/is not supported yet/);
    expect(cliAdapterProblem("acp", undefined)).toMatch(/without a backend/);
    expect(validateFleetConfig({ defaults: { cli_adapter: "acp" }, instances: {} }).errors.map(e => e.path)).toEqual(["defaults.cli_adapter"]);
    expect(validateFleetConfig({ instances: { a: { working_directory: "/tmp/a", backend: "claude-code", cli_adapter: "acp" } } }).errors.map(e => e.path)).toEqual(["instances.a.cli_adapter"]);
  });

  it("selectAdapter builds the ACP adapter for acp, the tmux one otherwise, and never the other when the chosen one fails", () => {
    const acpBuilt = { id: "acp", capabilities: { paneView: false }, runner: {} } as never;
    const tmux = vi.fn(() => { throw new Error("tmux must not be built"); });
    expect(selectAdapter("grok", { cli_adapter: "acp" }, { tmux, acp: () => acpBuilt })).toBe(acpBuilt);
    expect(tmux).not.toHaveBeenCalled();
    // The ACP adapter cannot be built (no binary, no profile): the start fails with that reason, never as tmux.
    expect(() => selectAdapter("antigravity", { cli_adapter: "acp" }, { tmux, acp: () => { throw new Error("cli_adapter: acp needs the agy binary"); } })).toThrow(/needs the agy binary/);
    expect(tmux).not.toHaveBeenCalled();
    // Another backend with acp: refused before either is built.
    const acp = vi.fn();
    expect(() => selectAdapter("claude-code", { cli_adapter: "acp" }, { tmux, acp })).toThrow(UnsupportedAdapterError);
    expect([tmux.mock.calls.length, acp.mock.calls.length]).toEqual([0, 0]);
  });
});

describe("POST /ui/permission", () => {
  async function serve(answer: WebApiContext["answerAcpPermission"]) {
    const token = "permission-route-token", sessions = new WebSessionStore({});
    const ctx = { webToken: token, webSessions: sessions, answerAcpPermission: answer, logger } as unknown as WebApiContext;
    const server = createServer((req, res) => { if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); } });
    servers.push(server); await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const as = (tier: "admin" | "read") => { const m = sessions.create({ tier, surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
      return { cookie: `agend_session=${m.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(m.sessionId), "content-type": "application/json" } as Record<string, string>; };
    const call = (headers: Record<string, string>, body: unknown) => new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body));
      const r = request(`${origin}/ui/permission`, { method: "POST", headers: { ...headers, "content-length": String(data.length) } }, res => {
        const c: Buffer[] = []; res.on("data", x => c.push(x)); res.on("end", () => { const raw = Buffer.concat(c).toString(); resolve({ status: res.statusCode!, body: raw ? JSON.parse(raw) : null }); });
      }); r.on("error", reject); r.end(data);
    });
    return { as, call };
  }

  it("a fleet admin's answer is handed on by its step id; a read-only session, or a body that names only a request id, is refused", async () => {
    const answer = vi.fn((_i: string, _s: string, _d: "allow" | "deny" | "cancel"): string | null => null);
    const s = await serve(answer);
    expect((await s.call(s.as("read"), { instance: "w", step_id: "perm-0-t-1", decision: "allow" })).status).toBe(403);
    expect((await s.call(s.as("admin"), { instance: "w", request_id: "0", decision: "allow" })).status).toBe(400);
    expect((await s.call(s.as("admin"), { instance: "w", step_id: "perm-0-t-1", decision: "always" })).status).toBe(400);
    expect(answer).not.toHaveBeenCalled();
    expect(await s.call(s.as("admin"), { instance: "w", step_id: "perm-0-t-1", decision: "allow" })).toEqual({ status: 200, body: { ok: true } });
    expect(answer.mock.calls).toEqual([["w", "perm-0-t-1", "allow"]]);
  });

  it("the runner's refusal (gone, answered, another process's step) is the answer's, and nothing is applied", async () => {
    const s = await serve(() => "the agent process that asked has ended; the request is no longer waiting");
    expect(await s.call(s.as("admin"), { instance: "w", step_id: "perm-0-t-1", decision: "deny" })).toEqual({ status: 409, body: { error: "the agent process that asked has ended; the request is no longer waiting" } });
  });

  it("[P3] a long (>=50 char) plain request id produces a step id within the 64-char endpoint limit and is accepted by POST /ui/permission", async () => {
    const store = new AcpStepStore(tmp());
    store.beginTurn("12345678-42", "run");
    const longReqId = "s" + "a".repeat(55);
    store.apply({
      kind: "permission",
      requestId: longReqId,
      tool: { toolCallId: "c1", title: "Execute `ls`", kind: "execute" },
      options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "deny", name: "Deny", kind: "reject_once" }],
    }, 1);
    const stepId = store.pendingPermissions()[0]!.stepId;
    expect(stepId.length).toBeLessThanOrEqual(64);
    expect(stepId).toMatch(/^perm-[A-Za-z0-9_.:-]+$/);
    const answer = vi.fn((_i: string, _s: string, _d: "allow" | "deny" | "cancel"): string | null => null);
    const s = await serve(answer);
    expect(await s.call(s.as("admin"), { instance: "w", step_id: stepId, decision: "allow" })).toEqual({ status: 200, body: { ok: true } });
    expect(answer.mock.calls).toEqual([["w", stepId, "allow"]]);
  });
});

describe("asking for permission is gated by release (skipPermissions: false)", () => {
  const calls = (state: string): any[] => { try { return readFileSync(join(state, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  async function start(profile: AcpProfile, version: string, skipPermissions: boolean | undefined) {
    const dir = tmp(), state = tmp();
    const config = { working_directory: dir, backend: profile.backend, cli_adapter: "acp", ...(skipPermissions === undefined ? {} : { skipPermissions }) } as InstanceConfig;
    let runner!: AcpRunner;
    const adapter = new AcpAdapter({
      profile: { ...profile, args: () => [FAKE], versionOf: result => {
        // The fake reports agentInfo.version. Grok reports _meta.agentVersion, or omits it.
        const v = AGY_PROFILE.versionOf(result);
        return profile === GROK_PROFILE ? profile.versionOf(v ? { _meta: { agentVersion: v } } : {}) : v;
      } }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger,
      skipPermissions: skipPermissions !== false,
      env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: version },
      makeRunner: a => (runner = new AcpRunner(a, { name: "w", config, instanceDir: dir, topicMode: true, backend: profile.backend, logger })),
    });
    const outcome = await adapter.start().then(() => "started", (err: Error) => err);
    const methods = calls(state).map(c => c.in).filter(Boolean);
    await adapter.stop().catch(() => undefined);
    void runner;
    return { outcome, methods };
  }

  it.each(["1.0.122", ""])("manual Grok ACP refuses version %j before opening a session", async version => {
    const { outcome, methods } = await start(GROK_PROFILE, version, false);
    expect(outcome).toBeInstanceOf(AcpPermissionsUnverifiedError);
    expect(methods).toContain("initialize");
    expect(methods).not.toContain("session/new");
    expect(methods).not.toContain("session/load");
    expect(methods).not.toContain("session/prompt");
  }, 15000);

  it("agy 1.5.30 (asks for nothing) with skipPermissions: false is not started, before any session is opened, and says why", async () => {
    const r = await start(AGY_PROFILE, "1.5.30", false);
    expect(r.outcome).toBeInstanceOf(AcpPermissionsUnverifiedError);
    expect(r.outcome).toBeInstanceOf(UnsupportedCliError);                   // the fleet does not retry it: nothing changes until the configuration does
    expect((r.outcome as Error).message).toMatch(/agy 1\.5\.30 is not verified to ask for permission over ACP \(verified: 1\.5\.8–1\.5\.9\).*not started.*skipPermissions/);
    expect(r.methods).not.toContain("session/new");
    expect(r.methods).not.toContain("session/load");
  }, 15000);

  it("a refused start leaves no daemon.pid, so `agend ls` does not show the agent running", async () => {
    const dir = tmp(), state = tmp();
    const config = { working_directory: dir, backend: "antigravity", cli_adapter: "acp", skipPermissions: false } as InstanceConfig;
    let runner!: AcpRunner;
    new AcpAdapter({ profile: { ...AGY_PROFILE, args: () => [FAKE] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, skipPermissions: false,
      env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.30" },
      makeRunner: a => (runner = new AcpRunner(a, { name: "w", config, instanceDir: dir, topicMode: true, backend: "antigravity", logger })) });
    await expect(runner.start()).rejects.toBeInstanceOf(AcpPermissionsUnverifiedError);
    expect(existsSync(join(dir, "daemon.pid"))).toBe(false);
  }, 15000);

  it("the same release with permissions skipped (the default) starts; a release that asks starts with skipPermissions: false", async () => {
    expect((await start(AGY_PROFILE, "1.5.30", undefined)).outcome).toBe("started");
    expect((await start(AGY_PROFILE, "1.5.9", false)).outcome).toBe("started");
    expect((await start(GROK_PROFILE, "1.0.92", false)).outcome).toBe("started");
    expect((await start(GROK_PROFILE, "1.0.93", false)).outcome).toBeInstanceOf(AcpPermissionsUnverifiedError);   // newer than every fixture
    expect(new AcpVersionRefusedError("x")).toBeInstanceOf(UnsupportedCliError);    // a release below the floor is not retried either
  }, 30000);
});

describe("agy 1.5.27 and later call AgEnD's reply through call_mcp_tool (\"MCP Tool reply\")", () => {
  it.each(["1.5.29", "1.5.30", "1.5.31", "1.5.32", "1.6.1", "1.6.2", "1.6.3"])("agy %s: the recorded call is AgEnD's reply step, with its text as the anchor", version => {
    const rows = readFileSync(join(import.meta.dirname, "fixtures", "acp", `agy-${version}-agend-tool-no-permission.jsonl`), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter((r: any) => !r._about);
    const store = new AcpStepStore(tmp()), translate = new UpdateTranslator();
    store.beginTurn("t1", "reply OK");
    for (const r of rows) if (r.dir === "in" && r.frame?.method === "session/update") for (const e of translate.translate(r.frame.params.update)) store.apply(e);
    const tools = store.snapshot(undefined, { thoughts: false }).steps.filter(s => s.kind === "tool");
    expect(rows.some((r: any) => r.frame?.params?.update?.title === "MCP Tool reply")).toBe(true);
    expect(tools.filter(s => s.cat === "message").map(s => [s.tool, s.anchor?.replyText])).toEqual([["mcp__agend__reply", "OK"]]);
  });
});

describe("every text the CLI supplies leaves one line, masked and bounded", () => {
  const TOKEN = ["xai", "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ"].join("-");   // put together at run time: no literal key for the secret scan
  it("cliText and cliList: one line, the steps' masking, a bound", () => {
    expect(cliText(`line one\n  ${TOKEN}\n${"x".repeat(500)}`, 80)).not.toMatch(/\n|xai-abc/);
    expect(cliText(`a\n${TOKEN}`, 80)).toContain("[REDACTED]");
    expect(cliText("y".repeat(500), 80).length).toBeLessThanOrEqual(81);
    expect(cliText(undefined)).toBe("");
    expect(cliList(["low", `hi\n${TOKEN}`, ...Array(30).fill("m")])).not.toMatch(/\n|xai-abc/);
  });
  it("a version the CLI reports with a token and a line break: the refusal, the version warning and the unverified-start warning are one line and masked", async () => {
    const odd = `1.5.30\n${TOKEN}`;
    const v = checkVersion(AGY_PROFILE, { agentInfo: { version: odd } }) as { warning: string };
    expect(v.warning).not.toMatch(/\n|xai-abc/);
    const old = checkVersion(AGY_PROFILE, { agentInfo: { version: `1.4.0 ${TOKEN}` } }) as { ok: false; message: string };
    expect(old.message).not.toMatch(/xai-abc/);
    const dir = tmp(), state = tmp();
    const adapter = new AcpAdapter({ profile: { ...AGY_PROFILE, args: () => [FAKE] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, skipPermissions: false,
      env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: odd },
      makeRunner: a => new AcpRunner(a, { name: "w", config: { working_directory: dir, backend: "antigravity", cli_adapter: "acp", skipPermissions: false } as InstanceConfig, instanceDir: dir, topicMode: true, backend: "antigravity", logger }) });
    const err = await adapter.start().then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(AcpPermissionsUnverifiedError);
    expect(err!.message).not.toMatch(/\n|xai-abc/);
  }, 15000);
  it("a start that fails with the CLI's own words (its stderr) carries them one line and masked", async () => {
    const dir = tmp();
    const script = join(dir, "bad-agent.mjs");
    writeFileSync(script, `process.stderr.write("fatal: bad key ${TOKEN}\\nmore lines\\n"); process.exit(3);`);
    const adapter = new AcpAdapter({ profile: { ...AGY_PROFILE, args: () => [script] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger,
      env: { PATH: process.env.PATH }, makeRunner: a => new AcpRunner(a, { name: "w", config: { working_directory: dir, backend: "antigravity", cli_adapter: "acp" } as InstanceConfig, instanceDir: dir, topicMode: true, backend: "antigravity", logger }) });
    const err = await adapter.start().then(() => null, (e: Error) => e);
    expect(err).toBeTruthy();
    expect(err!.message).not.toMatch(/\n|xai-abc/);
  }, 15000);
});

describe("Needs you", () => {
  const prompt = (extra: Record<string, unknown>) => ({ nonce: "n1", prefix: "card-answer:", instance: "w", text: "🔐 w asks for permission to run a tool:\nPermission request: Execute `ls`",
    actions: [{ id: "opt-1", label: "Allow once" }, { id: "opt-2", label: "Deny" }, { id: "opt-3", label: "Cancel the turn" }], createdAt: 1, adapterId: "web", chatId: "web", ...extra });
  const awaiting = { name: "w", state: "awaiting_input", interaction: { kind: "permission", episode: null, owner: null, since: 1 }, interactionSummary: "" };
  it("an ACP agent's waiting permission request is one permission item with its buttons, not a question and not a terminal wait", () => {
    const items = deriveNeedsYou({ prompts: [prompt({ acpPermission: true })], instances: [awaiting] as never, deliveries: [], ownerOf: () => undefined });
    expect(items.map(i => [i.type, i.reason])).toEqual([["prompt", "permission"]]);
    expect(items[0]!.actions?.map(a => a.label)).toEqual(["Allow once", "Deny", "Cancel the turn"]);
  });
  it("marked read (#5629), it keeps its buttons and stays a decision; the next request is a new unread item", () => {
    const one = deriveNeedsYou({ prompts: [prompt({ acpPermission: true })], instances: [awaiting] as never, deliveries: [], ownerOf: () => undefined })[0]!;
    const two = deriveNeedsYou({ prompts: [prompt({ acpPermission: true, nonce: "n2" })], instances: [awaiting] as never, deliveries: [], ownerOf: () => undefined })[0]!;
    expect(personalNotice(one)).toBe(false);                  // "Mark as read", never "Got it": it is not hidden
    const { key, revision } = occurrence(one);
    expect(isRead(one, { [key]: revision })).toBe(true);
    expect(isRead(two, { [key]: revision })).toBe(false);
    expect(countNeeds({ needs: [one, two] }, { [key]: revision })).toBe(1);
  });
  it("another card stays a question", () => {
    expect(deriveNeedsYou({ prompts: [prompt({})], instances: [], deliveries: [], ownerOf: () => undefined }).map(i => i.reason)).toEqual(["question"]);
  });
});

describe("a sub-topic of an ACP agent", () => {
  const CHANNEL = "channel:\n  type: telegram\n  mode: topic\n  bot_token_env: T\n  group_id: -100\n  access: { mode: locked, allowed_users: [1] }\n";
  const record: SubTopicRecord = { title: "Fix", started_by: "Ann", started_at: "2026-12-14T00:00:00.000Z", state: "open", folder: "folder" };
  function fleet(parent: string, extra = CHANNEL, defaults = "") {
    const dataDir = tmp();
    vi.stubEnv("AGEND_HOME", dataDir);
    const configPath = join(dataDir, "fleet.yaml");
    const parentDir = join(dataDir, "parent"); mkdirSync(parentDir);
    writeFileSync(configPath, `${defaults}instances:\n  dev:\n    working_directory: ${parentDir}\n    topic_id: 5\n${parent}${extra}`);
    const fm = new FleetManager(dataDir) as any;
    fm.loadConfig(configPath);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
    vi.spyOn(fm, "saveFleetConfig").mockImplementation(() => {});
    return { fm, dataDir };
  }
  const create = async (fm: any, inherited: Partial<InstanceConfig>, dir: string) => {
    let result: unknown, error: string | undefined;
    await fm.lifecycle.handleCreate({ topic_name: "dev-sub1", description: "Fix", directory: dir }, (r: unknown, e?: string) => { result = r; error = e; },
      undefined, undefined, "dev", "dev", undefined, undefined, undefined, { parent: "dev", name: "dev-sub1", record, inherited });
    return { result, error };
  };

  it("takes the parent's cli_adapter and permission policy (the fleet default's, when that is where the parent has it)", async () => {
    for (const [parent, defaults] of [["    backend: grok\n    cli_adapter: acp\n    skipPermissions: false\n", ""], ["    backend: grok\n    cli_adapter: acp\n", "defaults:\n  skipPermissions: false\n"]] as const) {
      const h = fleet(parent, CHANNEL, defaults);
      // The fleet's own sub-topic host, its create stopped right where the child's settings are handed over.
      const host = h.fm.subTopicHost();
      let inherited: Partial<InstanceConfig> | undefined;
      host.create = async (_args: unknown, sub: { inherited: Partial<InstanceConfig> }) => { inherited = sub.inherited; return { error: "stopped by the test" }; };
      expect(await new SubTopicController(host).start({ parent: "dev", title: "Fix", startedBy: "Ann", summary: "s" })).toMatchObject({ error: "stopped by the test" });   // (the result also names its code)
      expect(inherited).toMatchObject({ backend: "grok", cli_adapter: "acp", skipPermissions: false });
    }
  });

  it("starts through selectAdapter as ACP; when ACP cannot start for it, the start fails with the reason and there is no tmux child", async () => {
    const h = fleet("    backend: grok\n    cli_adapter: acp\n    skipPermissions: false\n");
    vi.stubEnv("PATH", tmp());                                              // no grok binary here
    const acpBuilds = vi.spyOn(h.fm.lifecycle, "buildAcpAdapter");
    const folder = join(h.dataDir, "sub-topics", "dev-sub1"); mkdirSync(folder, { recursive: true });
    const r = await create(h.fm, { backend: "grok", cli_adapter: "acp", skipPermissions: false }, folder);
    expect(r.error).toMatch(/cli_adapter: acp needs the grok binary/);
    expect(acpBuilds).toHaveBeenCalledTimes(1);
    expect(acpBuilds.mock.calls[0]![0]).toMatchObject({ name: "dev-sub1", backendName: "grok", config: { cli_adapter: "acp", skipPermissions: false } });
    expect(backendFactory.calls).toBe(0);                                   // the tmux runner's backend was never made
    expect(h.fm.lifecycle.daemons.has("dev-sub1")).toBe(false);
    expect(h.fm.fleetConfig.instances["dev-sub1"]).toBeUndefined();          // rolled back: no child at all
  });

  it("its permission card goes to the dashboard (its own chat), admin-only — never to the parent's group; a terminal card also reaches the dashboard", async () => {
    const h = fleet("    backend: grok\n    cli_adapter: acp\n");
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", backend: "grok", cli_adapter: "acp", parent: "dev", sub_topic: record };
    const post = vi.spyOn(h.fm, "postNonceButtonPrompt").mockResolvedValue("nonce");
    const card = { kind: "question", identity: "acp-permission:perm-1", title: "Permission", question: "Permission request: Execute `ls`", page: "options",
      options: [{ n: 1, title: "Allow once", recommended: false, description: null }], freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, acpPermission: true };
    await h.fm.postRemoteCard("dev-sub1", card);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ instanceName: "dev-sub1", adapterId: "web", chatId: "web",
      extra: { remoteCard: { requiresAdmin: true, acpPermission: true } } });
    post.mockClear();
    const { acpPermission: _a, ...terminal } = card;
    await h.fm.postRemoteCard("dev-sub1", terminal);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ instanceName: "dev-sub1", adapterId: "web", chatId: "web",
      extra: { remoteCard: { requiresAdmin: true } } });
  });
  it("its permission card is a dashboard prompt, never a chat message: a sub-topic's Discord thread, which mirrors chat messages (also those with buttons, #5648 / #5656), never carries it", async () => {
    const h = fleet("    backend: grok\n    cli_adapter: acp\n");
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", backend: "grok", cli_adapter: "acp", parent: "dev", sub_topic: record };
    const events: [string, any][] = [];
    const emit = h.fm.emitSseEvent.bind(h.fm);
    vi.spyOn(h.fm, "emitSseEvent").mockImplementation((...args: unknown[]) => { events.push([args[0] as string, args[1]]); return emit(...args); });
    const card = { kind: "question", identity: "acp-permission:perm-2", title: "Permission", question: "Permission request: Execute `cat notes-7Q2.txt`", page: "options",
      options: [{ n: 1, title: "Allow once", recommended: false, description: null }, { n: 2, title: "Deny", recommended: false, description: null }],
      freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, acpPermission: true };
    await h.fm.postRemoteCard("dev-sub1", card);
    const prompts = events.filter(([e]) => e === "prompt").map(([, d]) => d);
    expect(prompts).toEqual([expect.objectContaining({ instance: "dev-sub1", text: expect.stringContaining("notes-7Q2.txt") })]);
    expect(events.filter(([e, d]) => e === "message" && JSON.stringify(d).includes("notes-7Q2"))).toEqual([]);
  });
});
