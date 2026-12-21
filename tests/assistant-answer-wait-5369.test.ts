import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import { OwnerAppControl, ownerAppSocketPath } from "../src/connect/control.js";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchOwnerApp, ownerAppSchemas } from "../src/connect/protocol.js";
import { createOwnerAppService } from "../src/connect/service.js";
import { MuseDoorTokens } from "../src/muse-door-tokens.js";
import { museDoorToolsList } from "../src/muse-door.js";
import { handleWebRequest } from "../src/web-api.js";
import { WebChatHistory } from "../src/web-chat-history.js";

function fixture(lines: string[] = []) {
  const history = new WebChatHistory();
  let identity = {}, visible = true;
  const service = createOwnerAppService({
    assistantLogger: { info: line => { lines.push(line); } },
    history, current: () => true, agents: () => visible ? [{ name: "A", backend: "test", status: "idle" }] : [],
    identity: () => identity, board: () => null, deliver: async () => false,
  });
  const append = (text: string, instance = "A", role = "agent", reserved?: number) =>
    history.record({ instance, role, text, sender: instance, ts: new Date().toISOString(), reserved });
  const read = (args: object, signal?: AbortSignal) =>
    dispatchOwnerApp(service, "read_answer", { agent: "A", ...args }, () => true, signal);
  return { history, service, append, read, hide: () => { visible = false; }, replace: () => { identity = {}; } };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("read_answer wait", () => {
  it("pairs each wait with its outcome without logging answers or cursors", async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const { read, append, history, hide } = fixture(lines);
    const timeout = read({ wait_ms: 10 });
    await vi.advanceTimersByTimeAsync(10);
    await timeout;
    const abort = new AbortController();
    const cancelled = read({ wait_ms: 10 }, abort.signal);
    abort.abort();
    await expect(cancelled).rejects.toThrow("connection changed");
    const pending = read({ wait_ms: 10 });
    append("private message");
    await pending;
    const after = history.pollCursor();
    const lost = read({ after, wait_ms: 10 });
    hide();
    append("hidden");
    await expect(lost).rejects.toThrow();
    const events = lines.map(line => JSON.parse(line.slice("assistant-inbox ".length)));
    expect(events.map(e => e.event)).toEqual(Array(4).fill(["wait_start", "wait_end"]).flat());
    expect(events.filter(e => e.event === "wait_end").map(e => e.outcome)).toEqual(["timeout", "aborted", "reply", "refused"]);
    expect(lines.join("")).not.toContain("private message");
    expect(lines.join("")).not.toContain(after);
  });

  it("advertises the integer bound and rejects invalid waits", () => {
    expect(museDoorToolsList().find(t => t.name === "read_answer")?.inputSchema)
      .toMatchObject({ properties: { wait_ms: { type: "integer", minimum: 0, maximum: 10_000 } } });
    for (const wait_ms of [-1, 0.5, "1", 10_001, null])
      expect(ownerAppSchemas.read_answer.safeParse({ agent: "A", wait_ms }).success).toBe(false);
  });

  it("keeps default and zero immediate, and returns available pages without arming", async () => {
    const { read, history, append } = fixture();
    const arm = vi.spyOn(history, "waitForAnswer");
    const after = history.pollCursor();
    expect(await read({})).toMatchObject({ answers: [], after });
    expect(await read({ wait_ms: 0 })).toMatchObject({ answers: [], after });
    const first = append("one");
    append("two");
    expect(await read({ after, wait_ms: 10_000, limit: 1 })).toMatchObject({
      answers: [{ text: "one" }], after: history.cursorOf(first), more: true,
    });
    expect(arm).not.toHaveBeenCalled();
  });

  it("wakes only on the requested agent, including a reserved reply recorded late", async () => {
    vi.useFakeTimers();
    const { read, history, append } = fixture();
    const reserved = history.reserve("A");
    const after = history.pollCursor();
    const answer = read({ after, wait_ms: 10_000 });
    append("foreign", "B");
    append("question", "A", "user");
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(1);
    const reply = append("arrived", "A", "agent", reserved);
    expect(await answer).toMatchObject({ answers: [{ text: "arrived" }], after: history.cursorOf(reply) });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out at ten seconds, preserves the cursor and releases the limited slots", async () => {
    vi.useFakeTimers();
    const { read, history } = fixture();
    const after = history.pollCursor();
    const waits = Array.from({ length: 32 }, () => read({ after, wait_ms: 10_000 }));
    expect(await read({ after, wait_ms: 10_000 })).toMatchObject({ answers: [], after });
    await vi.advanceTimersByTimeAsync(9999);
    expect(vi.getTimerCount()).toBe(32);
    await vi.advanceTimersByTimeAsync(1);
    for (const page of await Promise.all(waits)) expect(page).toMatchObject({ answers: [], after });
    const abort = new AbortController();
    const next = read({ wait_ms: 20 }, abort.signal);
    expect(vi.getTimerCount()).toBe(1);
    abort.abort();
    await expect(next).rejects.toThrow("connection changed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors a shorter deadline and checks authority before re-reading on timeout", async () => {
    vi.useFakeTimers();
    const { service, history } = fixture();
    let live = true;
    const list = vi.spyOn(history, "list");
    const pending = dispatchOwnerApp(service, "read_answer", { agent: "A", wait_ms: 37 }, () => live);
    await vi.advanceTimersByTimeAsync(36);
    expect(vi.getTimerCount()).toBe(1);
    live = false;
    const refusal = expect(pending).rejects.toThrow("connection changed");
    await vi.advanceTimersByTimeAsync(1);
    await refusal;
    expect(list).toHaveBeenCalledOnce();
  });

  it("rechecks membership even when the agent identity and the connection stay current", async () => {
    const { history, read, hide, append } = fixture();
    const list = vi.spyOn(history, "list");
    const pending = read({ wait_ms: 10_000 });
    hide();
    append("no longer visible");
    await expect(pending).rejects.toThrow("does not belong");
    expect(list).toHaveBeenCalledOnce();
  });

  it.skipIf(process.platform === "win32")("releases the local wait when its Unix peer closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aw-"));
    const { service, history } = fixture();
    const control = new OwnerAppControl(dir, service);
    const arm = vi.spyOn(history, "waitForAnswer");
    try {
      await control.listen();
      const peer = connect(ownerAppSocketPath(dir));
      try {
        peer.write(JSON.stringify({ id: randomUUID(), operation: "read_answer", input: { agent: "A", wait_ms: 10_000 } }) + "\n");
        await vi.waitFor(() => expect(arm).toHaveBeenCalledOnce());
        const pending = arm.mock.results[0]!.value as Promise<void>;
        const released = vi.fn();
        void pending.then(released);
        expect(arm.mock.calls[0]![3]?.aborted).toBe(false);
        peer.destroy();
        await vi.waitFor(() => expect(released).toHaveBeenCalledOnce(), { timeout: 1000 });
        expect(arm.mock.calls[0]![3]?.aborted).toBe(true);
      } finally { peer.destroy(); }
    } finally {
      await control.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not wake before the requested cursor", async () => {
    vi.useFakeTimers();
    const { read, history, append } = fixture();
    const after = history.pollCursor().replace(/-0$/, "-1");
    const pending = read({ after, wait_ms: 500 });
    append("at cursor");
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(1);
    append("past cursor");
    expect(await pending).toMatchObject({ answers: [{ text: "past cursor" }] });
  });

  it("refuses an agent replaced under the same name", async () => {
    const { read, replace, append } = fixture();
    const pending = read({ wait_ms: 500 });
    replace();
    append("replacement");
    await expect(pending).rejects.toThrow("connection changed");
  });

  it.each(["reply", "revoke", "close"])("uses the live request authority over loopback HTTP on %s", async mode => {
    const dir = mkdtempSync(join(tmpdir(), "answer-wait-"));
    const { service, history, append } = fixture();
    const tokens = new MuseDoorTokens(dir);
    const { record, secret } = tokens.create("fixture", "person:test:1", "Owner");
    const ctx = { dataDir: dir, webToken: null, webSessions: { findByHandle: () => null },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      museDoorOwnerCurrent: () => true, museDoorService: async () => service };
    const server = createServer((req, res) => {
      handleWebRequest(req, res, new URL("/mcp/fleet", "http://127.0.0.1"), ctx as never);
    });
    const abort = new AbortController();
    try {
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing loopback port");
      const arm = vi.spyOn(history, "waitForAnswer");
      const response = fetch("http://127.0.0.1:" + address.port + "/mcp/fleet", {
        method: "POST", headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
        signal: abort.signal, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "read_answer", arguments: { agent: "A", wait_ms: 10_000 } } }),
      });
      await vi.waitFor(() => expect(arm).toHaveBeenCalledOnce());
      if (mode === "close") {
        abort.abort();
        await expect(response).rejects.toMatchObject({ name: "AbortError" });
        await vi.waitFor(() => expect(arm.mock.calls[0]![3]?.aborted).toBe(true));
        return;
      }
      if (mode === "revoke") expect(tokens.revoke(record.id)).toBe(true);
      append("fixture reply");
      const body = await (await response).json();
      if (mode === "revoke") {
        expect(body).toMatchObject({ error: { code: -32602 } });
        expect(JSON.stringify(body)).not.toContain("fixture reply");
      } else {
        expect(JSON.parse(body.result.content[0].text)).toMatchObject({ answers: [{ text: "fixture reply" }] });
      }
    } finally {
      abort.abort();
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
