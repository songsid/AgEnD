import { accessSync, readFileSync, realpathSync, statSync } from "node:fs";
import { access, constants, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { type BinaryProbe, binaryProbe } from "../binary-probe.js";

// Both npm packages publish "opencode". Only @opencode/cli also publishes
// "opencode2". Never accept a path alone as evidence of the major version.
async function probeVersion(path: string) {
  // Availability imports the backend registry. Keep it off the module initialization path.
  const { probeOpenCode2Version } = await import("../backend-availability.js");
  return probeOpenCode2Version(path);
}

export function managedOpenCode2Path(home = homedir()): string {
  return join(home, ".opencode", "agend-v2", "node_modules", ".bin", "opencode2");
}

// npm ships a short error script until postinstall copies the platform binary.
// A package.json alone cannot prove that the installer finished.
async function managedBinary(home: string): Promise<string | null> {
  const path = managedOpenCode2Path(home);
  try {
    await access(path, constants.X_OK);
    const file = await stat(path);
    return file.isFile() && file.size > 4096 ? path : null;
  } catch { return null; }
}

// Synchronous compatibility check for callers without an availability refresh.
// Never run a version command or infer the major from an alias alone.
export function managedOpenCode2Installed(home = homedir()): boolean {
  const path = managedOpenCode2Path(home);
  try {
    accessSync(path, constants.X_OK);
    const file = statSync(path);
    const pkg = join(home, ".opencode", "agend-v2", "node_modules", "@opencode", "cli");
    if (!file.isFile() || file.size <= 4096 || !realpathSync(path).startsWith(realpathSync(pkg) + "/")) return false;
    const meta = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
    return meta.name === "@opencode/cli" && /^2\.\d+\.\d+$/.test(meta.version);
  } catch { return false; }
}

export type OpenCode2Cache = Map<string, { signature: string; version: string | null }>;

async function signature(path: string) {
  try {
    const s = await stat(path, { bigint: true });
    return [s.dev, s.ino, s.size, s.ctimeNs].join(":");
  } catch { return null; }
}

// Only scheduled availability checks share this cache. Launch, update and
// explicit refresh always verify the candidate again. A timeout is never cached.
export async function discoverOpenCode2(
  options: { home?: string; fresh?: boolean; paths?: Pick<BinaryProbe, "probe">; version?: typeof probeVersion; cache?: OpenCode2Cache } = {},
): Promise<{ path: string; version: string } | null | undefined> {
  const { home = homedir(), fresh = false, paths = binaryProbe, version = probeVersion, cache } = options;
  const native = join(home, ".opencode", "bin", "opencode");
  const [managed, aliases, executable] = await Promise.all([
    managedBinary(home),
    Promise.all(["opencode2", "opencode"].map(name => paths.probe(name, { fresh }))),
    access(native, constants.X_OK).then(() => true, () => false),
  ]);
  const [npm, shared] = aliases.map(result => result.known ? result.path : null);
  const candidates = new Set([managed, npm, executable ? native : null, shared]);
  let uncertain = aliases.some(result => !result.known);
  if (cache) for (const key of cache.keys()) if (!candidates.has(key)) cache.delete(key);
  for (const path of candidates) {
    if (!path || !isAbsolute(path)) continue;
    const key = cache ? await signature(path) : null;
    const saved = cache?.get(path);
    let detected: string | null | undefined;
    if (!fresh && key && saved?.signature === key) detected = saved.version;
    else {
      cache?.delete(path);
      detected = await version(path);
      if (cache && key && detected !== undefined && key === await signature(path)) {
        cache.set(path, { signature: key, version: detected });
      }
    }
    if (detected === undefined) uncertain = true;
    if (detected && /^2\.\d+\.\d+$/.test(detected)) return { path, version: detected };
  }
  return uncertain ? undefined : null;
}

export async function diagnoseOpenCode2() {
  const found = await discoverOpenCode2({ fresh: true });
  if (found) return { status: "ok" as const, detail: `${found.path} (${found.version})` };
  if (found === undefined) return { status: "warn" as const, detail: "Could not verify OpenCode 2. Try again." };
  return { status: "error" as const, detail: "OpenCode 2 not found. Install it in AI accounts & keys." };
}

// 2.5.1 keeps the command shortcut visible throughout generation. Some
// callers only use ready, so exclude the interrupt hint there as well.
// Match the last nonblank footer to ignore earlier turns and quoted output.
export const openCode2Busy = /\besc (?:again to )?interrupt[^\n]*ctrl\+p commands\s*$/;
// Once the session reports usage, the prompt replaces "shift+tab agents"
// with a token count and percentage, optionally followed by the USD cost.
// Keep the shortcut and interrupt checks on that same final line.
export const openCode2Ready = /^(?![^\n]*\besc (?:again to )?interrupt)[^\n]*(?:shift\+tab agents|\b\d{1,3}(?:\.\d[KM])? \(\d+%\)(?: · \$[\d,]+\.\d{2})?) +ctrl\+p commands\s*(?:2\.\d+\.\d+\s*)?(?![\s\S])/m;
