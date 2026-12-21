/**
 * M-4302 P1 (docs/design/agent-secrets.md §1–§3): a secret a person gives an agent. The saver on a real folder; the
 * workspace viewer never showing one; then the real /ui/secrets route on a real FleetManager with no fleet — who may,
 * and that the value (a canary) is nowhere but the file: not in an answer, a log, the chat, the activity log or what
 * the agent is handed, on the good path and on every error path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { hubReception } from "../src/hub-secret-policy.js";
import { HubSecretPartition } from "../src/hub-secret-partition.js";
import { hubSecretManagement } from "../src/hub-secret-store.js";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const logged: unknown[] = [];
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("node:inspector", () => ({ Session: class { constructor() { throw Error("No inspector"); } } }));
vi.mock("../src/backend/index.js", async original => ({ ...await original<typeof import("../src/backend/index.js")>(), createBackend: () => { throw Error("No backend"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));
vi.mock("../src/logger.js", () => {
  const log = (...a: unknown[]) => { logged.push(a); };
  return { createLogger: () => ({ info: log, warn: log, debug: log, error: log, trace: log, fatal: log, child() { return this; } }) };
});
import { FleetManager } from "../src/fleet-manager.js";
import { handleWebRequest } from "../src/web-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { setLocale } from "../src/locale.js";
import { AgentSecretError, SECRETS_DIR, SECRETS_MARKER, deleteAgentSecret, listAgentSecrets, saveAgentSecret, validSecretName, validSecretValue } from "../src/agent-secrets.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { workspaceFile, workspaceFileDiff, workspaceList, workspaceRoot } from "../src/agent-workspace.js";
import { isHiddenPath } from "../src/workspace-file-policy.js";

const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-4302-")); dirs.push(d); return d; };
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (err) { return err instanceof AgentSecretError ? err.code : `other:${(err as Error).message}`; } };
const mode = (p: string) => lstatSync(p).mode & 0o777;
/** A saver's temp file name for secret "a" (`.a.<16 hex>.tmp`), the hex one digit repeated: plainly not a key. */
const tempName = (digit: string) => `.a.${digit.repeat(16)}.tmp`;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); logged.length = 0; });

