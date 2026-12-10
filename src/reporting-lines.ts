import { isDeepStrictEqual } from "node:util";
import type { InstanceConfig, RawFleetConfig } from "./types.js";

/** A reload whose only change is display metadata has no reason to recover stopped agents. */
export function onlyReportingLinesChanged(before: RawFleetConfig, after: RawFleetConfig): boolean {
  const { instances: oldInstances, ...oldFleet } = before;
  const { instances: newInstances, ...newFleet } = after;
  if (!oldInstances || !newInstances || !isDeepStrictEqual(oldFleet, newFleet)) return false;
  const names = Object.keys(oldInstances);
  if (names.length !== Object.keys(newInstances).length) return false;
  let changed = false;
  for (const name of names) {
    if (!Object.hasOwn(newInstances, name)) return false;
    if (!oldInstances[name] || !newInstances[name]) return false;
    const { reports_to: oldParent, ...oldInstance } = oldInstances[name];
    const { reports_to: newParent, ...newInstance } = newInstances[name];
    if (!isDeepStrictEqual(oldInstance, newInstance)) return false;
    changed ||= oldParent !== newParent;
  }
  return changed;
}

/** Remove inbound display references within the same configuration mutation as deleting a parent. */
export function clearReportingParent<T extends Pick<InstanceConfig, "reports_to">>(instances: Record<string, T>, parent: string): T[] {
  const children = Object.values(instances).filter(instance => instance.reports_to === parent);
  for (const child of children) delete child.reports_to;
  return children;
}

/**
 * M-4350 (#5082 review F1): the agents a removed instance created (or deployed) lose that record in the same save, so a
 * later agent given the freed name never inherits authority over them (delete_instance, teardown_deployment). Returns
 * the undo for a save that fails.
 */
export function clearCreator<T extends Pick<InstanceConfig, "created_by" | "deployed_by">>(instances: Record<string, T>, creator: string): () => void {
  const undo: Array<() => void> = [];
  for (const instance of Object.values(instances)) {
    if (instance.created_by === creator) { delete instance.created_by; undo.push(() => { instance.created_by = creator; }); }
    if (instance.deployed_by === creator) { delete instance.deployed_by; undo.push(() => { instance.deployed_by = creator; }); }
  }
  return () => { for (const u of undo) u(); };
}

/** Fleet-only display metadata. Invalid edges are omitted even when a hand-edited config reaches a reader. */
export function reportingLines(
  instances: Readonly<Record<string, unknown>> | undefined,
  isGeneral: (name: string) => boolean,
  problem: (path: string, message: string) => void = () => {},
): Map<string, string> {
  const entries = new Map<string, object>();
  for (const [name, entry] of Object.entries(instances ?? {})) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) entries.set(name, entry);
  }

  const parents = new Map<string, string>();
  const field = (name: string) => `instances.${name}.reports_to`;
  for (const [name, entry] of entries) {
    if (!Object.hasOwn(entry, "reports_to")) continue;
    const parent = (entry as { reports_to?: unknown }).reports_to;
    if (parent === undefined) continue;
    if (typeof parent !== "string" || !parent.trim()) problem(field(name), "must be a non-empty instance name");
    else if (parent === name) problem(field(name), "cannot report to itself");
    else if (!entries.has(parent)) problem(field(name), `references unknown instance "${parent}"`);
    else if (isGeneral(name)) problem(field(name), "General must be a root");
    else parents.set(name, parent);
  }

  // Each child has one parent. Visit every path once and drop all edges in each cycle.
  const done = new Set<string>();
  for (const name of parents.keys()) {
    const path = new Map<string, number>();
    let next: string | undefined = name;
    while (next !== undefined && !done.has(next) && !path.has(next)) {
      path.set(next, path.size);
      next = parents.get(next);
    }
    if (next !== undefined && path.has(next)) {
      const cycle = [...path.keys()].slice(path.get(next)!);
      const message = `cycle: ${[...cycle, next].join(" → ")}`;
      for (const member of cycle) {
        problem(field(member), message);
        parents.delete(member);
      }
    }
    for (const member of path.keys()) done.add(member);
  }
  return parents;
}
