/**
 * M-5321: before an update stops a fleet systemd runs, is a program outside its service using this home?
 *
 * systemd ends every process in the service's cgroup with the service. A program outside it, such as a terminal open in
 * the home or a job started with `systemd-run`, stays: the writers' proof (update-writers.ts) then fails after the stop,
 * and every agent was interrupted for nothing. So the proof's own scan is asked first, and what it finds outside the
 * cgroup is named. Nothing is stopped and no process is ended here.
 *
 * AgEnD's own agents are never named, whatever cgroup they are in: the fleet ends them itself. A service whose fleet uses a
 * tmux server a hand-started fleet left behind (tmux-server.ts keeps it) has that server, and every agent, outside its cgroup.
 * A record of that server from before a reboot is no evidence: its number may be any program's by now (M-5365).
 *
 * A program an agent left running outside the service isn't the person's to know: where its environment proves it came from
 * an agent's session of this home, that agent is named (M-5365).
 *
 * It refuses only what is proven to be in the way. Where the cgroup or a process can't be read, the update goes on and the
 * proof after the stop decides, as before.
 */
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { t, tForLocale } from "./locale.js";
import { fromAnotherBoot, readServerRecord } from "./tmux-server.js";
import { proveWritersGone, type Exempt, type Writer, type WritersDeps } from "./update-writers.js";

/** What an agent's session hands to everything it starts: the home (AGEND_HOME) and the agent's name (AGEND_INSTANCE_NAME). */
export interface AgentSession { home: string; agent: string }

export interface OutsideDeps {
  writers: WritersDeps;
  /** `/proc/<pid>/cgroup`; null when it can't be read. */
  cgroupOf(pid: number): string | null;
  /** The agent session `pid`'s environment names; null when it names none or can't be read. */
  sessionOf(pid: number): AgentSession | null;
  /** This boot's id; null when it can't be read. */
  bootId(): string | null;
  sleep(ms: number): void;
  now(): number;
}

/** A program is in the way when it is there for all of this time; one that comes or goes meanwhile isn't. */
export const OUTSIDE_GRACE_MS = 5_000;
const POLL_MS = 500, NAMED = 5;
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh"]);

/** The systemd path in a `/proc/<pid>/cgroup` text: cgroup v2's one line, or v1's `name=systemd` hierarchy. */
function systemdPath(text: string | null): string | null {
  const paths = new Map((text ?? "").split("\n").map(l => /^\d+:([^:]*):(\/.*)$/.exec(l)).filter(m => m !== null).map(m => [m[1], m[2]]));
  return paths.get("name=systemd") ?? paths.get("") ?? null;
}

const short = (path: string) => { const h = homedir(); return path === h || path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path; };

/** The reason an update can't start: in English for its record, and as the person reads it. */
export interface InUse { reason: string; said: string }
type Say = (key: string, ...args: (string | number)[]) => string;
const english: Say = (key, ...args) => tForLocale("en", key, ...args);

/** The agent of this home whose session started `pid`, when its environment proves it. Another home's agent isn't one. */
function startedBy(pid: number, home: string, d: OutsideDeps): string | null {
  const s = d.sessionOf(pid), real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
  return s && s.agent.trim() && real(s.home) === real(home) ? s.agent.trim() : null;
}

function describe(w: Writer, home: string, name: string | null, agent: string | null, say: Say): string {
  const shell = name !== null && SHELLS.has(name);
  const who = shell ? say("update.terminal.inUse.terminal") : name === null ? say("update.terminal.inUse.unnamed") : say("update.terminal.inUse.named", name);
  const how = w.how === "cwd" ? (shell ? "terminalIn" : "in") : w.how === "env" ? "env" : "open";
  const pid = shell ? say("update.terminal.inUse.shellPid", name, w.pid) : say("update.terminal.inUse.pid", w.pid);
  // A name or path is another program's to choose: no control character of it reaches the terminal.
  return say(`update.terminal.inUse.${how}${agent === null ? "" : "Agent"}`, who, short(w.how === "env" ? home : w.path ?? home), pid, agent ?? "").replace(/\p{Cc}/gu, "?");
}

/** Is `pid` this home's recorded tmux server or under it? A wrong yes only leaves the matter to the proof after the stop. */
function underOwnServer(pid: number, server: number | null, d: WritersDeps): boolean {
  let cur: number | "gone" | null = server === null ? null : pid;
  for (let hops = 0; hops < 64 && typeof cur === "number" && cur > 1; hops++) {
    if (cur === server) return true;
    cur = d.ppidOf(cur);
  }
  return false;
}

/** Why the update can't start, naming the programs in the way; null when nothing is proven to be. */
export function outsidePrograms(home: string, unit: string, fleetPid: number, exempt: Exempt, d: OutsideDeps): InUse | null {
  const service = systemdPath(d.cgroupOf(fleetPid));
  if (!service || !service.endsWith(`/${unit}`)) return null;
  const outside = (pid: number) => { const path = systemdPath(d.cgroupOf(pid)); return path !== null && path !== service && !path.startsWith(`${service}/`); };
  const record = readServerRecord(home), server = record && !fromAnotherBoot(record, d.bootId()) ? record.serverPid : null;
  const until = d.now() + OUTSIDE_GRACE_MS;
  let there: Set<number> | null = null;                                // outside at every look so far
  for (;;) {
    const proof = proveWritersGone(home, exempt, d.writers);
    const left = proof.ok || proof.incomplete ? [] : proof.writers.filter(w => (there?.has(w.pid) ?? true) && outside(w.pid) && !underOwnServer(w.pid, server, d.writers));
    if (!left.length) return null;
    there = new Set(left.map(w => w.pid));
    if (d.now() >= until) {
      const seen = left.map(w => ({ w, name: d.writers.nameOf?.(w.pid) ?? null, agent: startedBy(w.pid, home, d) }));
      // Often the very terminal the update was typed in: going to another folder there is enough.
      // Not one an agent left running: nobody is typing there, so ending it is the way.
      const terminal = seen.some(p => p.w.how === "cwd" && !p.agent && SHELLS.has(p.name ?? "")) ? "Terminal" : "";
      const agent = seen.some(p => p.agent) ? "Agent" : "";
      const words = (say: Say) => {
        const named = seen.slice(0, NAMED).map(p => describe(p.w, home, p.name, p.agent, say)).join(say("update.terminal.inUse.and"))
          + (seen.length > NAMED ? say("update.terminal.inUse.more", seen.length - NAMED) : "");
        return seen.length === 1 ? say(`update.terminal.inUse.one${terminal}${agent}`, named) : say(`update.terminal.inUse.many${terminal}${agent}`, seen.length, named);
      };
      return { reason: words(english), said: words(t) };
    }
    d.sleep(POLL_MS);
  }
}

export function readSession(pid: number): AgentSession | null {
  try {
    const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    const value = (key: string) => env.find(e => e.startsWith(`${key}=`))?.slice(key.length + 1);
    const home = value("AGEND_HOME"), agent = value("AGEND_INSTANCE_NAME");
    return home && agent ? { home, agent } : null;
  } catch { return null; }
}

export function readCgroup(pid: number): string | null {
  try { return readFileSync(`/proc/${pid}/cgroup`, "utf8"); } catch { return null; }
}