describe("§1 the saver", () => {
  it("saves the value exactly, 0600, in AgEnD's own 0700 folder with its marker and a .gitignore of *", async () => {
    const root = scratch(), value = "  tok\nen with spaces ✓\n";
    const r = await saveAgentSecret(root, "github-token", value);
    expect(r).toEqual({ name: "github-token", path: join(root, SECRETS_DIR, "github-token") });
    expect(readFileSync(r.path, "utf8")).toBe(value);
    expect(mode(r.path)).toBe(0o600);
    expect(mode(join(root, SECRETS_DIR))).toBe(0o700);
    expect(existsSync(join(root, SECRETS_DIR, SECRETS_MARKER))).toBe(true);
    expect(readFileSync(join(root, SECRETS_DIR, ".gitignore"), "utf8")).toBe("*\n");
  });
  it.each(["", ".hidden", "a/b", "../x", "a b", "x".repeat(65), "-lead", ".gitignore", SECRETS_MARKER, 7, null])("name %j is refused", async (name) => {
    expect(validSecretName(name)).toBe(false);
    expect(await code(saveAgentSecret(scratch(), name, "v"))).toBe("invalid_name");
  });
  it.each(["", "a\0b", "x".repeat(4001), "\uD800x", 42])("value %#: refused", async (value) => {
    expect(validSecretValue(value)).toBe(false);
    expect(await code(saveAgentSecret(scratch(), "n", value))).toBe("invalid_value");
  });
  it("4000 characters is the limit, counted as characters (an emoji is one)", () => {
    expect(validSecretValue("😀".repeat(4000))).toBe(true);
    expect(validSecretValue("😀".repeat(4001))).toBe(false);
  });
  it("a saved name is not replaced unless asked; asked, it is", async () => {
    const root = scratch();
    await saveAgentSecret(root, "k", "one");
    expect(await code(saveAgentSecret(root, "k", "two"))).toBe("exists");
    expect(readFileSync(join(root, SECRETS_DIR, "k"), "utf8")).toBe("one");
    await saveAgentSecret(root, "k", "two", { replace: true });
    expect(readFileSync(join(root, SECRETS_DIR, "k"), "utf8")).toBe("two");
  });
  it("a link put at the name is replaced, never written through", async () => {
    const root = scratch(), outside = join(scratch(), "victim");
    writeFileSync(outside, "keep");
    await saveAgentSecret(root, "first", "x");
    symlinkSync(outside, join(root, SECRETS_DIR, "k"));
    expect(await code(saveAgentSecret(root, "k", "new"))).toBe("exists");
    await saveAgentSecret(root, "k", "new", { replace: true });
    expect(readFileSync(outside, "utf8")).toBe("keep");
    expect(lstatSync(join(root, SECRETS_DIR, "k")).isFile()).toBe(true);
  });
  it.each([
    ["a folder of the same name AgEnD did not make (no marker)", (root: string) => mkdirSync(join(root, SECRETS_DIR), { mode: 0o700 })],
    ["a symlinked folder", (root: string) => { const t = scratch(); writeFileSync(join(t, SECRETS_MARKER), ""); symlinkSync(t, join(root, SECRETS_DIR)); }],
    ["a folder open to group or others (a /mnt/c folder shows 0777)", (root: string) => { mkdirSync(join(root, SECRETS_DIR), { mode: 0o700 }); writeFileSync(join(root, SECRETS_DIR, SECRETS_MARKER), ""); chmodSync(join(root, SECRETS_DIR), 0o755); }],
    ["a file where the folder goes", (root: string) => writeFileSync(join(root, SECRETS_DIR), "")],
  ])("%s: refused, nothing written", async (_name, setup) => {
    const root = scratch(); setup(root);
    expect(await code(saveAgentSecret(root, "k", "v"))).toBe("folder");
    expect(await listAgentSecrets(root)).toEqual([]);
  });
  it("the .gitignore is written again when it no longer holds exactly *", async () => {
    const root = scratch();
    await saveAgentSecret(root, "a", "1");
    writeFileSync(join(root, SECRETS_DIR, ".gitignore"), "!a\n");
    await saveAgentSecret(root, "b", "2");
    expect(readFileSync(join(root, SECRETS_DIR, ".gitignore"), "utf8")).toBe("*\n");
  });
  it("temp files a dead save left are removed after an hour; a fresh one stays", async () => {
    const root = scratch();
    await saveAgentSecret(root, "a", "1");
    const old = join(root, SECRETS_DIR, tempName("0")), fresh = join(root, SECRETS_DIR, tempName("1"));
    writeFileSync(old, "x"); writeFileSync(fresh, "y");
    const then = new Date(Date.now() - 2 * 3600_000); utimesSync(old, then, then);
    await saveAgentSecret(root, "b", "2");
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
  it("the list has names and times only — no dotfiles, temps or folders; delete removes one", async () => {
    const root = scratch();
    await saveAgentSecret(root, "b", "2"); await saveAgentSecret(root, "a", "1");
    writeFileSync(join(root, SECRETS_DIR, tempName("0")), "x");
    mkdirSync(join(root, SECRETS_DIR, "dir"));
    const list = await listAgentSecrets(root);
    expect(list.map((s) => s.name)).toEqual(["a", "b"]);
    expect(JSON.stringify(list)).not.toMatch(/"1"|"2"/);
    await deleteAgentSecret(root, "a");
    expect((await listAgentSecrets(root)).map((s) => s.name)).toEqual(["b"]);
    expect(await code(deleteAgentSecret(root, "a"))).toBe("not_found");
    expect(await code(deleteAgentSecret(root, "dir"))).toBe("not_found");
    expect(await code(deleteAgentSecret(root, ".gitignore"))).toBe("invalid_name");
    expect(await code(deleteAgentSecret(scratch(), "a"))).toBe("not_found");
  });
});

describe("§1 the workspace viewer never shows a secret (the folder name is what hides it: pinned here)", () => {
  it("Files lists the folder as hidden, and refuses to list it, open a file in it or diff one; Follow's paths are hidden", async () => {
    const root = scratch();
    await saveAgentSecret(root, "tok", "CANARY-4302-viewer");
    const ws = await workspaceRoot(root, join(scratch(), "home"));
    const top = await workspaceList(ws, "");
    expect(top.entries.find((e) => e.name === SECRETS_DIR)).toMatchObject({ type: "dir", hidden: true });
    for (const read of [() => workspaceList(ws, SECRETS_DIR), () => workspaceFile(ws, `${SECRETS_DIR}/tok`), () => workspaceFileDiff(ws, `${SECRETS_DIR}/tok`)]) {
      await expect(read()).rejects.toMatchObject({ code: "hidden" });
    }
    expect(isHiddenPath(`${SECRETS_DIR}/tok`)).toBe(true);
  });
});

// ── the real route ──

const TOKEN = "c".repeat(48), EPOCH = tokenEpoch(TOKEN), HOUR = 3_600_000;
const CANARY = "CANARY-4302-value-9f1c";
const LOCAL_HOST = "127.0.0.1:19280", LOCAL_ORIGIN = `http://${LOCAL_HOST}`;
async function flush() { for (let n = 0; n < 30; n++) await Promise.resolve(); }

function rig() {
  const dir = scratch(), work = scratch();
  const fm = new FleetManager(dir), s = fm as any;
  const owner = { id: "owner", type: "telegram", group_id: "G", bot_token_env: "NONE", access: { mode: "open", allowed_users: ["admin"] } };
  fm.fleetConfig = { defaults: {}, channel: owner, channels: [owner], health_port: 19280, web: { verified_authority: { enabled: true } }, instances: {
    general: { working_directory: work, general_topic: true, topic_id: "T0", channel_id: "owner" },
    win: { working_directory: work, runtime: "windows", topic_id: "T1", channel_id: "owner" },
  } } as never;
  s.classicChannels = { isClassicChannel: () => false, hasChannel: () => false, getAll: () => [], getChannelIdByInstance: () => undefined, isCollab: () => false };
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 }); s.initializeWebSessions();
  const got: Array<{ name: string; payload: any; origin: any; typed: string }> = [];
  s.instanceIpcClients.set("general", { send: () => true });
  s.deliverHumanToInstance = vi.fn(async (name: string, payload: any, origin: any, typed: string) => { got.push({ name, payload, origin, typed }); return true; });
  const sse: unknown[] = [];
  const emit = s.emitSseEvent.bind(fm);
  s.emitSseEvent = (event: string, data: unknown) => { sse.push([event, data]); return emit(event, data); };
  const activity: unknown[] = [];
  s.eventLog = { logActivity: (...a: unknown[]) => activity.push(a) };
  return { dir, work, fm, s, got, sse, activity };
}
type Rig = ReturnType<typeof rig>;
type Who = { cookie?: string; sessionId?: string; token?: string; gateway?: string; csrf?: false };
function session(h: Rig, over: { authorized?: boolean; tier?: "admin" | "guest"; exposureId?: string } = {}): Who {
  const owner = { adapterId: "owner", userId: "admin" };
  const { sessionId, record } = h.s.webSessions.create({ tier: over.tier ?? "admin", surface: over.exposureId ? "gateway" : "local", label: "Firefox", tokenEpoch: EPOCH, owner,
    ...(over.exposureId ? { exposureId: over.exposureId } : {}) });
  if (over.authorized !== false) h.s.sessionAuthorizationStore().authorize(record.handle, owner, Date.now(), h.s.webAuthorityState().epoch, Date.now() + 48 * HOUR);
  return { cookie: `${over.exposureId ? "__Host-" : ""}agend_session=${sessionId}`, sessionId, ...(over.exposureId ? { gateway: over.exposureId } : {}) };
}
async function web(h: Rig, method: string, path: string, who: Who, body?: unknown, raw?: string) {
  const origin = who.gateway ? "https://sample.trycloudflare.com" : LOCAL_ORIGIN;
  const headers: Record<string, string> = { host: who.gateway ? "sample.trycloudflare.com" : LOCAL_HOST, origin, "content-type": "application/json", ...(who.cookie ? { cookie: who.cookie } : {}),
    ...(who.sessionId && who.csrf !== false ? { "x-agend-csrf": csrfTokenFor(who.sessionId) } : {}), ...(who.token ? { "x-agend-token": who.token } : {}) };
  const req = Object.assign(new EventEmitter(), { method, url: path, headers, destroy: vi.fn(), socket: { destroy() {}, remoteAddress: "127.0.0.1" } });
  if (who.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: who.gateway, expectedOrigin: origin, isCurrent: () => true });
  let status = 0, out = "", ended: () => void = () => {};
  const done = new Promise<void>((r) => { ended = r; });
  const res = Object.assign(new EventEmitter(), { destroyed: false, headersSent: false, statusCode: 200, setHeader() {}, writeHead: (c: number) => { status = c; },
    end(d?: unknown) { if (d != null) out += String(d); ended(); }, write(d?: unknown) { if (d != null) out += String(d); return true; }, destroy: vi.fn() });
  expect(handleWebRequest(req as never, res as never, new URL(path, origin), h.fm as never)).toBe(true);
  if (method !== "GET") { req.emit("data", Buffer.from(raw ?? JSON.stringify(body))); req.emit("end"); }
  await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  await flush();
  return { status: status || res.statusCode, body: out ? JSON.parse(out) : null, out };
}
/** The canary is in none of these: what the agent was handed, the chat's events, the activity log, the logs, the answer. */
function nowhere(h: Rig, answer: string) {
  for (const [what, v] of [["delivery", h.got], ["sse", h.sse], ["activity", h.activity], ["logs", logged], ["answer", answer]] as const) {
    expect(JSON.stringify(v), what).not.toContain(CANARY);
  }
  const history = join(h.dir, "workspaces", "general", "web-chat.json");
  if (existsSync(history)) expect(readFileSync(history, "utf8")).not.toContain(CANARY);
}

