/**
 * Paired Linux is a distinct execution location. The existing "wsl" value
 * always means this Fleet's host, even when another distro shares the PC.
 * No pairing route, worker or location picker is enabled by these contracts.
 */
import type { CliId } from "./cli-registry.js";
import { RUNTIME_PANE_PROTOCOL } from "./runtime-pane-protocol.js";
import { RUNTIME_PROTOCOL_VERSION, parseRuntimeInfo, runtimeInfoCompatible } from "./runtime-protocol.js";

export const LINUX_RUNTIME = "linux";
// #5285 limits both launch modes to the first two Linux adapters, independently
// of which providers can be installed or signed in on a Windows Runtime.
export const linuxAdapters = ["codex", "claude-code"] as const satisfies readonly CliId[];
export type LinuxRuntimeTarget = {
  runtime: typeof LINUX_RUNTIME;
  machine_id: string;
  native_agent_id: string;
  native_adapter?: "exec" | "pane";
  backend: typeof linuxAdapters[number];
};

/** Only durable identity metadata. Online state and capabilities belong to a live connection. */
export interface LinuxMachine {
  platform: typeof LINUX_RUNTIME;
  id: string;
  name: string;
  environment: "native" | "wsl2";
  generation: number;
  status: "pending" | "approved" | "revoked";
}

export const linuxMachineId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);

/**
 * Supply machineId and generation from the authenticated connection, never from hello.
 * This checks protocol compatibility only. Inventory, workspace and account checks
 * are separate launch prerequisites. There is no implicit legacy Linux mode.
 */
export function supportsLinuxTarget(
  machine: LinuxMachine,
  connection: { machineId: string; generation: number; hello: unknown },
  target: LinuxRuntimeTarget,
): boolean {
  if (machine.platform !== LINUX_RUNTIME || machine.status !== "approved" || !linuxMachineId(machine.id)
    || machine.id !== connection.machineId || machine.id !== target.machine_id
    || !Number.isSafeInteger(machine.generation) || machine.generation < 1 || machine.generation !== connection.generation
    || target.runtime !== LINUX_RUNTIME || !linuxMachineId(target.native_agent_id)
    || !linuxAdapters.includes(target.backend)) return false;
  return validLinuxHello(connection.hello, target.native_adapter);
}

export function validLinuxHello(hello: unknown, adapter?: LinuxRuntimeTarget["native_adapter"]): boolean {
  if (!hello || typeof hello !== "object" || Array.isArray(hello)) return false;
  const frame = hello as Record<string, unknown>;
  if (frame.v !== RUNTIME_PROTOCOL_VERSION || frame.type !== "hello" || frame.platform !== LINUX_RUNTIME
    || typeof frame.bootId !== "string" || !frame.bootId.trim() || frame.bootId.length > 128) return false;
  try {
    const info = parseRuntimeInfo(frame.runtimeInfo);
    if (!info || !runtimeInfoCompatible(info) || !info.capabilities.includes("linux")) return false;
    if (adapter === "pane") return frame.paneProtocol === RUNTIME_PANE_PROTOCOL && info.capabilities.includes("panes");
    return adapter === undefined || adapter === "exec";
  } catch { return false; }
}
