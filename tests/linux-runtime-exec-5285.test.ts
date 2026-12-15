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
  afterEach(() => {
    turns.close();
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
});