beforeEach(() => { setLocale("en"); });

describe("§2 POST /ui/secrets", () => {
  it("refuses web saves and deletes during an update trial while listing remains available", async () => {
    const h = rig(), a = session(h);
    const store = new AgentSecretStore(h.dir, "general");
    store.put("existing", "fixture-old", { savedBy: "owner" });
    const request = { instance: "general", name: "existing" };
    h.s.updateTrial = { attemptId: "trial" };
    expect(await web(h, "POST", "/ui/secrets", a, { ...request, value: CANARY, replace: true }))
      .toMatchObject({ status: 503, body: { error: "secret_updating" } });
    expect(await web(h, "POST", "/ui/secrets/delete", a, request))
      .toMatchObject({ status: 503, body: { error: "secret_updating" } });
    expect(await web(h, "GET", "/ui/secrets?instance=general", a))
      .toMatchObject({ status: 200, body: { secrets: [{ name: "existing" }] } });
    expect(store.use("existing").fields.raw).toBe("fixture-old");
    expect(h.got).toEqual([]);
  });
  it("saves and lists a Chinese agent's secret without exposing the value to the web", async () => {
    const h = rig(), a = session(h), instance = "研究員";
    const instances = h.fm.fleetConfig!.instances;
    instances[instance] = { ...instances.general!, general_topic: false, topic_id: "T2" };
    const save = await web(h, "POST", "/ui/secrets", a, { instance, name: "gh", value: CANARY });
    expect(save.status).toBe(200);
    const list = await web(h, "GET", "/ui/secrets?instance=" + encodeURIComponent(instance), a);
    expect(list).toMatchObject({ status: 200, body: { secrets: [{ name: "gh" }] } });
    expect(new AgentSecretStore(h.dir, instance).use("gh").fields.raw).toBe(CANARY);
    expect(new AgentSecretStore(h.dir, "general").list()).toEqual([]);
    nowhere(h, save.out + list.out);
  });
  it("a web-verified admin saves one: an encrypted record holds it, the agent is handed one line with the name and CLI instructions, as the person", async () => {
    const h = rig(), a = session(h);
    const r = await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: CANARY, clientId: "c1" });
    const store = new AgentSecretStore(h.dir, "general");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ saved: true, name: "gh", level: "top_secret", told: true });
    expect(store.use("gh").fields.raw).toBe(CANARY);
    expect(existsSync(join(h.work, SECRETS_DIR))).toBe(false);
    expect(h.got).toHaveLength(1);
    expect(h.got[0]!.payload.content).toContain("agend secret exec --env VAR=gh.<field> -- cmd");
    expect(h.got[0]!.typed).toBe(h.got[0]!.payload.content);
    expect(h.got[0]!.origin.authority).toMatchObject({ kind: "web-verified" });
    expect(h.sse.some(([e, d]: any) => e === "message" && d.text === h.got[0]!.payload.content)).toBe(true);
    nowhere(h, r.out);
  });
  it("refuses to lower a top-secret record on replacement", async () => {
    const h = rig(), a = session(h);
    const store = new AgentSecretStore(h.dir, "general");
    const name = "gh";
    store.put(name, "existing-fixture", { savedBy: "owner", level: "top_secret" });
    const old = store.use(name);

    const response = await web(h, "POST", "/ui/secrets", a, {
      instance: "general", name, value: CANARY, replace: true, level: "secret",
    });

    expect(response).toMatchObject({ status: 403, body: { error: "secret_refused" } });
    expect(store.use(name)).toEqual(old);
    expect(store.list()).toMatchObject([{ name, level: "top_secret" }]);
    expect(() => store.get(name, "raw")).toThrow("refused");
    expect(h.got).toHaveLength(0);
    nowhere(h, response.out);
  });
  it("the same clientId again is that save (its answer), never a second delivery or an exists", async () => {
    const h = rig(), a = session(h);
    const one = await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: CANARY, clientId: "c1" });
    const two = await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: CANARY, clientId: "c1" });
    expect(two).toEqual(one);
    expect(h.got).toHaveLength(1);
  });
  it("a saved name: 409 exists; with replace, replaced", async () => {
    const h = rig(), a = session(h);
    await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: "old" });
    const again = await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: CANARY });
    expect(again).toMatchObject({ status: 409, body: { error: "secret_exists" } });
    expect(new AgentSecretStore(h.dir, "general").use("gh").fields.raw).toBe("old");
    expect((await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: CANARY, replace: true })).status).toBe(200);
    expect(new AgentSecretStore(h.dir, "general").use("gh").fields.raw).toBe(CANARY);
    nowhere(h, again.out);
  });
  it.each([
    ["a session its account has not authorized", (h: Rig) => session(h, { authorized: false }), 403, "secret_not_verified"],
    ["the CLI's header token", (_h: Rig) => ({ token: TOKEN }), 403, "secret_not_verified"],
    ["a guest session", (h: Rig) => session(h, { tier: "guest" }), 403, null],
  ])("%s: refused, nothing saved or delivered", async (_name, who, status, error) => {
    const h = rig();
    const r = await web(h, "POST", "/ui/secrets", who(h), { instance: "general", name: "gh", value: CANARY });
    expect(r.status).toBe(status);
    if (error) expect(r.body.error).toBe(error);
    expect(existsSync(join(h.dir, "agent-secrets", "general", "gh.enc"))).toBe(false);
    expect(h.got).toHaveLength(0);
    nowhere(h, r.out);
  });
  it("a write without the session's CSRF value: refused by the gate", async () => {
    const h = rig();
    const r = await web(h, "POST", "/ui/secrets", { ...session(h), csrf: false }, { instance: "general", name: "gh", value: CANARY });
    expect([401, 403]).toContain(r.status);
    expect(existsSync(join(h.dir, "agent-secrets", "general", "gh.enc"))).toBe(false);
    nowhere(h, r.out);
  });
  it.each([
    ["a body over 16 KiB", undefined, JSON.stringify({ instance: "general", name: "gh", value: CANARY + "x".repeat(17 * 1024) }), 400, "invalid_body"],
    ["JSON that does not parse", undefined, `{"instance":"general","name":"gh","value":"${CANARY}"`, 400, "invalid_body"],
    ["not an object", undefined, JSON.stringify([CANARY]), 400, "invalid_body"],
    ["a bad name", { instance: "general", name: "../x", value: CANARY }, undefined, 400, "secret_invalid_name"],
    ["a value too long", { instance: "general", name: "gh", value: CANARY + "x".repeat(4000) }, undefined, 400, "secret_invalid_value"],
    ["an unknown agent", { instance: "nobody", name: "gh", value: CANARY }, undefined, 404, "not_found"],
    ["a Windows agent", { instance: "win", name: "gh", value: CANARY }, undefined, 404, "secret_not_supported"],
  ])("%s: a fixed error, the value nowhere", async (_name, body, raw, status, error) => {
    const h = rig();
    const r = await web(h, "POST", "/ui/secrets", session(h), body, raw);
    expect(r.status).toBe(status);
    expect(r.body).toEqual({ error });
    expect(h.got).toHaveLength(0);
    nowhere(h, r.out);
  });
});

