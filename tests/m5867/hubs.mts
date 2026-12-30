/** M-5867 scratch: one measured Hub as a process of its own, and somebody to ask it things. */
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { request, Agent } from "node:https";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
export interface Hub { name: string; pid: number; gone: Promise<void>; signIn(login: string): Promise<any>; ask(ask: string, value?: unknown): Promise<any>; call(who: any, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: any; text: string; cookie: string }>; info: any; admin: any; users: any[]; rooms: string[]; turn: number; code: number }
/** `again`: the same Hub once more, on the home it left. */
export async function open({ repo, out, core, name, mode, people, rooms, again = false }: { repo: string; out: string; core: string; name: string; mode: string; people: number; rooms: number; again?: boolean }): Promise<Hub> {
  const dir = join(out, name); mkdirSync(dir, { recursive: true, mode: 0o700 });
  const child = fork(join(import.meta.dirname, "server.mts"), [repo, dir, mode, String(people), again ? "again" : "new"], { execPath: "/usr/bin/taskset", execArgv: ["-c", core, process.execPath, "--max-old-space-size=768", "--import", join(repo, "node_modules/tsx/dist/loader.mjs")], stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const waiting = new Map<string, (v: any) => void>(); let ready!: (v: any) => void, broken!: (e: Error) => void; const first = new Promise<any>((r, b) => { ready = r; broken = b; });
  child.on("message", (m: any) => m.ready ? ready(m) : waiting.get(m.id)?.(m)); child.on("exit", code => { broken(Error(`${name} ended ${code}`)); for (const w of waiting.values()) w({ failed: `ended ${code}` }); });
  const info = await first, agent = new Agent({ keepAlive: true, maxSockets: 64, ca: info.ca, servername: "hub.example.test" });
  const call: Hub["call"] = (who, method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: info.webPort, path, method, agent, headers: { Host: new URL(info.origin).host, Origin: info.origin, ...(who ? { Cookie: who.cookie, "X-AgEnD-Hub-CSRF": who.csrf } : {}), ...headers, ...(bytes ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bytes) } : {}) } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("error", reject); res.on("end", () => { let json: any = null; try { json = JSON.parse(text); } catch { /* a file */ } resolve({ status: res.statusCode!, json, text, cookie: (res.headers["set-cookie"]?.[0] ?? "").split(";")[0]! }); }); });
    req.setTimeout(20_000, () => req.destroy(Error("timeout"))); req.on("error", reject); req.end(bytes);
  });
  const hub: Hub = { name, info, call, turn: 0, code: 0, users: [], rooms: [], admin: null, signIn: login => signIn(login), pid: child.pid!, gone: new Promise<void>(r => child.on("exit", () => r())), ask: (ask, value) => new Promise(resolve => { const id = randomUUID(); waiting.set(id, v => { waiting.delete(id); resolve(v); }); child.send({ id, ask, value }); }) };
  const signIn = async (login: string) => { const r = await call(null, "POST", "/hub/v1/session", { login, password: `test-${login}` }); if (r.status !== 200) throw Error(`${name} sign-in ${r.status} ${JSON.stringify(r.json)}`); return { cookie: r.cookie, csrf: r.json.csrf, login }; };
  hub.admin = await signIn(info.admin); for (let n = 0; n < 40; n++) hub.users.push(await signIn(`user${n}`));
  for (let n = 0; n < rooms && !again; n++) { const r = await call(hub.admin, "POST", "/hub/v1/rooms", { name: `Room ${n}`, people: [n, n + rooms].map(k => `corp/${personId(k)}`) }); if (r.status !== 200) throw Error(`${name} room ${r.status} ${JSON.stringify(r.json)}`); hub.rooms.push(r.json.room.id); }
  return hub;
}
export function personId(n: number) { const h = createHash("sha256").update(`person ${n}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; }
