import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { type BinaryProbe, binaryProbe } from "../binary-probe.js";

// Both npm packages publish "opencode". Only @opencode/cli also publishes
// "opencode2". Never accept a path alone as evidence of the major version.
async function probeVersion(path: string) {
  // Availability imports the backend registry. Keep it off the module initialization path.
  const { probeBackendVersion } = await import("../backend-availability.js");
  return probeBackendVersion("opencode2", path);
}

export async function discoverOpenCode2(
  options: { home?: string; fresh?: boolean; paths?: Pick<BinaryProbe, "probe">; version?: typeof probeVersion } = {},
): Promise<{ path: string; version: string } | null> {
  const { home = homedir(), fresh = false, paths = binaryProbe, version = probeVersion } = options;
  const aliases = await Promise.all(["opencode2", "opencode"].map(name => paths.probe(name, { fresh })));
  const [npm, shared] = aliases.map(result => result.known ? result.path : null);
  const candidates = new Set([npm, join(home, ".opencode", "bin", "opencode"), shared]);
  for (const path of candidates) {
    if (!path || !isAbsolute(path)) continue;
    const detected = await version(path);
    if (detected && /^2\.\d+\.\d+$/.test(detected)) return { path, version: detected };
  }
  return null;
}

// 2.5.1 keeps the command shortcut visible throughout generation. Some
// callers only use ready, so exclude the interrupt hint there as well.
// Match the last nonblank footer to ignore earlier turns and quoted output.
export const openCode2Busy = /\besc (?:again to )?interrupt[^\n]*ctrl\+p commands\s*$/;
export const openCode2Ready = /^(?![^\n]*\besc (?:again to )?interrupt)[^\n]*shift\+tab agents +ctrl\+p commands\s*(?:2\.\d+\.\d+\s*)?(?![\s\S])/m;
