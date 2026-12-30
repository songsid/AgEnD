/** M-5908: GET /ui/skills and /ui/skills/text on the fleet's own listener (a scratch AGEND_HOME and HOME, no daemon): administrators' sessions only, no path taken. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { request } from "node:http";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "agend-skill-home-")), savedHome = process.env.HOME;
process.env.AGEND_HOME = join(home, "agend"); process.env.HOME = home;
const { FleetManager } = await import("../src/fleet-manager.js");
const { WEB_SESSION_COOKIE } = await import("../src/web-auth.js");
const { isPublicWebRoute } = await import("../src/public-web-gateway.js");
const { tokenEpoch } = await import("../src/web-session.js");

let fm: any, port = 0;
const work = join(home, "work"), put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
interface Raw { status: number; headers: Record<string, unknown>; body: any }
const ask = (path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Raw> => new Promise((resolve, reject) => {
  const r = request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { let body: unknown = b; try { body = JSON.parse(b); } catch { /* as it came */ } resolve({ status: res.statusCode ?? 0, headers: res.headers, body }); });
  });
  r.on("error", reject); r.end();
});
const session = (tier: "admin" | "guest"): string => fm.webSessions.create({ tier, surface: "local", label: tier, tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "1" } } : {}) }).sessionId;
const get = (path: string, tier: "admin" | "guest" = "admin", method = "GET") => ask(path, { cookie: `${WEB_SESSION_COOKIE}=${session(tier)}` }, method);
const query = (v: Record<string, string>) => `/ui/skills/text?${new URLSearchParams(v)}`;

beforeAll(async () => {
  put(join(work, ".claude/skills/mine/SKILL.md"), "---\nname: mine\ndescription: My way.\n---\nWork text.\n");
  put(join(home, ".claude/skills/shared/SKILL.md"), "---\nname: shared\ndescription: On the computer.\n---\nx\n");
  put(join(process.env.AGEND_HOME!, "credential-profiles/claude-code/second/skills/account/SKILL.md"), "---\nname: account\ndescription: One account's.\n---\nx\n");
  put(join(process.env.AGEND_HOME!, "fleet.yaml"), ["health_port: 0", "instances:", `  dev:\n    working_directory: ${work}\n    backend: claude-code`, `  general:\n    working_directory: ${home}\n    backend: codex\n    general_topic: true`,
    `  second:\n    working_directory: ${work}\n    backend: claude-code\n    backend_options:\n      claude-code:\n        credential_profile: second`].join("\n") + "\n");
  fm = new FleetManager(process.env.AGEND_HOME!);
  const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
  fm.notifyFleetError = () => true; fm.loadConfig(join(process.env.AGEND_HOME!, "fleet.yaml"));
  fm.lifecycle = { isPaused: () => false, hasWorkLease: () => false, daemons: new Map() }; fm.getInstanceStatus = () => "running";
  fm.initializeWebAuthTokens(); fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  port = (fm.healthServer.address() as { port: number }).port; fm.initializeWebSessions?.();
});
afterAll(async () => { await new Promise<void>((r) => fm.healthServer?.close(() => r())); process.env.HOME = savedHome; rmSync(home, { recursive: true, force: true }); });

describe("GET /ui/skills", () => {
  it("an administrator's session gets every agent's skills, General's and a separate account's included", async () => {
    const r = await get("/ui/skills");
    expect(r.status).toBe(200); expect(String(r.headers["cache-control"])).toContain("no-store");
    const has = Object.fromEntries(r.body.skills.map((k: any) => [`${k.source}:${k.name}`, k.versions.flatMap((v: any) => v.agents)]));
    expect(has).toEqual({ "agent:mine": ["dev", "second"], "computer:shared": ["dev"], "computer:account": ["second"] });
    expect(r.body.unread).toEqual([]);
  });
  it("an agent on another computer is named with which kind, and its folder is never looked for here", async () => {
    const all = fm.fleetConfig.instances;
    fm.fleetConfig.instances = { win: { working_directory: work, runtime: "windows" }, box: { working_directory: work, runtime: "linux", machine_id: "m1" }, paired: { working_directory: work, runtime: "windows", machine_id: "m2" } };
    try { const r = await get("/ui/skills"); expect(r.body.skills).toEqual([]); expect(r.body.unread).toEqual([{ agent: "win", reason: "windows" }, { agent: "box", reason: "other" }, { agent: "paired", reason: "windows" }]); }
    finally { fm.fleetConfig.instances = all; }
  });
  it("not a guest (one signed in with a chat of its own, too), not the header token, not a visitor, on either address", async () => {
    const token = { "x-agend-token": String(fm.getDashboardAccess().token) };
    for (const path of ["/ui/skills", query({ skill: "mine", version: "0" })]) {
      expect([(await get(path, "guest")).status, (await ask(path, token)).status, (await ask(path)).status], path).toEqual([401, 403, 401]);
      const admission = fm.guestAdmission; fm.guestAdmission = () => "ok";
      try { expect(await get(path, "guest"), path).toMatchObject({ status: 403 }); } finally { fm.guestAdmission = admission; }
    }
  });
  it("the text of a listed version; changed, unknown and malformed requests are refused", async () => {
    const mine = (await get("/ui/skills")).body.skills.find((k: any) => k.name === "mine"), q = { skill: mine.id, version: mine.versions[0].hash };
    expect((await get(query(q))).body.text).toContain("Work text.");
    expect((await get(query({ ...q, skill: "../../etc/passwd" }))).status).toBe(404);
    expect((await get(`${query(q)}&path=/etc/passwd`)).status).toBe(400); expect((await get("/ui/skills/text")).status).toBe(400); expect((await get("/ui/skills?path=/etc")).status).toBe(400);
    expect((await get("/ui/skills", "admin", "POST")).status).not.toBe(200);
    appendFileSync(join(work, ".claude/skills/mine/SKILL.md"), "more\n");
    expect(await get(query(q))).toMatchObject({ status: 409, body: { error: "changed" } });
  });
  it("the public link lets the two reads through to that check, and nothing else under them", () => {
    expect([["GET", "/ui/skills"], ["GET", "/ui/skills/text"], ["POST", "/ui/skills"], ["GET", "/ui/skills/other"]].map(([m, p]) => isPublicWebRoute(m!, p!))).toEqual([true, true, false, false]);
  });
  it("a session that ends while the folders are read gets nothing", async () => {
    const id = session("admin"); let asked = 0;
    fm.skillInventory = { list: async () => { asked++; fm.webSessions.revokeById(id); return { skills: [], unread: [], linkedFolders: [] }; } };
    const r = await ask("/ui/skills", { cookie: `${WEB_SESSION_COOKIE}=${id}` }); fm.skillInventory = undefined;
    expect(asked).toBe(1);
    expect(r.status).toBe(403);
  });
});
