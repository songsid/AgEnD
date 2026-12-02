import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const run = promisify(execFile);
const own: Array<{ root: string; server: Server }> = [];
afterEach(async () => {
  for (const h of own.splice(0)) { await new Promise<void>((r, j) => h.server.close(e => e ? j(e) : r())); rmSync(h.root, { recursive: true, force: true }); }
});
async function client() {
  const root = mkdtempSync(join(tmpdir(), "agend-cli-forward-")); const requests: any[] = [];
  const server = createServer((req, res) => {
    let body = ""; req.on("data", chunk => { body += chunk; });
    req.on("end", () => { requests.push(JSON.parse(body)); res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"accepted":true}'); });
  });
  own.push({ root, server });
  await new Promise<void>((r, j) => { server.once("error", j); server.listen(0, "127.0.0.1", r); });
  const port = (server.address() as { port: number }).port;
  // Real client source transpiled to its own private module tree. Only a loopback stub HTTP server is reachable.
  for (const name of ["agent-cli", "cli-flags", "agent-token-header", "agent-file-read", "instance-names", "web-asset-parts", "bundled-skills", "web-experimental", "task-attach-client", "task-file-limits"]) {   // #2163: `skill` reads bundled skills   // #1629: theme asset reads its file here and sends it in parts
    const source = readFileSync(join(import.meta.dirname, "../src/" + name + ".ts"), "utf8");
    writeFileSync(join(root, name + ".js"), ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText);
  }
  symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"), "dir");
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const invoke = async (...args: string[]) => run(process.execPath, [join(root, "agent-cli.js"), ...args], {
    cwd: root, env: { HOME: root, AGEND_HOME: root, AGEND_PORT: String(port), AGEND_INSTANCE_NAME: "leader" }, timeout: 10000,
  });
  return { invoke, requests };
}
describe("CLI explicit references", () => {
  it.each(["send", "delegate", "report", "ask", "broadcast"])("%s accepts --detail without shifting positionals", async command => {
    const h = await client(); await h.invoke(command, "worker", "exact body", "--detail");
    expect(h.requests[0].args).toMatchObject({ detail: true });
    expect(JSON.stringify(h.requests[0].args)).toContain("worker");
    expect(JSON.stringify(h.requests[0].args)).not.toContain("--detail");
  });
  it("M-4098: broadcast reaches everyone only with --all; a bare message names no recipients", async () => {
    const h = await client();
    await h.invoke("broadcast", "to everyone", "--all");
    await h.invoke("broadcast", "to the crew", "crew");
    await h.invoke("broadcast", "to nobody yet");
    expect(h.requests.map(r => r.args)).toEqual([{ message: "to everyone", all: true }, { message: "to the crew", team: "crew" }, { message: "to nobody yet" }]);
  });
  it("M-4098 R1: a message that reads \"--all\" stays the message; it never becomes fleet-wide scope", async () => {
    const h = await client();
    await h.invoke("broadcast", "--all", "ops");
    expect(h.requests.map(r => r.args)).toEqual([{ message: "--all", team: "ops" }]);
  });
  it("M-4098 R1: broadcast with extra words after the team sends nothing", async () => {
    const h = await client(); const r = await h.invoke("broadcast", "msg", "ops", "extra").catch((e: any) => e);
    expect(h.requests).toEqual([]); expect(String(r.stdout ?? r)).toContain("Unexpected broadcast words after the team: extra");
  });
  it.each([["--keep-topcs"], ["--keep_topic"], ["extra"], ["--delete-topic=false"]])("M-4098 R1: delete NAME %s is refused before any request", async word => {
    const h = await client(); const r = await h.invoke("delete", "worker", word).catch((e: any) => e);
    expect(h.requests).toEqual([]); expect(String(r.stdout ?? r)).toContain("Usage: delete NAME [--keep-topic]");
  });
  it("M-4098 R1: delete NAME --keep-topic keeps the topic; delete NAME keeps the default", async () => {
    const h = await client();
    await h.invoke("delete", "worker", "--keep-topic"); await h.invoke("delete", "worker");
    expect(h.requests.map(r => r.args)).toEqual([{ name: "worker", delete_topic: false }, { name: "worker" }]);
  });
  it("delivery-status forwards contains and bare detail without consuming the selector", async () => {
    const h = await client(); await h.invoke("delivery-status", "--detail", "--message-id", "hmsg-test", "--content-includes", "exact SHA");
    expect(h.requests[0]).toMatchObject({ op: "delivery-status", args: { message_id: "hmsg-test", detail: true, content_includes: "exact SHA" } });
  });

  it.each(["send", "delegate"])("%s keeps existing positionals and sends repeatable explicit forwards", async command => {
    const h = await client(); await h.invoke(command, "worker", "exact task", "task", "--forward", "hmsg-first", "--forward", "xmsg-second");
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]).toMatchObject({ instance: "leader", op: command, args: { forwards: ["hmsg-first", "xmsg-second"] } });
    expect(h.requests[0].args[command === "send" ? "message" : "task"]).toBe("exact task");
    expect(h.requests[0].args[command === "send" ? "instance_name" : "target_instance"]).toBe("worker");
  });
  it("message-id lookup carries the verification ID unchanged", async () => {
    const h = await client(); await h.invoke("delivery-status", "--message-id", "hmsg-original");
    expect(h.requests[0]).toMatchObject({ op: "delivery-status", args: { message_id: "hmsg-original" } });
  });
});

describe("reply preview CLI arguments", () => {
  it("passes structured previews without interpreting them as attachment paths", async () => {
    const h = await client(), previews = [{ path: "src/app.ts", line: 1000, endLine: 1002 }];
    await h.invoke("reply", "Changed.", "--previews", JSON.stringify(previews));
    expect(h.requests[0]).toMatchObject({ args: { text: "Changed.", previews } });
    expect(h.requests[0].args).not.toHaveProperty("files");
  });
});
