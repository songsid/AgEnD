import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { startLinuxTerminal } from "../src/linux-runtime-terminal.js";
import type { TerminalEvent } from "../src/linux-runtime-transcript.js";
import { LinuxTurnWorker, type TerminalLookup } from "../src/linux-runtime-worker.js";
import { LinuxPairings } from "../src/linux-runtime-pairing.js";
import { runtimeClaimFingerprint } from "../src/runtime-protocol.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLinuxExec, type LinuxExecInput, type LinuxText } from "../src/linux-runtime-exec.js";
import type { LinuxPolicy } from "../src/linux-runtime-readiness.js";
import { LinuxTurns } from "../src/linux-runtime-turns.js";

// A scratch executable that only speaks fixture JSON. Never searches PATH or delegates to a CLI.
const fixture = String.raw`
const fs = require("node:fs");
const args = process.argv.slice(2);
const home = process.env.HOME;
const codex = !!process.env.CODEX_HOME;
const file = name => home + "/" + name;
const event = value => console.log(JSON.stringify(value));
if (args.join(" ") === (codex ? "login status" : "auth status")) {
  fs.writeFileSync(file("probed"), "");
  const ok = !fs.existsSync(file("signed-out"));
  if (codex) console.error(ok ? "Logged in" : "Not logged in");
  else event({ loggedIn: ok });
} else {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", s => input += s);
  process.stdin.on("end", () => {
    fs.appendFileSync(file("launches"), "1");
    fs.writeFileSync(file("capture"), JSON.stringify({ args, input, cwd: process.cwd(), env: process.env }));
    console.error("fixture-private-stderr");
    if (input === "bad") return console.log("not-json");
    if (input === "large") return console.log("x".repeat(530000));
    if (input === "error") return event({ type: "error", message: "fixture-private-error" });
    if (input === "nonzero") process.exitCode = 3;
    const recording = fs.readFileSync(file(codex ? "codex.jsonl" : "claude.jsonl"), "utf8");
    if (input === "tree" || input === "linger") {
      // Keep the group alive independently of the provider. The orphan control
      // inherits no pipes, so only the process-group probe can detect it.
      const sub = require("node:child_process").spawn(process.execPath, ["-e", [
        'const fs = require("node:fs");',
        'setInterval(() => { if (!fs.existsSync(process.env.HOME + "/alive")) process.exit(); }, 20);',
        'setTimeout(() => process.exit(), 10000);',
        'process.send("ready");',
      ].join("\n")], { stdio: ["ignore", input === "tree" ? 1 : "ignore", "ignore", "ipc"] });
      sub.once("message", () => {
        fs.writeFileSync(file("descendant"), String(sub.pid));
        sub.disconnect();
        sub.unref();
        if (input === "tree") setTimeout(() => process.exit(9), 10000);
        process.stdout.write(recording);
      });
      return;
    }
    if (input === "command") event({ type: "item.completed", item: {
      type: "command_execution", command: "fixture-command", aggregated_output: "fixture-private-output",
    } });
    if (input === "late") return process.stdout.write(recording + recording.trimEnd().split("\n").at(-2) + "\n");
    if (input === "wait" || input === "partial") {
      process.stdout.write(recording.trimEnd().split("\n").slice(0, -1).join("\n") + "\n");
      if (input === "wait") setTimeout(() => process.exit(9), 10000);
      return;
    }
    if (input === "repeat") {
      const lines = recording.trimEnd().split("\n");
      lines.splice(-1, 0, lines.at(-2));
      return process.stdout.write(lines.join("\n"));
    }
    process.stdout.write(recording);
  });
}
`;