describe("§2 over the public link: on its route list; the handler's authority decides (Fable: no quick-link refusal)", () => {
  it("the three routes are on the link's list, and nothing else under /ui/secrets", () => {
    expect([isPublicWebRoute("GET", "/ui/secrets"), isPublicWebRoute("POST", "/ui/secrets"), isPublicWebRoute("POST", "/ui/secrets/delete")]).toEqual([true, true, true]);
    expect([isPublicWebRoute("DELETE", "/ui/secrets"), isPublicWebRoute("POST", "/ui/secrets/x"), isPublicWebRoute("GET", "/ui/secrets/delete")]).toEqual([false, false, false]);
  });
  it("a verified admin over the link saves; an unverified session there is refused", async () => {
    const h = rig();
    const ok = await web(h, "POST", "/ui/secrets", session(h, { exposureId: "e1" }), { instance: "general", name: "gh", value: CANARY });
    expect(ok.status).toBe(200);
    expect(h.got[0]!.origin.authority).toMatchObject({ kind: "web-verified", session: { peer: "quick_link" } });
    const no = await web(h, "POST", "/ui/secrets", session(h, { exposureId: "e1", authorized: false }), { instance: "general", name: "gh2", value: CANARY });
    expect(no).toMatchObject({ status: 403, body: { error: "secret_not_verified" } });
    nowhere(h, ok.out + no.out);
  });
});

