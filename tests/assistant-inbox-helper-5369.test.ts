import { EventEmitter } from "node:events";
import { chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { follow } = await import(new URL("../scripts/manual/assistant-inbox.mjs", import.meta.url).href);
const origin = "https://assistant.example.org";
const epoch = "00000000-1234-4000-8000-000000000001";
const bearer = "a".repeat(64), ticket = "b".repeat(64);
const event = { type: "event", kind: "reply", agent: "A", epoch, seq: 8 };
let dir: string, file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "helper-"));
  file = join(dir, "cursor");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Only in-memory HTTP and socket peers. Each inner array is one connection.
function fixture(...links: unknown[][]) {
  const sent: unknown[] = [], output: unknown[] = [], checkpoints: unknown[] = [];
  const dials: unknown[] = [];
  const current = () => JSON.parse(readFileSync(file, "utf8"));
  class Socket extends EventEmitter {
    readyState = 1;
    constructor(url: string, protocol: string, options: unknown) {
      super();
      dials.push({ url, protocol, options });
      const messages = links.shift()!;
      queueMicrotask(() => {
        this.emit("open");
        for (const message of messages) this.emit("message", JSON.stringify(message));
        setImmediate(() => this.terminate());
      });
    }
    send(raw: string) {
      sent.push(JSON.parse(raw));
      checkpoints.push(current());
    }
    terminate() { this.readyState = 3; this.emit("close"); }
  }
  const request = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === origin + "/mcp/fleet") return Response.json({ id: 8, result: { content: [
      { text: JSON.stringify({ agent: "A", answers: [{ text: "untrusted" }] }) }] } });
    if (!links.length) return new Response(null, { status: 401 });
    return Response.json({ ticket, epoch, after: dials.length ? 10 : 7 });
  });
  const print = vi.fn(async (row: unknown) => { output.push(row); });
  const sleep = vi.fn(async () => {});
  const run = (...args: string[]) => follow([origin, file, "A", ...args], {
    readToken: () => bearer, request, print, Socket, sleep,
  });
  return { run, current, sent, output, checkpoints, dials, request, print, sleep };
}
const ready = { type: "ready", epoch, oldest: 1, high: 10 };

describe("fixed-link assistant helper", () => {
  it.each(["http://assistant.example.org", "https://name@example.org", origin + "/path", origin + "?query",
    origin + "#hash", "https://temp.trycloudflare.com", "https://temp.trycloudflare.com."])("rejects %s before reading the token", async address => {
    const readToken = vi.fn();
    await expect(follow([address, file, "A"], { readToken })).rejects.toThrow("arguments");
    expect(readToken).not.toHaveBeenCalled();
  });

  it.each(["mode", "symlink", "hardlink", "directory"])("refuses an unsafe cursor (%s) before a request", async mode => {
    writeFileSync(file, JSON.stringify({ epoch, after: 7 }), { mode: 0o600 });
    if (mode === "mode") chmodSync(file, 0o644);
    if (mode === "directory") chmodSync(dir, 0o755);
    if (mode === "symlink") { rmSync(file); symlinkSync(join(dir, "target"), file); }
    if (mode === "hardlink") linkSync(file, join(dir, "alias"));
    const f = fixture();
    await expect(f.run()).rejects.toThrow("cursor");
    expect(f.request).not.toHaveBeenCalled();
  });

  it("uses distinct bearer headers, saves before acknowledging, resumes from disk and stops on refusal", async () => {
    const f = fixture([ready, { ...event, text: "ignored" }], [ready, { ...event, seq: 9 }]);
    await expect(f.run()).rejects.toThrow("refused");
    expect(f.request).toHaveBeenCalledTimes(3);
    for (const [url, init] of f.request.mock.calls) {
      expect(url).toBe(origin + "/mcp/fleet/events/ticket");
      expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { authorization: "Bearer " + bearer },
        body: JSON.stringify({ agents: ["A"] }) });
    }
    expect(f.dials).toHaveLength(2);
    expect(f.dials[0]).toMatchObject({ url: "wss://assistant.example.org/mcp/fleet/events", protocol: "agend.events.v1",
      options: { followRedirects: false, headers: { authorization: "Bearer " + ticket } } });
    expect(f.sent).toEqual([{ type: "resume", epoch, after: 7 }, { type: "ack", epoch, through: 8 },
      { type: "resume", epoch, after: 8 }, { type: "ack", epoch, through: 9 }]);
    expect(f.checkpoints).toEqual([7, 8, 8, 9].map(after => ({ epoch, after })));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(f.output[1]).toEqual(event);
    expect(JSON.stringify(f.output)).not.toContain(bearer);
    expect(JSON.stringify(f.output)).not.toContain(ticket);
    expect(f.sleep).toHaveBeenCalledTimes(2);
  });

  it("calls only read_answer on explicit opt-in", async () => {
    const f = fixture([ready, event]);
    await expect(f.run("--read")).rejects.toThrow("refused");
    const [url, init] = f.request.mock.calls[1]!;
    expect(url).toBe(origin + "/mcp/fleet");
    expect(JSON.parse(String(init.body))).toEqual({ jsonrpc: "2.0", id: 8, method: "tools/call",
      params: { name: "read_answer", arguments: { agent: "A" } } });
    expect(f.output[1]).toEqual({ ...event, answers: [{ text: "untrusted" }] });
  });

  it.each([{ ...event, agent: "B" }, { ...event, seq: 9 }, { ...event, kind: "approval" }])("rejects a mismatched notice before reading or advancing", async frame => {
    const f = fixture([ready, frame]);
    await expect(f.run("--read")).rejects.toThrow("sequence");
    expect(f.current().after).toBe(7);
    expect(f.sent).toHaveLength(1);
    expect(f.request).toHaveBeenCalledTimes(1);
  });

  it("reports a gap without overwriting a prior generation or reconnecting", async () => {
    const prior = { epoch: "00000000-1234-4000-8000-000000000002", after: 3 };
    writeFileSync(file, JSON.stringify(prior), { mode: 0o600 });
    const f = fixture([{ type: "gap", epoch, oldest: 1, high: 7 }]);
    await expect(f.run()).rejects.toThrow("gap");
    expect(f.output).toEqual([{ type: "gap", oldest: 1, high: 7 }]);
    expect(f.current()).toEqual(prior);
    expect(f.sleep).not.toHaveBeenCalled();
  });

  it("never follows a ticket redirect", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce(Response.redirect("https://elsewhere.example.org"));
    await expect(f.run()).rejects.toThrow("refused");
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(existsSync(file)).toBe(false);
  });
});
