/** Read only fixed program assets; no CLI discovery, profile files, shell or network. */
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RUNTIME_PANE_MODULES } from "./runtime-pane-assets.js";
import { CLI_REGISTRY_MODULES, runtimeAccountsCapabilities, runtimeSignInCapabilities } from "./cli-registry.js";
import { RUNTIME_PROTOCOL_VERSION, validRuntimeVersion, type RuntimeInfo } from "./runtime-protocol.js";
import { RUNTIME_CREDENTIAL_CAPABILITY } from "./runtime-credential-profiles.js";
import { ACCOUNT_IDENTITY_CAPABILITY } from "./claude-auth-status.js";
import { CLI_INSTALL_CAPABILITY, CLI_UPDATE_CAPABILITY, MODEL_REFRESH_CAPABILITY, REMOTE_SIGNIN_CAPABILITY } from "./runtime-remote-setup.js";
import { nativeInstallSupported } from "./runtime-cli-install.js";

export const RUNTIME_BUNDLE_MODULES = Object.freeze([
  "sync-work-attribution.js", // atomic-write's bounded diagnostic dependency also ships in the portable runtime.
  "runtime-cli.js", "runtime-cli-background.js", "runtime-background.js", "runtime-autostart.js", "runtime-client.js", "runtime-client-store.js", "runtime-protocol.js", "runtime-build-info.js", "runtime-connection.js", "runtime-update-artifact.js", "runtime-update-activity.js", "runtime-update-protocol.js", "runtime-update-status.js", "runtime-update-lock.js", "runtime-update-install.js", "runtime-update-owners.js", "runtime-update-journal.js", "runtime-update-ipc.js", "runtime-update-controller.js", "windows-cli.js", "windows-cli-worker.js",
  "windows-cli-providers.js", "agent-browser-link.js", "wsl-host.js", "native-exec-input.js", "child-process.js", "windows-native-mcp.js", "composite-tools.js", "model-catalog-defaults.js", "atomic-write.js", "runtime-switches.js", "runtime-credential-profiles.js", "claude-auth-status.js", "login-url.js", "runtime-remote-setup.js", "runtime-profile-ownership.js", "runtime-signin.js", "runtime-remote-accounts.js", "runtime-cli-install.js", "antigravity-identity.js", "antigravity-store.js", "credential-store-proof.js", "cli-audited.js", ...CLI_REGISTRY_MODULES, ...RUNTIME_PANE_MODULES,
  "runtime-personal-answer-only.js", "runtime-personal-answer-only-probe.js", "runtime-personal-answer.js", "runtime-personal-profile.js", "runtime-personal-stage.js", "runtime-personal-preflight.js", "runtime-personal-protocol.js",
]);
function boundedFile(path: string, limit: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw Error("Runtime program asset is unavailable");
    const bytes = Buffer.alloc(stat.size + 1); let length = 0, count: number;
    while (length < bytes.length && (count = readSync(fd, bytes, length, bytes.length - length, null)) > 0) length += count;
    if (length > stat.size || length > limit) throw Error("Runtime program asset changed or is too large");
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}
export function runtimeCodeBuildId(version: string, modules: ReadonlyArray<readonly [string, Uint8Array]>): string {
  return createHash("sha256").update(JSON.stringify({ format: "agend-runtime-code-v1", version,
    modules: modules.map(([name, bytes]) => [name, createHash("sha256").update(bytes).digest("hex")]) })).digest("hex");
}
/** Missing package metadata stays unknown; the coordinator's version is never substituted. */
export function readRuntimeInfo(options: { moduleDirectory?: string; packagePath?: string; panes?: boolean; /** The Runtime has its own CLI installer (native Windows). */ install?: boolean } = {}): RuntimeInfo {
  const directory = options.moduleDirectory ?? dirname(fileURLToPath(import.meta.url));
  const result: RuntimeInfo = { protocolVersions: [RUNTIME_PROTOCOL_VERSION], capabilities: ["exec", "mcp", ...((options.panes ?? process.platform === "win32") ? ["panes"] : []), RUNTIME_CREDENTIAL_CAPABILITY, ACCOUNT_IDENTITY_CAPABILITY, REMOTE_SIGNIN_CAPABILITY, MODEL_REFRESH_CAPABILITY,
    // One `signin-<id>` for each CLI this build can sign in as the computer's OWN login (the registry's `runtime.signIn.profile === "none"`: Antigravity); AgEnD offers that sign-in only to a Runtime that says so.
    ...runtimeSignInCapabilities(),
    // One `accounts-<id>` for each CLI other than Claude Code whose named accounts this build manages (Antigravity, AGEND-124): the server shows its rows on this computer only to a Runtime that says so.
    ...runtimeAccountsCapabilities(),
    // Claimed only when this Runtime has an installer (native Windows x64): AgEnD must not offer an install to one that cannot do it.
    ...((options.install ?? nativeInstallSupported()) ? [CLI_INSTALL_CAPABILITY, CLI_UPDATE_CAPABILITY] : [])] };
  try {
    const pkg: unknown = JSON.parse(boundedFile(options.packagePath ?? join(directory, "..", "package.json"), 64 * 1024).toString("utf8"));
    if (!pkg || typeof pkg !== "object" || !("name" in pkg) || !["@songsid/agend", "@songsid/agend-runtime"].includes(String(pkg.name)) || !("version" in pkg) || !validRuntimeVersion(pkg.version)) return result;
    result.version = pkg.version;
    try {
      let total = 0;
      const modules = RUNTIME_BUNDLE_MODULES.map(name => {
        const bytes = boundedFile(join(directory, name), Math.min(1024 * 1024, 8 * 1024 * 1024 - total)); total += bytes.length;
        return [name, bytes] as const;
      });
      result.buildId = runtimeCodeBuildId(result.version, modules);
    } catch { /* The version is readable, but an incomplete build has no fingerprint. */ }
  } catch { /* Unreadable or invalid metadata must not prevent a legacy-compatible connection. */ }
  return result;
}