describe("§3 the agent page: list and delete", () => {
  it("lists names and times, never values; delete removes one and tells the agent", async () => {
    const h = rig(), a = session(h);
    await web(h, "POST", "/ui/secrets", a, { instance: "general", name: "gh", value: CANARY });
    const list = await web(h, "GET", "/ui/secrets?instance=general", a);
    expect(list.status).toBe(200);
    expect(list.body.secrets.map((s: any) => s.name)).toEqual(["gh"]);
    expect(list.body.secrets[0]).toMatchObject({ level: "top_secret", fields: { raw: { length: CANARY.length } } });
    expect(list.out).not.toContain(CANARY);
    const del = await web(h, "POST", "/ui/secrets/delete", a, { instance: "general", name: "gh" });
    expect(del).toMatchObject({ status: 200, body: { deleted: true, told: true } });
    expect(existsSync(join(h.dir, "agent-secrets", "general", "gh.enc"))).toBe(false);
    expect(h.got[1]!.payload.content).toContain(`deleted the secret "gh"`);
    expect((await web(h, "POST", "/ui/secrets/delete", a, { instance: "general", name: "gh" })).status).toBe(404);
  });
  it("an unverified session cannot list", async () => {
    const h = rig();
    expect((await web(h, "GET", "/ui/secrets?instance=general", session(h, { authorized: false }))).status).toBe(403);
  });
});