describe.runIf(process.platform === "linux")("dormant Linux one-turn adapters", () => {
  let home: string, turns: LinuxTurns, policy: LinuxPolicy, input: LinuxExecInput;
  const output: LinuxText[] = [];
  const send = () => startLinuxExec(turns, 1, policy, input, chunk => { output.push(chunk); });
  const file = (name: string) => join(home, name);
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "linux-exec-"));
    vi.stubEnv("AGEND_HOME", home);
    vi.stubEnv("TEST_PRIVATE_PARENT", "fixture-parent");
    mkdirSync(file("profile"), { mode: 0o700 });
    const recordings = join(__dirname, "fixtures", "linux-runtime-5285");
    writeFileSync(file("codex.jsonl"), readFileSync(join(recordings, "codex-0.177.4.jsonl")));
    writeFileSync(file("claude.jsonl"), readFileSync(join(recordings, "claude-2.1.346.jsonl")));
    // Keep this extensionless Node fixture on CommonJS even inside an ESM TMPDIR.
    writeFileSync(join(home, "package.json"), '{"type":"commonjs"}');
    const executable = file("fixture-only");
    writeFileSync(executable, "#!" + process.execPath + "\n" + fixture, { mode: 0o700 });
    const agentId = randomUUID();
    policy = { machineId: randomUUID(), home, roots: [], accounts: [
      { backend: "codex", name: "work", executable, profile: file("profile") },
    ] };
    input = { agentId, requestId: randomUUID(), prompt: "test $(ignored)\n--help", selection: {
      backend: "codex", name: "work", agentId, workspace: { kind: "private" },
    } };
    turns = new LinuxTurns(home, policy.machineId);
    output.length = 0;
  });
  let server: WebSocketServer | undefined, fleet: LinuxPairings | undefined;
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    fleet?.close();
    fleet = undefined;
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
    await vi.waitFor(() => turns.close(), { timeout: 4500 });
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  function ready() {
    turns.connect(policy.machineId, 1);
    turns.reconcile(1, []);
  }

  it("never probes or launches before reconciliation or for mismatched IDs and extra arguments", () => {
    expect(send).toThrow("invalid-turn");
    turns.connect(policy.machineId, 1);
    expect(send).toThrow("invalid-turn");
    turns.reconcile(1, []);
    expect(() => startLinuxExec(turns, 1, { ...policy, machineId: randomUUID() }, input, vi.fn())).toThrow();
    expect(() => startLinuxExec(turns, 1, policy, { ...input, agentId: randomUUID() }, vi.fn())).toThrow();
    Object.assign(input, { args: ["--help"] });
    expect(send).toThrow("invalid-turn");
    expect(existsSync(file("probed"))).toBe(false);
    expect(existsSync(file("launches"))).toBe(false);
  });

  it.each(["codex", "claude-code"] as const)("runs only the selected %s fixture, emits assistant text and rejects replay", async backend => {
    ready();
    input.selection.backend = policy.accounts[0].backend = backend;
    const { agentId, requestId } = input;
    expect(await send()).toEqual({ agentId, requestId, state: "completed" });
    expect(output).toEqual([{ agentId, requestId, generation: 1, sequence: 1, text: "OK" }]);
    const { args, env, cwd, input: prompt } = JSON.parse(readFileSync(file("capture"), "utf8"));
    expect(prompt).toBe(input.prompt);
    expect(args).not.toContain(input.prompt);
    expect(cwd).toBe(file(".agend-linux-workspaces/" + policy.machineId + "/" + agentId));
    expect(env.TEST_PRIVATE_PARENT).toBeUndefined();
    expect(env.AGEND_HOME).toBeUndefined();
    expect(env.DISABLE_AUTOUPDATER).toBe("1");
    if (backend === "codex") {
      expect(env.CODEX_HOME).toBe(file("profile"));
      expect(args).toEqual(expect.arrayContaining(["exec", "--json", "--sandbox", "read-only", "-C", cwd]));
    } else {
      expect(env.CLAUDE_CONFIG_DIR).toBe(file("profile"));
      expect(args).toEqual(expect.arrayContaining(["--print", "--strict-mcp-config", "Read,Glob,Grep", "plan"]));
    }
    expect(send).toThrow("invalid-turn");
    expect(readFileSync(file("launches"), "utf8")).toBe("1");
  });

  it.each(["codex", "claude-code"] as const)("requires the local grant before %s writes", async backend => {
    ready();
    input.selection.backend = policy.accounts[0].backend = backend;
    input.selection.permission = "workspace-write";
    expect((await send()).state).toBe("failed");
    expect(existsSync(file("launches"))).toBe(false);
    policy.accounts[0].writable = true;
    input.requestId = randomUUID();
    expect((await send()).state).toBe("completed");
    const { args } = JSON.parse(readFileSync(file("capture"), "utf8"));
    expect(args).toContain(backend === "codex" ? "workspace-write" : "acceptEdits");
    if (backend === "claude-code") expect(args).toContain("--strict-mcp-config");
  });

  it("does not dispatch after sign-out or disconnect during preflight", async () => {
    ready();
    writeFileSync(file("signed-out"), "");
    expect((await send()).state).toBe("failed");
    rmSync(file("signed-out"));
    input.requestId = randomUUID();
    const pending = send();
    turns.disconnect(1);
    expect((await pending).state).toBe("cancelled");
    expect(existsSync(file("launches"))).toBe(false);
  });

  it.each(["bad", "large", "nonzero", "partial", "error"])("fails closed on %s and never exposes diagnostics", async prompt => {
    ready();
    input.prompt = prompt;
    const receipt = await send();
    expect(receipt.state).toBe("failed");
    expect(JSON.stringify({ receipt, output })).not.toContain("private");
  });

  it("rechecks the durable generation after preflight even without an abort signal", async () => {
    ready();
    const pending = send();
    const next = new LinuxTurns(home, policy.machineId);
    try {
      next.connect(policy.machineId, 2);
      expect((await pending).state).toBe("cancelled");
      expect(existsSync(file("launches"))).toBe(false);
      expect(next.reconcile(2, [input])).toEqual([{
        agentId: input.agentId, requestId: input.requestId, state: "cancelled",
      }]);
    } finally { next.close(); }
  });

  it("suppresses later chunks after losing the generation during streaming", async () => {
    ready();
    input.prompt = "repeat";
    const next = new LinuxTurns(home, policy.machineId);
    try {
      const result = await startLinuxExec(turns, 1, policy, input, chunk => {
        output.push(chunk);
        next.connect(policy.machineId, 2);
      });
      expect(output.map(c => c.text)).toEqual(["OK"]);
      expect(result.state).toBe("cancelled");
    } finally { next.close(); }
  });

  it("fails the turn if delivering a chunk fails without exposing transport errors", async () => {
    ready();
    const result = await startLinuxExec(turns, 1, policy, input, () => { throw Error("private-fixture"); });
    expect(result).toEqual({ requestId: input.requestId, agentId: input.agentId, state: "failed" });
  });

  it.each([["command", "completed"], ["late", "failed"]])(
    "filters Codex command text and rejects assistant text after completion (%s)", async (prompt, state) => {
      ready();
      input.prompt = prompt;
      expect((await send()).state).toBe(state);
      expect(output.map(chunk => chunk.text)).toEqual(["OK"]);
    });

  it.each(["tree", "linger"])("checks the whole process group at close (%s)", async prompt => {
    ready();
    input.prompt = prompt;
    writeFileSync(file("alive"), "");
    try {
      const receipt = await startLinuxExec(turns, 1, policy, input, chunk => {
        if (prompt === "tree") turns.cancel(1, chunk);
      });
      const pid = Number(readFileSync(file("descendant"), "utf8"));
      if (prompt === "tree") {
        expect(receipt.state).toBe("cancelled");
        expect(existsSync("/proc/" + pid)).toBe(false);
      } else {
        expect(process.kill(pid, 0)).toBe(true);
        expect(receipt.state).toBe("unknown");
        expect(turns.reconcile(1, [])).toEqual([receipt]);
      }
    } finally {
      rmSync(file("alive"));
      if (existsSync(file("descendant"))) {
        const pid = readFileSync(file("descendant"), "utf8");
        await vi.waitFor(() => expect(existsSync("/proc/" + pid)).toBe(false));
      }
    }
  });

  it("stops an active provider on cancellation and ignores further output", async () => {
    ready();
    input.prompt = "wait";
    const result = await startLinuxExec(turns, 1, policy, input, chunk => {
      output.push(chunk);
      turns.cancel(1, chunk);
    });
    expect(result.state).toBe("cancelled");
    expect(output.map(c => c.text)).toEqual(["OK"]);
    expect(turns.reconcile(1, [])).toEqual([]);
  });
  async function loopback() {
    server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("missing-loopback");
    return async () => {
      const accepted = once(server!, "connection");
      const socket = new WebSocket("ws://127.0.0.1:" + address.port);
      sockets.push(socket);
      await once(socket, "open");
      const [peer] = await accepted;
      return { socket, peer: peer as WebSocket };
    };
  }

  async function paired(lookup?: TerminalLookup) {
    const connect = await loopback();
    const dir = file("fleet");
    mkdirSync(dir, { mode: 0o700 });
    const linux = fleet = new LinuxPairings(dir, Date.now, true);
    const pair = linux.pair({ platform: "linux", name: "fixture", environment: "native", code: linux.issue().code });
    const machine = pair.machineId;
    linux.approve(machine, runtimeClaimFingerprint(pair.claimSecret));
    const claimed = linux.claim({ platform: "linux", machineId: machine, claimSecret: pair.claimSecret });
    if (claimed.status !== "approved") throw Error("fixture-approval");
    turns.close();
    policy.machineId = machine;
    turns = new LinuxTurns(home, machine);
    const worker = new LinuxTurnWorker(turns, policy, lookup);
    const dispatch = linux.dispatch!;
    async function attach() {
      const { socket, peer } = await connect();
      linux.accept("Bearer linux." + claimed.credential)!(peer);
      const frames: string[] = [];
      peer.on("message", data => frames.push(JSON.parse(data.toString()).type));
      const stop = worker.attach(socket, "native");
      await vi.waitFor(() => expect(frames).toContain("turn.ready"), { timeout: 4000 });
      const generation = linux.list()[0].generation;
      return { stop, frames, peer, socket, generation, start: () =>
        dispatch.start(machine, generation, input, chunk => { output.push(chunk); }) };
    }
    return { attach, dispatch, machine };
  }

  it("refuses a revoked turn.tail read even when the authorized Fleet still has a valid cursor", async () => {
    const agentId = input.agentId, sessionId = randomUUID();
    let terminal: ReturnType<typeof startLinuxTerminal> | undefined;
    const current = vi.fn(() => true);
    const capabilities = ["linux", "exec", "linux-turns", "linux-terminal"];
    const grant = (generation: number) => ({ machineId: policy.machineId, generation, agentId, sessionId, capabilities, current });
    const { attach, dispatch, machine } = await paired((_agent, _session, generation) =>
      terminal && { terminal, grant: grant(generation) });
    const { generation, frames } = await attach();
    let exit!: () => void;
    const exited = new Promise<void>(resolve => { exit = resolve; });
    terminal = startLinuxTerminal(turns, {
      uncertain: vi.fn(),
      spawn(_location, _backend, push) {
        push("private output");
        return { exited, stop: exit, write: () => "written" };
      },
    }, policy, input.selection, sessionId, grant(generation));
    try {
      expect(await terminal.ready).toBe(true);
      const valid = grant(generation);
      expect(terminal.read(valid, 0)).toEqual({ kind: "output", sequence: 1, text: "private output" });
      expect(() => terminal!.read(grant(generation + 1), 0)).toThrow("terminal-unavailable");
      expect(() => terminal!.read({ ...valid, capabilities: capabilities.slice(0, -1) }, 0)).toThrow("terminal-unavailable");
      current.mockReturnValue(false);
      expect(() => terminal!.read(valid, 0)).toThrow("terminal-unavailable");
      const append = vi.fn(() => true);
      current.mockClear();
      expect(await dispatch.resumeTerminal({ machineId: machine, generation, agentId, sessionId,
        current: () => true, cursor: () => 0, append })).toBe("offline");
      expect(current).toHaveBeenCalled();
      expect(frames).not.toContain("turn.tail.result");
      expect(append).not.toHaveBeenCalled();
    } finally {
      exit();
      await terminal.finished;
    }
  });

  it.each(["machineId", "agentId", "sessionId", "generation"])("rejects a turn.tail lookup with mismatched %s before reading", async key => {
    const read = vi.fn(() => ({ kind: "live" as const }));
    const lookup: TerminalLookup = (agentId, sessionId, generation) => ({
      terminal: { read },
      grant: { machineId: policy.machineId, agentId, sessionId, generation,
        capabilities: ["linux", "exec", "linux-turns", "linux-terminal"], current: () => true,
        [key]: key === "generation" ? generation + 1 : randomUUID() },
    });
    const { attach, dispatch, machine } = await paired(lookup);
    const { generation, frames } = await attach();
    expect(await dispatch.resumeTerminal({ machineId: machine, generation, agentId: input.agentId,
      sessionId: randomUUID(), current: () => true, cursor: () => 0, append: () => false })).toBe("offline");
    expect(read).not.toHaveBeenCalled();
    expect(frames).not.toContain("turn.tail.result");
  });

  it("resumes the same PTY via the paired channel and deduplicates a reply lost mid-output", async () => {
    let terminal: ReturnType<typeof startLinuxTerminal> | undefined;
    const sessionId = randomUUID(), agentId = input.agentId;
    const grant = (generation: number) => ({ machineId: policy.machineId, generation, agentId, sessionId,
      capabilities: ["linux", "exec", "linux-turns", "linux-terminal"], current: () => true });
    const { attach, dispatch, machine } = await paired((agent, session, generation) =>
      terminal && agent === agentId && session === sessionId ? { terminal, grant: grant(generation) } : undefined);
    const first = await attach();
    let emit!: (text: string) => void, exit!: () => void;
    const exited = new Promise<void>(resolve => { exit = resolve; });
    const spawn = vi.fn((_location, _backend, push) => {
      emit = push;
      push("before");
      return { exited, stop: exit, write: () => "written" as const };
    });
    terminal = startLinuxTerminal(turns, { spawn, uncertain: vi.fn() }, policy, input.selection, sessionId, grant(first.generation));
    const history: TerminalEvent[] = [];
    const source = { machineId: machine, agentId, sessionId, generation: first.generation,
      current: () => true, cursor: () => history.at(-1)?.sequence ?? 0,
      append: (expected: number, event: TerminalEvent) => {
        expect(expected).toBe(history.at(-1)?.sequence ?? 0);
        history.push(event);
        return true;
      } };
    try {
      expect(await terminal.ready).toBe(true);
      expect(await dispatch.resumeTerminal(source)).toBe("output");
      emit("during");
      const send = first.socket.send.bind(first.socket);
      vi.spyOn(first.socket, "send").mockImplementation(data => {
        if (JSON.parse(String(data)).type === "turn.tail.result") first.stop();
        else send(data);
      });
      expect(await dispatch.resumeTerminal(source)).toBe("offline");
      expect(await dispatch.resumeTerminal(source)).toBe("offline");
      emit("after");
      const second = await attach();
      expect(await dispatch.resumeTerminal(source)).toBe("stale");
      source.generation = second.generation;
      const respond = second.socket.send.bind(second.socket);
      vi.spyOn(second.socket, "send").mockImplementation(data => { respond(data); respond(data); });
      expect(await dispatch.resumeTerminal(source)).toBe("output");
      expect(await dispatch.resumeTerminal(source)).toBe("output");
      expect(await dispatch.resumeTerminal(source)).toBe("live");
      expect(history).toEqual(["before", "during", "after"].map((text, i) => ({ kind:"output", sequence:i+1, text })));
      expect(await dispatch.resumeTerminal({ ...source, sessionId: randomUUID() })).toBe("unknown");
      expect(await dispatch.resumeTerminal({ ...source, agentId: randomUUID() })).toBe("lost");
      expect(spawn).toHaveBeenCalledTimes(1);
      emit("x".repeat(1024 * 258));
      expect(await dispatch.resumeTerminal(source)).toBe("gap");
      expect(history.at(-1)).toEqual({ kind:"gap", first:4, sequence:5 });
      expect(await dispatch.resumeTerminal(source)).toBe("output");
      expect(history.at(-1)?.sequence).toBe(6);
    } finally {
      exit();
      await terminal.finished;
    }
  });

  it("keeps terminal reads off older per-turn connections", async () => {
    const { attach, dispatch, machine } = await paired();
    const { generation, frames } = await attach();
    expect(await dispatch.resumeTerminal({ machineId: machine, generation, agentId: input.agentId,
      sessionId: randomUUID(), current: () => true, cursor: () => 0, append: () => false })).toBe("unsupported");
    expect(frames).not.toContain("turn.tail.result");
  });

  it.each(["codex", "claude-code"] as const)("streams the pinned %s fixture over the paired turn channel", async backend => {
    input.selection.backend = policy.accounts[0].backend = backend;
    const { attach, dispatch, machine } = await paired();
    expect(existsSync(file("probed"))).toBe(false);
    const { frames, start, generation } = await attach();
    expect((await start()).state).toBe("completed");
    expect(frames).toEqual(["hello", "inventory", "turn.ready", "turn.accepted", "turn.text", "turn.end"]);
    expect(output).toEqual([{ agentId: input.agentId, requestId: input.requestId, generation, sequence: 1, text: "OK" }]);
    expect(dispatch.receipt(machine, input)?.state).toBe("completed");
    expect(start).toThrow();
    expect(readFileSync(file("launches"), "utf8")).toBe("1");
  });

  async function workerLink(generation = 1) {
    // Raw frames bypass Fleet dispatch, which normally fills in the default permission.
    input.selection.permission = "read-only";
    const { socket, peer } = await (await loopback())();
    const frames: string[] = [];
    peer.on("message", data => frames.push(JSON.parse(data.toString()).type));
    new LinuxTurnWorker(turns, policy).attach(socket, "native");
    const send = (type: string, body: object = {}) =>
      peer.send(JSON.stringify({ v: 1, machineId: policy.machineId, generation, type, ...body }));
    const welcome = once(socket, "message");
    send("welcome");
    await welcome;
    const waitReady = () => vi.waitFor(() => expect(frames).toContain("turn.ready"), { timeout: 3000 });
    return { send, socket, frames, waitReady };
  }

  const turnId = () => ({ agentId: input.agentId, requestId: input.requestId });

  it("rejects a start during the inventory probe even if the journal is already reconciled", async () => {
    const { socket, frames } = await workerLink();
    // Isolate transport readiness from the independent journal guard.
    turns.reconcile(1, []);
    const closed = once(socket, "close");
    // Deliver both frames in the same tick so the async probe cannot finish between them.
    const header = { v: 1, machineId: policy.machineId, generation: 1 };
    for (const frame of [{ type: "turn.sync", pending: [] }, { type: "turn.start", input }])
      socket.emit("message", Buffer.from(JSON.stringify({ ...header, ...frame })), false);
    await closed;
    expect(frames).not.toContain("turn.accepted");
    turns.connect(policy.machineId, 2);
    expect(turns.reconcile(2, [turnId()])).toEqual([]);
    expect(existsSync(file("launches"))).toBe(false);
  });

  it("ignores a late cancel and completes another turn on the same link", async () => {
    const { attach, machine } = await paired();
    const { peer, generation, start, frames } = await attach();
    expect((await start()).state).toBe("completed");
    const ended = turnId();
    peer.send(JSON.stringify({ v: 1, type: "turn.cancel", machineId: machine, generation, ...ended }));
    input.requestId = randomUUID();
    expect((await start()).state).toBe("completed");
    expect(turns.reconcile(generation, [ended])).toEqual([{ ...ended, state: "completed" }]);
    expect(frames.filter(type => type === "turn.end")).toHaveLength(2);
  });

  it("keeps a previous generation's unknown receipt silent during reconnect sync", async () => {
    ready();
    const lost = await turns.start(1, input, async () => { throw Error("stop-unconfirmed"); });
    expect(lost.state).toBe("unknown");
    turns.disconnect(1);
    const { send, frames, waitReady } = await workerLink(2);
    send("turn.sync", { pending: [turnId()] });
    await waitReady();
    expect(frames).toEqual(["hello", "inventory", "turn.ready"]);
    expect(turns.reconcile(2, [turnId()])).toEqual([lost]);
  });

  it("does not end a still-running receipt during sync", async () => {
    const { send, frames, waitReady } = await workerLink();
    turns.reconcile(1, []);
    let finish!: () => void;
    const run = turns.start(1, input, () => new Promise(resolve => { finish = () => resolve("completed"); }));
    try {
      send("turn.sync", { pending: [turnId()] });
      await waitReady();
      expect(frames).toEqual(["hello", "inventory", "turn.ready"]);
      expect(turns.reconcile(1, [turnId()])[0].state).toBe("running");
    } finally { finish(); await run; }
  });

  it.each([32, 33])("limits pending sync and starts with %i unresolved requests", async count => {
    const { send, socket, waitReady, frames } = await workerLink();
    const closed = once(socket, "close");
    const pending = Array.from({ length: count }, () => ({ agentId: randomUUID(), requestId: randomUUID() }));
    send("turn.sync", { pending });
    if (count === 32) {
      await waitReady();
      send("turn.start", { input });
    }
    await closed;
    expect(frames.includes("turn.ready")).toBe(count === 32);
    turns.connect(policy.machineId, 2);
    expect(turns.reconcile(2, [turnId()])).toEqual([]);
  });

  it("accepts another start after reporting 32 completed receipts", async () => {
    ready();
    const pending = Array.from({ length: 32 }, () => ({ agentId: randomUUID(), requestId: randomUUID() }));
    for (const id of pending) await turns.start(1, id, async () => "completed" as const);
    const { send, frames, waitReady } = await workerLink(2);
    send("turn.sync", { pending });
    await waitReady();
    expect(frames.filter(type => type === "turn.end")).toHaveLength(32);
    send("turn.start", { input });
    await vi.waitFor(() => expect(frames.filter(type => type === "turn.end")).toHaveLength(33), { timeout: 3000 });
    expect(turns.reconcile(2, [turnId()])[0].state).toBe("completed");
  });

  it("replays only the durable outcome when the first terminal frame is lost", async () => {
    const { attach, dispatch, machine } = await paired();
    const first = await attach();
    const send = first.socket.send.bind(first.socket);
    const intercept = vi.spyOn(first.socket, "send").mockImplementation(data => {
      if (JSON.parse(String(data)).type === "turn.end") first.stop();
      else send(data);
    });
    try {
      expect((await first.start()).state).toBe("unknown");
      expect(dispatch.busy(input.agentId)).toBe(true);
    } finally { intercept.mockRestore(); }
    const second = await attach();
    expect(second.frames).toEqual(["hello", "turn.end", "inventory", "turn.ready"]);
    expect(dispatch.receipt(machine, input)?.state).toBe("completed");
    expect(output.map(c => c.text)).toEqual(["OK"]);
    expect(readFileSync(file("launches"), "utf8")).toBe("1");
  });

  it("keeps an unresolved ID reserved when no target receipt exists", async () => {
    const { attach, dispatch, machine } = await paired();
    const first = await attach();
    const send = first.peer.send.bind(first.peer);
    const intercept = vi.spyOn(first.peer, "send").mockImplementation(data => {
      if (JSON.parse(String(data)).type === "turn.start") first.stop();
      else send(data);
    });
    try { expect((await first.start()).state).toBe("unknown"); }
    finally { intercept.mockRestore(); }
    const second = await attach();
    expect(second.frames).toEqual(["hello", "inventory", "turn.ready"]);
    expect(dispatch.receipt(machine, input)?.state).toBe("unknown");
    expect(second.start).toThrow();
    expect(existsSync(file("launches"))).toBe(false);
  });

  it("cancels a running fixture and reports only its confirmed stop", async () => {
    input.prompt = "wait";
    const { attach, dispatch, machine } = await paired();
    const { start } = await attach();
    const result = start();
    await vi.waitFor(() => expect(output).toHaveLength(1), { timeout: 3000 });
    dispatch.cancel(machine, input);
    expect(dispatch.busy(input.agentId)).toBe(true);
    expect((await result).state).toBe("cancelled");
    expect(dispatch.busy(input.agentId)).toBe(false);
  });

  it("reconciles the aborted generation on reconnect without a second launch", async () => {
    input.prompt = "wait";
    const { attach, dispatch, machine } = await paired();
    const first = await attach();
    const result = first.start();
    await vi.waitFor(() => expect(output).toHaveLength(1), { timeout: 3000 });
    first.stop();
    expect((await result).state).toBe("unknown");
    const next = await attach();
    first.stop(); // stale cleanup must not drop the replacement
    await vi.waitFor(() => expect(dispatch.receipt(machine, input)?.state).toBe("cancelled"));
    expect(next.frames).not.toContain("turn.accepted");
    expect(next.start).toThrow();
    expect(readFileSync(file("launches"), "utf8")).toBe("1");
    input.requestId = randomUUID();
    input.prompt = "next";
    expect((await next.start()).state).toBe("completed");
  });

  it("chunks a long reply on Unicode boundaries within the wire budget", async () => {
    const text = "x".repeat(1023) + "🍵" + "".repeat(3000);
    const path = file("codex.jsonl");
    writeFileSync(path, readFileSync(path, "utf8").replace('"OK"', JSON.stringify(text)));
    const { attach } = await paired();
    expect((await (await attach()).start()).state).toBe("completed");
    expect(output.map(chunk => chunk.sequence)).toEqual([1, 2, 3, 4]);
    expect(output[0].text.endsWith("🍵")).toBe(true);
    expect(output.map(chunk => chunk.text).join("")).toBe(text);
  });

  it.each(["early", "stale", "wrong-machine", "unknown-field", "path", "wrong-agent", "binary"])(
    "refuses %s input before any turn launch", async kind => {
      const connect = await loopback(), { socket, peer } = await connect();
      const worker = new LinuxTurnWorker(turns, policy);
      const closed = once(socket, "close");
      worker.attach(socket, "native");
      const header = { v: 1, machineId: policy.machineId, generation: 1 };
      const send = (type: string, body: object = {}) => peer.send(JSON.stringify({ ...header, type, ...body }));
      send("welcome");
      if (kind !== "early") {
        const frames: string[] = [];
        peer.on("message", data => frames.push(JSON.parse(data.toString()).type));
        send("turn.sync", { pending: [] });
        await vi.waitFor(() => expect(frames).toContain("turn.ready"), { timeout: 3000 });
      }
      input.selection.permission = "read-only";
      if (kind === "unknown-field") Object.assign(input.selection, { executable: "/fixture" });
      if (kind === "wrong-agent") input.selection.agentId = randomUUID();
      if (kind === "path") input.selection.workspace = { kind: "project", root: "work", relative: "../other" };
      const patch = kind === "stale" ? { generation: 2 } : kind === "wrong-machine" ? { machineId: randomUUID() } : {};
      if (kind === "binary") peer.send(Buffer.from(JSON.stringify({ ...header, type: "turn.start", input })));
      else send("turn.start", { input, ...patch });
      await closed;
      expect(existsSync(file("launches"))).toBe(false);
      turns.connect(policy.machineId, 2);
      expect(turns.reconcile(2, [input])).toEqual([]);
    });
});
