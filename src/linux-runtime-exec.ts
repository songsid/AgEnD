/** Dormant target adapter. The target supplies the policy, not the request.
 * One fresh provider turn, without remote command lines, resume IDs or tools. */
import { spawn } from "./child-process.js";
import { linuxReadiness, type LinuxPolicy, type LinuxSelection } from "./linux-runtime-readiness.js";
import type { LinuxTurns, LinuxTurnId, LinuxRunner } from "./linux-runtime-turns.js";
import { buildNativeInvocation, parseNativeProviderEvent, type NativeInvocation } from "./windows-cli-providers.js";

export interface LinuxExecInput extends LinuxTurnId {
  selection: LinuxSelection;
  prompt: string;
  model?: string;
}

export interface LinuxText extends LinuxTurnId {
  generation: number;
  sequence: number;
  text: string;
}

type Location = Awaited<ReturnType<typeof linuxReadiness>>;
const lineLimit = 512 * 1024;
const outputLimit = 8 * 1024 * 1024;

export function startLinuxExec(
  turns: LinuxTurns, generation: number, local: LinuxPolicy, input: LinuxExecInput,
  emit: (chunk: LinuxText) => void,
) {
  const policy = structuredClone(local);
  const { requestId, agentId, selection, prompt, model } = structuredClone(input);
  const connected = () => turns.connected(policy.machineId, generation);
  if (!connected() || selection.agentId !== agentId ||
      typeof prompt !== "string" || !prompt.trim() || prompt.length > 24_576 || prompt.includes("\0") ||
      Object.keys(input).some(key => !["requestId", "agentId", "selection", "prompt", "model"].includes(key)))
    throw Error("invalid-turn");
  return turns.start(generation, { requestId, agentId }, async signal => {
    let location: Location, plan: NativeInvocation;
    try {
      location = await linuxReadiness(policy, selection);
      plan = buildNativeInvocation({
        cli: selection.backend, cwd: location.cwd, sandbox: location.permission, prompt, model,
      });
      // No ambient project or account MCP servers on the Claude edit path either.
      if (selection.backend === "claude-code" && location.permission === "workspace-write")
        plan.args.push("--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}');
    } catch { return signal.aborted ? "cancelled" : "failed"; }
    if (signal.aborted || !connected()) return "cancelled";
    let sequence = 0;
    return execute(location, plan, selection.backend, signal, connected, text =>
      emit({ requestId, agentId, generation, sequence: ++sequence, text }));
  });
}

function execute(location: Location, plan: NativeInvocation, backend: LinuxSelection["backend"],
  signal: AbortSignal, connected: () => boolean, emit: (text: string) => void): ReturnType<LinuxRunner> {
  return new Promise((resolve, reject) => {
    const child = spawn(location.binary, plan.args, {
      cwd: location.cwd, shell: false, detached: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...location.env, PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8",
        DISABLE_AUTOUPDATER: "1", NO_UPDATE_NOTIFIER: "1" },
    });
    let stopped = false, failed = false, complete = false, settled = false, exited = false;
    let bytes = 0, buffer = "";
    let recheck: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    const deadline = setTimeout(() => fail(), 30 * 60_000);
    const lease = setInterval(() => { if (!connected()) stop(); }, 1000);
    function clean() {
      settled = true;
      clearTimeout(deadline);
      clearTimeout(grace);
      clearTimeout(recheck);
      clearInterval(lease);
      signal.removeEventListener("abort", stop);
    }
    function unknown() {
      if (settled) return;
      clean();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      reject(Error("stop-unconfirmed"));
    }
    function stop() {
      if (settled || stopped) return;
      stopped = true;
      if (child.pid && !exited) {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch { /* Only close and a gone process group confirm termination. */ }
      }
      grace ??= setTimeout(unknown, 3000);
    }
    function fail() {
      failed = true;
      stop();
    }
    function line(raw: string) {
      if (stopped || !raw.trim()) return;
      if (raw.length > lineLimit) return fail();
      try {
        const value = JSON.parse(raw);
        if (!value || typeof value.type !== "string") return fail();
        const event = parseNativeProviderEvent(backend, raw);
        if (event?.failed) return fail();
        if (event?.completed) { complete = true; return; }
        // The shared Codex parser also renders command transcripts. Only
        // assistant messages belong on this channel.
        if (event?.text && (backend === "codex" ? value.item?.type === "agent_message" : value.type === "assistant")) {
          if (complete) return fail();
          if (!connected()) return stop();
          emit(event.text);
        }
      } catch { fail(); }
    }

    child.on("error", fail);
    child.stdout.setEncoding("utf8");
    child.stderr.resume();
    child.stdout.on("data", (chunk: string) => {
      if (settled || stopped) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > outputLimit) return fail();
      buffer += chunk;
      let index: number;
      while (!stopped && (index = buffer.indexOf("\n")) !== -1) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        line(raw);
      }
      if (buffer.length > lineLimit) fail();
    });
    // A descendant retaining a pipe must not hold the receipt open indefinitely.
    child.once("exit", () => {
      exited = true;
      if (!settled) grace ??= setTimeout(unknown, 3000);
    });
    child.once("close", function confirmClose(code) {
      if (settled) return;
      if (child.pid) {
        try {
          process.kill(-child.pid, 0);
          // SIGKILL can close the pipes before the orphan is reaped. Only
          // probe again, within the original stop grace. Never re-signal.
          if (!stopped) return unknown();
          recheck = setTimeout(() => confirmClose(code), 25);
          return;
        }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") return unknown(); }
      }
      line(buffer);
      clean();
      if (failed) resolve("failed");
      else if (stopped || signal.aborted) resolve("cancelled");
      else resolve(code === 0 && complete ? "completed" : "failed");
    });
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.end(plan.stdin, "utf8");
  });
}
