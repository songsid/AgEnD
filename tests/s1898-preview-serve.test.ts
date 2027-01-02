// S-1898 preview only, never merged: the sample server starts, signs in, and answers what the page asks for.
import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, expect, it } from "vitest";

const PORT = 48998, base = `http://127.0.0.1:${PORT}`;
let child: ChildProcess, out = "", cookie = "";
beforeAll(async () => {
  child = spawn(process.execPath, ["--import", "tsx", "scripts/manual/s1898/serve.mts", String(PORT)], { env: { ...process.env, REPO: process.cwd(), HOURS: "0.05" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", d => { out += d; }); child.stderr!.on("data", d => { out += d; });
  for (let n = 0; n < 300 && !out.includes("PREVIEW READY") && child.exitCode === null; n++) await new Promise(r => setTimeout(r, 200));
  if (!out.includes("PREVIEW READY")) throw new Error(`not ready: ${out.slice(0, 3000)}`);
  const r = await fetch(`${base}/try`).catch(e => { throw new Error(`${e}: ${out.slice(0, 3000)}`); });
  expect(r.status).toBe(200); cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
}, 90_000);
afterAll(() => { child?.kill("SIGTERM"); });
const get = (p: string) => fetch(base + p, { headers: { cookie, "x-agend-web": "1", origin: base } });
const post = async (body: unknown) => { const r = await fetch(`${base}/ui/command`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-agend-web": "1", origin: base }, body: JSON.stringify(body) }); return { status: r.status, body: await r.text() }; };

it("serves the page and both preview files", async () => {
  const page = await get("/ui/chat/web-chat-dev"); expect(page.status).toBe(200);
  for (const f of ["/ui/js/s1898-controls.js", "/assets/s1898-controls.css", "/ui/js/panel-chat.js"]) { const r = await get(f); expect([f, r.status]).toEqual([f, 200]); }
});
it("shows about 100 agents with the sample values", async () => {
  const r = await get("/ui/status"), text = await r.text(); expect([r.status, text.slice(0, 200)]).toEqual([200, expect.any(String)]);
  const list = JSON.parse(text).instances; expect(list.length).toBeGreaterThanOrEqual(100);
  expect(list.find((i: any) => i.name === "web-chat-dev")).toMatchObject({ backend: "claude-code", effort: "high" });
  expect(list.filter((i: any) => i.parent === "with-sub-topics")).toHaveLength(2);
});
it("lists accounts", async () => { const r = await get("/ui/accounts"); expect(r.status).toBe(200); expect((await r.json()).clis[0].rows).toHaveLength(3); });
it("switches model, effort, account and CLI, and refuses one", async () => {
  const instance = "web-chat-dev", seen: unknown[] = [];
  for (const [command, args] of [["model", undefined], ["model", "claude-sonnet-5-6"], ["model", "claude-fable-5-2"], ["effort", "max"], ["backend", "@account avery"], ["backend", "codex"], ["backend", "codex gpt-5.8-codex high @yes"]] as const) seen.push([command, args, await post({ instance, command, args })]);
  expect(JSON.stringify(seen)).toContain("範例錯誤");
  for (const [c, a, r] of seen as any[]) expect([c, a, r.status, r.body.slice(0, 200)]).toEqual([c, a, 200, expect.any(String)]);
  const s = JSON.parse(await (await get("/ui/status")).text()).instances.find((i: any) => i.name === instance); expect(s).toMatchObject({ backend: "codex", effort: "high" });
});
