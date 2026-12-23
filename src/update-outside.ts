/**
 * M-5321: before an update stops a fleet systemd runs, is a program outside its service using this home?
 *
 * systemd ends every process in the service's cgroup with the service. A program outside it, such as a terminal open in
 * the home or a job started with `systemd-run`, stays: the writers' proof (update-writers.ts) then fails after the stop,
 * and every agent was interrupted for nothing. So the proof's own scan is asked first, and what it finds outside the
 * cgroup is named. Nothing is stopped and no process is ended here.
 *
 * It refuses only what is proven to be in the way. Where the cgroup or a process can't be read, the update goes on and the
 * proof after the stop decides, as before.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { proveWritersGone, type Exempt, type Writer, type WritersDeps } from "./update-writers.js";

export interface OutsideDeps {
  writers: WritersDeps;
  /** `/proc/<pid>/cgroup`; null when it can't be read. */
  cgroupOf(pid: number): string | null;
  sleep(ms: number): void;
  now(): number;
}

/** A program that ends by itself within this time isn't in the way. */
export const OUTSIDE_GRACE_MS = 5_000;
const POLL_MS = 500, NAMED = 5;
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh"]);

/** The systemd path in a `/proc/<pid>/cgroup` text: cgroup v2's one line, or v1's `name=systemd` hierarchy. */
function systemdPath(text: string | null): string | null {
  const paths = new Map((text ?? "").split("\n").map(l => /^\d+:([^:]*):(\/.*)$/.exec(l)).filter(m => m !== null).map(m => [m[1], m[2]]));
  return paths.get("name=systemd") ?? paths.get("") ?? null;
}

const short = (path: string) => { const h = homedir(); return path === h || path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path; };

function describe(w: Writer, home: string, name: string | null): string {
  const shell = name !== null && SHELLS.has(name), who = shell ? "a terminal" : name ?? "a program";
  const how = w.how === "cwd" ? `${shell ? "open" : "running"} in ${short(w.path ?? home)}`
    : w.how === "env" ? `started with AGEND_HOME=${short(home)}` : `with ${short(w.path ?? home)} open`;
  // A name or path is another program's to choose: no control character of it reaches the terminal.
  return `${who} ${how} (${shell ? `${name}, ` : ""}process ${w.pid})`.replace(/\p{Cc}/gu, "?");
}

/** Why the update can't start, naming the programs in the way; null when nothing is proven to be. */
export function outsidePrograms(home: string, unit: string, fleetPid: number, exempt: Exempt, d: OutsideDeps): string | null {
  const service = systemdPath(d.cgroupOf(fleetPid));
  if (!service || !service.endsWith(`/${unit}`)) return null;
  const outside = (pid: number) => { const path = systemdPath(d.cgroupOf(pid)); return path !== null && path !== service && !path.startsWith(`${service}/`); };
  const until = d.now() + OUTSIDE_GRACE_MS;
  for (;;) {
    const proof = proveWritersGone(home, exempt, d.writers);
    const left = proof.ok || proof.incomplete ? [] : proof.writers.filter(w => outside(w.pid));
    if (!left.length) return null;
    if (d.now() >= until) {
      const named = left.slice(0, NAMED).map(w => describe(w, home, d.writers.nameOf?.(w.pid) ?? null)).join("; ") + (left.length > NAMED ? `; and ${left.length - NAMED} more` : "");
      return left.length === 1
        ? `AgEnD's folder is in use by ${named}. Close it, then try again`
        : `AgEnD's folder is in use by ${left.length} programs: ${named}. Close them, then try again`;
    }
    d.sleep(POLL_MS);
  }
}

export function readCgroup(pid: number): string | null {
  try { return readFileSync(`/proc/${pid}/cgroup`, "utf8"); } catch { return null; }
}
