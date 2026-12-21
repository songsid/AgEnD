/** Dormant target adapter. Only the paired host can supply a supervisor and
 * authenticated grants. No PTY, transport or production binding on import. */
import { LinuxTerminalTail } from "./linux-runtime-transcript.js";
import { linuxAdapters, linuxMachineId } from "./linux-runtime-identity.js";
import { linuxReadiness, type LinuxPolicy, type LinuxSelection } from "./linux-runtime-readiness.js";
import type { LinuxTurns } from "./linux-runtime-turns.js";

export interface TerminalGrant {
  machineId: string;
  agentId: string;
  sessionId: string;
  generation: number;
  capabilities: readonly string[];
  /** Host checks pairing, ordinary agent, selection revision and writer authority. */
  current(): boolean;
}

export interface LinuxPty {
  /** Synchronous acceptance only. Throw if the outcome is uncertain. */
  write(bytes: string): "written" | "unknown";
  stop(): void;
  /** Resolve only after confirmed process group exit. Reject if uncertain. */
  exited: Promise<void>;
}

export interface TerminalHost {
  /** Injected target only. Enforce the requested permission or refuse launch.
   * Never inherit credentials, substitute a shell or choose a fallback CLI. */
  spawn(location: Awaited<ReturnType<typeof linuxReadiness>>, backend: LinuxSelection["backend"],
    output: (text: string) => void): LinuxPty;
  /** Surface ambiguity to the person even if the original connection is gone.
   * Only opaque IDs cross this boundary. */
  uncertain(sessionId: string, inputId: string): void;
}

const blocked = () => Error("terminal-unavailable");

export function startLinuxTerminal(turns: LinuxTurns, host: TerminalHost, policy: LinuxPolicy,
  selection: LinuxSelection, sessionId: string, grant: TerminalGrant) {
  const target = structuredClone(selection);
  const machine = policy.machineId;
  const id = { agentId: target.agentId, requestId: sessionId };
  const generation = grant.generation;
  function allowed(g: TerminalGrant, epoch: number) {
    return g.machineId === machine && g.generation === epoch &&
      g.sessionId === sessionId && g.agentId === id.agentId && Array.isArray(g.capabilities) &&
      ["linux", "exec", "linux-turns", "linux-terminal"].every(cap => g.capabilities.includes(cap)) &&
      turns.connected(machine, epoch) && g.current() === true;
  }
  if (!host || !linuxAdapters.includes(target.backend) || !linuxMachineId(sessionId) ||
      !allowed(grant, generation)) throw blocked();

  let notify!: (available: boolean) => void;
  const ready = new Promise<boolean>(resolve => { notify = resolve; });
  const tail = new LinuxTerminalTail();
  let outcome: "ended" | "unknown" | undefined;
  let accepting = false;
  let child: LinuxPty | undefined;
  let writerEpoch = 0;
  let stopping = false;
  const finished = turns.startTerminal(generation, id, async signal => {
    let location;
    try { location = await linuxReadiness(policy, target); }
    catch { return "failed"; }
    if (signal.aborted || !allowed(grant, generation)) return "cancelled";
    accepting = true;
    const pty = host.spawn(location, target.backend, text => {
      if (accepting) tail.push(text);
    });
    child = pty;
    notify(true);
    const stop = () => {
      stopping = true;
      try { pty.stop(); } catch { /* retain ownership until confirmed exit */ }
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      await pty.exited;
      return stopping ? "cancelled" : "completed";
    } finally {
      accepting = false;
      child = undefined;
      signal.removeEventListener("abort", stop);
    }
  });

  void finished.then(receipt => {
    accepting = false;
    outcome = receipt.state === "unknown" ? "unknown" : "ended";
    notify(false);
  });
  return {
    ready, finished,
    read(g: TerminalGrant, after: number) {
      if (!allowed(g, g.generation)) throw blocked();
      return tail.read(after, outcome ?? (stopping ? "stopping" : child ? "live" : "starting"));
    },
    claim(g: TerminalGrant) {
      const epoch = g.generation;
      if (!child || stopping || epoch <= writerEpoch || !allowed(g, epoch)) throw blocked();
      const unknown = turns.terminalUnknown(epoch, id);
      writerEpoch = epoch;
      function check() {
        if (!child || stopping || writerEpoch !== epoch || !allowed(g, epoch)) throw blocked();
        return child;
      }
      return {
        unknown,
        write(inputId: string, bytes: string) {
          check();
          if (typeof bytes !== "string" || !bytes || Buffer.byteLength(bytes) > 64 * 1024) throw blocked();
          const result = turns.terminalWrite(epoch, id, inputId, () => {
            if (check().write(bytes) !== "written") throw blocked();
          });
          if (result === "unknown") {
            // The durable record and direct result survive a failed notification.
            try { host.uncertain(sessionId, inputId); } catch { /* surfaced again on claim */ }
          }
          return result;
        },
        stop() {
          check();
          turns.cancel(epoch, id);
        },
      };
    },
  };
}
