// S-1898 preview only, never merged: the sample server starts, signs in, and answers what the page asks for.
import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, expect, it } from "vitest";

const PORT = 48998, base = `http://127.0.0.1:${PORT}`;
let child: ChildProcess, out = "", cookie = "", csrf = "";
beforeAll(async () => {
  child = spawn(process.execPath, ["--import", "tsx", "scripts/manual/s1898/serve.mts", String(PORT)], { env: { ...process.env, REPO: process.cwd(), HOURS: "0.05" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", d => { out += d; }); child.stderr!.on("data", d => { out += d; });
  for (let n = 0; n < 300 && !out.includes("PREVIEW READY") && child.exitCode === null; n++) await new Promise(r => setTimeout(r, 200));
  if (!out.includes("PREVIEW READY")) throw new Error(`not ready: ${out.slice(0, 3000)}`);
  const r = await fetch(`${base}/try`).catch(e => { throw new Error(`${e}: ${out.slice(0, 3000)}`); });
  expect(r.status).toBe(200); cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  csrf = ((await (await fetch(`${base}/auth/session`, { headers: { cookie } })).json()) as { csrf: string }).csrf;
}, 90_000);
afterAll(() => { child?.kill("SIGTERM"); });
const get = (p: string) => fetch(base + p, { headers: { cookie } });
/** The newest status frame: the page reads them from the event stream. */
async function status(): Promise<any[]> {
  const stop = new AbortController(), r = await fetch(`${base}/ui/events`, { headers: { cookie }, signal: stop.signal }), read = r.body!.getReader(), dec = new TextDecoder(); let text = "";
  try { for (let n = 0; n < 400; n++) { const { value, done } = await read.read(); if (done) break; text += dec.decode(value, { stream: true }); const m = /event: status\ndata: (.*)\n\n/.exec(text); if (m) return JSON.parse(m[1]).instances; } } finally { stop.abort(); }
  throw new Error(`no status frame: ${r.status} ${text.slice(0, 300)}`);
}
const post = async (body: unknown) => { const r = await fetch(`${base}/ui/command`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-agend-csrf": csrf, origin: base }, body: JSON.stringify(body) }); return { status: r.status, body: await r.text() }; };

it("serves the page and both preview files", async () => {
  const page = await get("/ui/chat/web-chat-dev"); expect(page.status).toBe(200);
  for (const f of ["/ui/js/s1898-controls.js", "/assets/s1898-controls.css", "/ui/js/panel-chat.js"]) { const r = await get(f); expect([f, r.status]).toEqual([f, 200]); }
});
it("shows about 100 agents with the sample values", async () => {
  const list = await status(); expect(list.length).toBeGreaterThanOrEqual(100);
  expect(list.find((i: any) => i.name === "web-chat-dev")).toMatchObject({ backend: "claude-code", effort: "high" });
  expect(list.filter((i: any) => i.parent === "with-sub-topics")).toHaveLength(2);
});
it("invents the usage numbers", async () => { const r = await get("/api/ai-usage?keys=1"); expect((await r.json()).providers.map((p: any) => p.status)).toEqual(Array(7).fill("ok")); });
it("lists accounts", async () => { const r = await get("/ui/accounts"); expect(r.status).toBe(200); expect((await r.json()).clis[0].rows).toHaveLength(3); });
it("switches model, effort, account and CLI, and refuses one", async () => {
  const instance = "web-chat-dev", seen: unknown[] = [];
  for (const [command, args] of [["model", undefined], ["model", "claude-sonnet-5-6"], ["model", "claude-fable-5-2"], ["effort", "max"], ["backend", "@account avery"], ["backend", "codex"], ["backend", "codex gpt-5.8-codex high @yes"]] as const) seen.push([command, args, await post({ instance, command, args })]);
  expect(JSON.stringify(seen)).toContain("範例錯誤");
  for (const [c, a, r] of seen as any[]) expect([c, a, r.status, r.body.slice(0, 200)]).toEqual([c, a, 200, expect.any(String)]);
  const s = (await status()).find((i: any) => i.name === instance); expect(s).toMatchObject({ backend: "codex", effort: "high" });
});