it("the level route requires verified explicit confirmation, stays revision-bound and reports only metadata", async () => {
  const h = rig(), who = session(h);
  await web(h, "POST", "/ui/secrets", who, { instance: "general", name: "gh", value: CANARY });
  const list = await web(h, "GET", "/ui/secrets?instance=general", who);
  const row = list.body.secrets[0];
  expect(row).toMatchObject({ canLower: true, level: "top_secret" });
  expect(row).not.toHaveProperty("savedBy");
  const body = { name: "gh", instance: "general", revision: row.revision, level: "secret", confirm: true };
  const change = (actor: Who, over = {}) => web(h, "POST", "/ui/secrets/level", actor, { ...body, ...over });
  expect((await change(session(h, { authorized: false }))).status).toBe(403);
  expect((await change(who, { confirm: false })).status).toBe(403);
  expect((await change(who)).status).toBe(200);
  expect((await change(who, { level: "top_secret" })).status).toBe(403);
  expect(JSON.stringify([list.body, h.sse, h.activity])).not.toContain(CANARY);
});

describe("S-376 owner-only Hub reception", () => {
  const path = "/ui/secrets/hub-mode";
  const read = "/ui/secrets?instance=general";

  it("hides a disabled policy and refuses direct reception after proof is lost", async () => {
    const h = rig(), owner = session(h);
    h.s.hubSecretProofs = () => ({ directProof: true, roomProof: false });
    h.fm.resetHubReception("general", h.fm.fleetConfig!.instances.general!);
    const { policy } = (await web(h, "GET", read, owner)).body.hubReception;
    h.s.hubSecretProofs = () => ({ directProof: false, roomProof: false });
    const list = await web(h, "GET", read, owner);
    expect(list.status).toBe(200);
    expect(list.body).not.toHaveProperty("hubReception");
    expect((await web(h, "POST", path, owner, { instance: "general", policy: { ...policy, mode: "direct" } })).status).toBe(403);
    h.s.hubSecretProofs = () => ({ directProof: true, roomProof: false });
    expect((await web(h, "GET", read, owner)).body.hubReception.policy).toEqual(policy);
  });

  for (const op of ["hub-mode", "hub-delete"]) {
    it.each(["config", "verification", "person", "update"])("refuses " + op + " when %s changes inside the write lock", async change => {
      const h = rig(), owner = session(h), instances = h.fm.fleetConfig!.instances;
      h.s.hubSecretProofs = () => ({ directProof: true, roomProof: true });
      h.fm.resetHubReception("general", instances.general!);
      const { policy } = (await web(h, "GET", read, owner)).body.hubReception;
      const scope = new HubSecretPartition({ issuer: "issuer", realm: "r", person: "Alice",
        generation: policy.generation, membership: 1 }, () => {}, "Alice");
      const manage = hubSecretManagement(h.dir, instances, "general", scope);
      const { revision } = manage.save("gh", CANARY, randomUUID())!;
      const body = op === "hub-mode" ? { policy: { ...policy, mode: "direct" } } : { segment: scope.segment, name: "gh", revision };
      // Change one fact after admission, once the real root lock has been taken.
      const proto = AgentSecretStore.prototype as any;
      const lock = proto.withRootWrite;
      const changed = vi.fn(() => {
        if (change === "config") instances.general = { ...instances.general! };
        if (change === "verification") h.s.webAuthority = () => ({ authority: { kind: "none" }, refusal: "not_session" });
        if (change === "person") h.s.webPerson = () => ({ key: "other" });
        if (change === "update") h.s.updateTrial = { attemptId: "trial" };
      });
      vi.spyOn(proto, "withRootWrite").mockImplementationOnce(function(this: AgentSecretStore, work: unknown) {
        return lock.call(this, () => { changed(); return (work as () => unknown)(); });
      });
      const res = await web(h, "POST", "/ui/secrets/" + op, owner, { instance: "general", ...body });
      expect(changed).toHaveBeenCalledOnce();
      expect(res.status).toBe(403);
      expect(manage.revision("gh")).toBe(revision);
      expect(hubReception(new AgentSecretStore(h.dir, "general"), h.s.hubSecretProofs).current()).toEqual(policy);
    });
  }

  it("checks current owner authorization again inside the write lock", async () => {
    const h = rig(), owner = session(h);
    const proofs = { directProof: true, roomProof: true };
    h.s.hubSecretProofs = () => proofs;
    h.fm.resetHubReception("general", h.fm.fleetConfig!.instances.general!);
    const { policy } = (await web(h, "GET", read, owner)).body.hubReception;
    h.s.hubSecretProofs = () => {
      h.s.webSessions.revokeById(owner.sessionId);
      return proofs;
    };
    const request = { instance: "general", policy: { ...policy, mode: "rooms" } };
    expect((await web(h, "POST", path, owner, request)).status).toBe(403);
    h.s.hubSecretProofs = () => proofs;
    expect((await web(h, "GET", read, session(h))).body.hubReception.policy).toEqual(policy);
  });

  it("limits Hub mutations to POST and refuses them during an update trial", async () => {
    const h = rig(), owner = session(h);
    h.s.updateTrial = { attemptId: "trial" };
    for (const route of [path, "/ui/secrets/hub-delete"]) {
      expect(isPublicWebRoute("POST", route)).toBe(true);
      expect(isPublicWebRoute("GET", route)).toBe(false);
      expect(await web(h, "POST", route, owner, { instance: "general" }))
        .toMatchObject({ status: 503, body: { error: "secret_updating" } });
    }
  });

  it("requires a verified Fleet owner, proof for each mode and the original version", async () => {
    const h = rig(), owner = session(h);
    h.s.hubSecretProofs = () => ({ directProof: true, roomProof: false });
    h.fm.resetHubReception("general", h.fm.fleetConfig!.instances.general!);
    const { policy } = (await web(h, "GET", read, owner)).body.hubReception;
    expect(policy).toMatchObject({ mode: "off", version: 1 });
    const request = { instance: "general", policy: { ...policy, mode: "direct" } };
    for (const who of [session(h, { authorized: false }), session(h, { tier: "guest" }), { token: TOKEN }, { ...owner, csrf: false as const }]) {
      expect((await web(h, "POST", path, who, request)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await web(h, "POST", path, owner, { ...request, policy: { ...policy, mode: "rooms" } })).status).toBe(403);
    expect((await web(h, "POST", path, owner, request)).body.policy).toMatchObject({ mode: "direct", version: 2 });
    expect((await web(h, "POST", path, owner, request)).status).toBe(403);
    h.s.hubSecretProofs = () => ({ directProof: true, roomProof: true });
    const enabled = await web(h, "POST", path, owner, { instance: "general", policy: { ...policy, version: 2, mode: "rooms" } });
    expect(enabled.body.policy).toMatchObject({ mode: "rooms", version: 3 });
    h.s.hubSecretProofs = () => ({ directProof: false, roomProof: false });
    expect((await web(h, "POST", path, owner, { instance: "general", policy: { ...policy, version: 3, mode: "off" } })).body.policy)
      .toMatchObject({ mode: "off", version: 4 });
    expect(h.got).toEqual([]);
  });

  it("mints a new generation independently of copied configuration on replacement", async () => {
    const h = rig(), owner = session(h);
    h.s.hubSecretProofs = () => ({ directProof: true, roomProof: true });
    const cfg = { ...h.fm.fleetConfig!.instances.general!, hubReception: "rooms", agent_nonce: "copied" };
    h.fm.resetHubReception("general", cfg);
    const { policy } = (await web(h, "GET", read, owner)).body.hubReception;
    h.fm.resetHubReception("general", cfg);
    const next = (await web(h, "GET", read, owner)).body.hubReception.policy;
    expect(next.mode).toBe("off");
    expect(next.generation).not.toBe(policy.generation);
    expect((await web(h, "POST", path, owner, { instance: "general", policy: { ...policy, mode: "direct" } })).status).toBe(403);
  });
});

it("lets a verified owner clean up a departed sender without touching local or other senders' namesakes", async () => {
  const h = rig(), owner = session(h);
  const local = new AgentSecretStore(h.dir, "general");
  local.put("gh", "local", { savedBy: "owner" });
  const generation = randomUUID();
  function sender(person: string) {
    const scope = new HubSecretPartition({ issuer: "issuer", realm: "r", person, generation, membership: 1 }, () => {}, person);
    const manage = hubSecretManagement(h.dir, h.fm.fleetConfig!.instances, "general", scope);
    const { revision } = manage.save("gh", CANARY, randomUUID())!;
    return { manage, segment: scope.segment, revision };
  }
  const a = sender("Alice"), b = sender("Bob");
  const list = async () => (await web(h, "GET", "/ui/secrets?instance=general", owner)).body;
  const view = await list();
  expect(view.secrets.map((row: any) => row.name)).toEqual(["gh"]);
  expect(view.hubSecrets).toHaveLength(2);
  expect(view.hubSecrets).toContainEqual(expect.objectContaining({ display: "Alice", segment: a.segment, revision: a.revision, reference: "agent-secrets/general/hub/r/Alice/gh" }));
  expect(JSON.stringify(view)).not.toContain(CANARY);
  const path = "/ui/secrets/hub-delete";
  const req = { instance: "general", name: "gh", segment: a.segment, revision: a.revision };
  for (const who of [session(h, { authorized: false }), session(h, { tier: "guest" }), { token: TOKEN }, { ...owner, csrf: false as const }]) {
    expect((await web(h, "POST", path, who, req)).status).toBeGreaterThanOrEqual(400);
  }
  for (const segment of ["../", b.segment]) expect((await web(h, "POST", path, owner, { ...req, segment })).status).toBe(403);
  const updated = a.manage.save("gh", "replacement", randomUUID(), { confirmed: true, revision: a.revision })!;
  expect((await web(h, "POST", path, owner, req)).status).toBe(403);
  expect((await web(h, "POST", path, owner, { ...req, revision: updated.revision })).status).toBe(200);
  expect((await list()).hubSecrets).toEqual([expect.objectContaining({ display: "Bob" })]);
  const corrupt = sender("Carol");
  writeFileSync(join(h.dir, "agent-secrets", "general", "hub", corrupt.segment, ".sender.json"), "{");
  expect((await list()).hubSecrets).toEqual([expect.objectContaining({ display: "Bob" })]);
  expect((await web(h, "POST", path, owner, { ...req, segment: corrupt.segment, revision: corrupt.revision })).status).toBeGreaterThanOrEqual(400);
  expect(a.manage.revision("gh")).toBeUndefined();
  expect(b.manage.revision("gh")).toBe(b.revision);
  expect(local.use("gh").fields.raw).toBe("local");
  expect(h.got).toEqual([]);
});
