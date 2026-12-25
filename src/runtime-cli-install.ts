/**
 * #3190 Part 3b: a Windows Runtime installs a coding CLI when a fleet admin asks from the dashboard (and the computer's local administrator
 * turned the "install" switch on, see runtime-remote-setup.ts).
 *
 * The dashboard sends only a CLI id. Everything that runs is written here: the npm package and its EXACT version, the registry address, the argv,
 * and the registry's own sha512 of every package that may land. The version and its hashes are one entry of one table, so they can only change
 * together. AGEND-136: the pinned version is the newest AUDITED release of that CLI (cli-audited.ts; tests/cli-audited-136.test.ts pins it), so the dashboard's
 * Update on a computer is this same install over an older copy — never the vendor's own updater, never "latest". The pin exists for integrity; the audit decides which
 * release it is. Nothing from the server becomes a command, an address or a path.
 *
 * Why npm, and why this shape (measured on Windows 11, node 22.21):
 *   - per user, no administrator: it only writes under `<pairing folder>\cli\...`, which this Runtime owns (not %APPDATA%\npm, not PATH);
 *   - node.exe + npm-cli.js with shell:false (a `.cmd` cannot be spawned without a shell since Node's CVE-2024-27980 fix);
 *   - `--ignore-scripts`: no vendor script runs. Claude Code's package then holds the real binary in its platform package (nested), which is
 *     what we run (its `bin/claude.exe` stays a 500-byte placeholder until the postinstall links it, and hangs if run);
 *   - four checks, all required before anything is switched: npm's own integrity check, our pin of the registry sha512 of each package,
 *     `npm audit signatures`, then the Windows Authenticode signer of the native binary (its subject's CN and O, each compared whole, see signerMatches).
 * A second kind of entry has no npm package: a PINNED DOWNLOAD (Antigravity). Its exact version, the exact file address and the file's sha512 are in the same table. The Runtime
 * downloads that one address with its own fixed PowerShell command (the address travels in the environment, never in the command text; the vendor's `install.ps1` is NOT run),
 * checks the size and the sha512 of what landed against the pin, then runs the same Authenticode check, and only then switches it on. Any one of them failing refuses the install.
 * AGEND-153 (the maintainer's decision on #3539): Antigravity's Update on a computer is the ONE named exception to "the audited version, not latest": it goes to the newest release the vendor serves
 * (`LATEST_UNAUDITED`). The vendor's own updater is still never run: the Runtime reads the vendor's manifest at one fixed address, accepts only a file at the vendor's fixed address pattern, and
 * then makes the same checks as for the pinned download (the file's sha512 against that manifest, the Authenticode signer Google LLC) before it switches. The page says it is not audited.
 * Kiro (an MSI into Program Files), Grok (an unsigned binary) and Muse (a launcher that installs itself) are NOT in this table on purpose:
 * the dashboard shows their official command and why, and the computer's owner runs it. Why each one cannot be pinned the way these are: docs/dev/cli-registry.md.
 *
 * Built-ins and shared Runtime modules only: part of the Runtime bundle.
 */
import { spawn as nodeSpawn } from "./child-process.js";
import { createHash } from "node:crypto";
import { chmodSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, type BigIntStats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProcessNotConfirmedEnded, killTree } from "./runtime-signin.js";
import { compareVersions } from "./cli-audited.js";
import type { RuntimeCliWith } from "./cli-registry.js";
// Types only: the lock module reaches windows-cli-worker, which imports this module, so its values are loaded when the first install starts (see `lockModule`).
import type { RuntimeInstallLock, RuntimeProcessObservation, RuntimeProcessProof, acquireRuntimeInstallLock as AcquireRuntimeInstallLock } from "./runtime-update-lock.js";

/** The whole install, all of its steps together (npm install, npm audit signatures, the signer check): one deadline, not one per step. */
export const CLI_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
/** #3190 3b: the installer exists only where its table has a binary: native Windows on x64. (arm64 gets no installer and does not claim `cli-install`.) */
export const nativeInstallSupported = (platform: string = process.platform, arch: string = process.arch): boolean => platform === "win32" && arch === "x64";
export const NPM_REGISTRY = "https://registry.npmjs.org/";
/** The Runtime's own process reads this to find what it installed; its child workers get it through spawn (see findCli). */
export const MANAGED_CLI_ROOT_ENV = "AGEND_MANAGED_CLI_ROOT";

/** `<pairing folder>\cli`: the one place this Runtime installs CLIs into. */
export const managedCliRoot = (pairingDirectory: string): string => join(pairingDirectory, "cli");

/** The CLIs this Runtime installs (cli-registry.ts: `runtime.install`); the table below must have a pinned entry for each, and for no other. */
export type InstallableCliId = RuntimeCliWith<"install">;
interface InstallableBase {
  id: InstallableCliId;
  /** The exact version, never "latest". Everything pinned in the entry belongs to exactly this version. */
  version: string;
  /** Where the runnable file is, relative to the install folder, and who must have signed it. */
  native: { path: string; signer: ExpectedSigner };
}
/** An npm package and the registry's sha512 of every package that lands, by node_modules path inside the install folder. */
export interface NpmInstallableCli extends InstallableBase { kind: "npm"; spec: string; integrity: Readonly<Record<string, string>> }
/**
 * A single file at one exact address (the vendor's own versioned, immutable file): its size and sha512 (lower-case hex) are pinned. It is saved as `native.path` inside the install
 * folder. The address is ours; the server and the page never supply one.
 */
export interface DownloadInstallableCli extends InstallableBase {
  kind: "download"; url: string; bytes: number; sha512: string;
  /** AGEND-153: the size is not known beforehand (the vendor's manifest does not carry it): `bytes` is then the most the file may be, not its exact size. Only a release read from `LATEST_UNAUDITED`. */
  anySize?: true;
}
export type InstallableCli = NpmInstallableCli | DownloadInstallableCli;
/** The certificate subject's CN and O that must both be exactly this (not a prefix, not a pattern). */
export interface ExpectedSigner { cn: string; o: string }
export const INSTALLABLE_CLIS = Object.freeze({
  "claude-code": {
    id: "claude-code", kind: "npm", spec: "@anthropic-ai/claude-code", version: "2.1.358",
    // M-5521: 2.1.358, the registry's dist.integrity of @anthropic-ai/claude-code@2.1.358 and of @anthropic-ai/claude-code-win32-x64@2.1.358
    // (its optional dependency), read 2026-12-24; each equals its downloaded tarball's sha512 (33,179 B and 168,640,030 B), and the win32
    // package still holds claude.exe, its Authenticode signature block naming Anthropic, PBC. (2.1.357 was M-5429.)
    integrity: {
      "node_modules/@anthropic-ai/claude-code": "sha512-vOhjx8df1dHH0dG1bIX7ww+xQaYmbZYbAgwHYNZzLPq78/iDfGthO9tBUbtu2sSuLacgtzAUTRrjlXWq/KfX6A==",
      "node_modules/@anthropic-ai/claude-code-win32-x64": "sha512-b9yS5gEnQTGbNsu3FIhbqlgQ9g7Yplc9VCZWuOHR2Y4Wc996iZ/u8+3BE8W2IkPGn0+iqnaX/7gQ+NZbL3OHGA==",
    },
    native: { path: "node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe", signer: { cn: "Anthropic, PBC", o: "Anthropic, PBC" } },
  },
  codex: {
    id: "codex", kind: "npm", spec: "@openai/codex", version: "0.180.0",
    // M-5433: 0.180.0, the registry's dist.integrity of @openai/codex@0.180.0 and of its win32-x64 build
    // (npm:@openai/codex@0.180.0-win32-x64), read 2026-12-23; each equals its downloaded tarball's sha512, the package still holds
    // vendor/x86_64-pc-windows-msvc/bin/codex.exe, and its signature block names OpenAI OpCo, LLC. (0.179.0 was M-4783.)
    integrity: {
      "node_modules/@openai/codex": "sha512-zzTQhaseqFwVMeOSQmZEsNfdB/WfNwntpu2AQ9LBpolgdCPJswsdPSbjqT4e4jzrUjM/bcNyCtzoVEfk3UUNXA==",
      "node_modules/@openai/codex-win32-x64": "sha512-d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==",
    },
    native: { path: "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe", signer: { cn: "OpenAI OpCo, LLC", o: "OpenAI OpCo, LLC" } },
  },
  // M-3176: Claude 2.1.325 (now 2.1.337, M-4174; 2.1.336 in M-4157, 2.1.335 in M-4125, 2.1.334 in M-4089; 2.1.333 in M-4043, 2.1.332 in M-3753, 2.1.331 in M-3652, 2.1.330 in M-3501, 2.1.329 in M-3477, 2.1.327 in M-3336: the same two packages, no dependencies, claude.exe at the same path) and Codex 0.174.0 (M-4156; 0.173.0 in M-4090, 0.172.0 in M-3815, 0.171.0 in M-3476: the same two packages, codex.exe at the same path; their newest audited releases): each integrity is the registry's (npm view … dist.integrity), checked against a
  // downloaded tarball's own sha512, and the native path above is in that tarball; the signer is still verified at install. Antigravity 1.5.15 (M-3550, was 1.5.14 in M-3500):
  // the former windows_amd64 manifest read 2026-11-23 (version 1.5.15); the file downloaded is 239256728 bytes with that sha512, and Get-AuthenticodeSignature says Valid, CN=Google LLC, O=Google LLC. OpenCode 1.19.6 (M-3477):
  // the same three packages, each integrity the registry's and checked against its downloaded tarball, opencode.exe at the same path in the baseline one.
  // AGEND-135 (#3521): Antigravity — no npm package (`agy` / `antigravity-cli` on npm are not Google's), so a pinned download: the vendor's own versioned file, named by its manifest
  // (https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json; first read 2026-11-09 for 1.5.3, now 1.5.9: M-3176 above). Measured on 1.5.3: the file is 225159320
  // bytes, its sha512 equals the manifest's, `Get-AuthenticodeSignature` says Valid with the subject CN=Google LLC, O=Google LLC, and `agy.exe --version` prints 1.5.3 without the vendor's
  // `install` step (which only edits PATH and shell aliases, and so is not run). Windows x64 only: no arm64 pin has been measured. The CLI updates itself afterwards; the pin governs the first install.
  // M-3815: 1.5.18 Windows manifest read 2026-11-26; downloaded 245461240 bytes, sha512 matched.
  // M-3930: 1.5.19. The manifest had already moved on to 1.5.20, so the file is the one at 1.5.19's own build path (the build id of the audited Linux
  // 1.5.19 download, 4821414830800896): 246379312 bytes (the bucket's stored length), this sha512, and Get-AuthenticodeSignature says Valid, CN=Google LLC, O=Google LLC.
  // M-3930 (later): 1.5.20, the windows_amd64 manifest read 2026-11-29 (version 1.5.20, this url, this sha512): the file is 246657264 bytes (the bucket's
  // stored length) with that sha512, and Get-AuthenticodeSignature says Valid, CN=Google LLC, O=Google LLC.
  // Signer policy remains Google LLC and is enforced at install; this ledger sync did not execute a Windows binary.
  // December 1: the 1.5.21 Windows x64 download matched the vendor manifest SHA-512.
  // M-4091: 1.5.22, the windows_amd64 manifest read 2026-12-02 (version 1.5.22, this url, this sha512): the file downloaded is 250377928 bytes (the bucket's stored length) with that sha512.
  // M-4125: 1.5.23, the windows_amd64 manifest read 2026-12-03 (version 1.5.23, this url, this sha512): the file downloaded is 251428128 bytes with that sha512 (checked by download on the
  // host; Get-AuthenticodeSignature was not run here, the signer check is at install).
  // M-4157: 1.5.24, the windows_amd64 manifest read 2026-12-04 (version 1.5.24, this url, this sha512): the file downloaded is 252955888 bytes with that sha512 (checked by download on the
  // host; the signer check is at install).
  // M-4174: 1.5.25, the windows_amd64 manifest read 2026-12-05 (version 1.5.25, this url, this sha512): the file downloaded is 281153824 bytes with that sha512 (checked by download on the
  // host; the signer check is at install).
  // M-4265: 1.5.26, the windows_amd64 manifest read 2026-12-08 (version 1.5.26, this url, this sha512): the file downloaded is 282555672 bytes with that sha512 (checked by download on the
  // host; the signer check is at install).
  // M-4288: 1.5.27, the windows_amd64 manifest read 2026-12-09 (version 1.5.27, this url, this sha512): the file downloaded is 285342472 bytes (the bucket's
  // stored length) with that sha512 (checked by download on the host; the signer check is at install).
  // M-4361: 1.5.28, the windows_amd64 manifest read 2026-12-11 (version 1.5.28, this url, this sha512): the file downloaded is 291474168 bytes (the bucket's
  // stored length) with that sha512 (checked by download on the host; the signer check is at install).
  // M-4412: 1.5.29, the windows_amd64 manifest read 2026-12-11 (version 1.5.29, this url, this sha512): the file downloaded is 297797400 bytes (the bucket's
  // stored length) with that sha512 (checked by download on the host; the signer check is at install).
  // M-4449: 1.5.30, the windows_amd64 manifest read 2026-12-12 (version 1.5.30, this url, this sha512): the file downloaded is 300578048 bytes (the bucket's
  // stored length) with that sha512 (checked by download on the host; the signer check is at install).
  // M-4595: 1.5.31, windows_amd64 manifest checked 2026-12-15. Download size and SHA-512 verified.
  // M-4646: 1.5.32, the windows_amd64 manifest read 2026-12-16 (version 1.5.32, this url, this sha512): the file downloaded is 310732544 bytes (the bucket's
  // stored length) with that sha512 (checked by download on the host; the signer check is at install).
  antigravity: {
    // M-5521: 1.6.4 from the windows_amd64 release manifest (read 2026-12-24): the file downloaded is 335365632 bytes with this sha512
    // (the manifest's), its Authenticode signature block naming Google LLC. (1.6.3 was M-5429.)
    id: "antigravity", kind: "download", version: "1.6.4",
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/cli_windows_x64.exe", bytes: 335365632,
    sha512: "23a63ac81eac53b55b62f41638b684a38c80a961a875999e71a14279e6e338582264a270c1fa09871006522839c3af8dd1e22a980f14e6e6728c90fced14bb2c",
    native: { path: "agy.exe", signer: { cn: "Google LLC", o: "Google LLC" } },
  },
  // AGEND-133 (#3521): OpenCode — npm `opencode-ai` (published from GitHub Actions by npm trusted publishing) and its per-platform packages. npm installs BOTH Windows x64
  // builds (they share os/cpu): the AVX2 one and the `-baseline` one for CPUs without AVX2; all three are pinned. The `-baseline` build is the one that runs: it works on every x64
  // CPU (OpenCode's own postinstall picks by AVX2, which a `--ignore-scripts` install does not run). Both binaries carry the same Authenticode signature (measured 2026-11-09).
  opencode: {
    id: "opencode", kind: "npm", spec: "opencode-ai", version: "1.19.6",
    integrity: {
      "node_modules/opencode-ai": "sha512-x0yTvlq3Cyhp3z1IhsNlktLa9M/FSbpMWiDlcGljKMTlBKdHM/um/03JedJa71N2yNlHkOvOPI0H4tbyXuuGwA==",
      "node_modules/opencode-windows-x64": "sha512-qCh34hNhX4yaNmOfXZXjxbai5Y/HXgTgWKaTk/5TfDEAs+0QWr9OFiebJU/J3tvZnCLktjsEMAXJsoYwKI2mxg==",
      "node_modules/opencode-windows-x64-baseline": "sha512-oUE9xI2iSucbdg4agPyQZeEpR3Ma06I2cchvWi6tUujSFAiLj4WjkYfMSxNRjIwOkVhDQ3Sh840bweMzRTExNg==",
    },
    native: { path: "node_modules/opencode-windows-x64-baseline/bin/opencode.exe", signer: { cn: "Anomaly Innovations, Inc https://anoma.ly/", o: "Anomaly Innovations, Inc https://anoma.ly/" } },
  },
} satisfies Record<InstallableCliId, InstallableCli>);
/**
 * AGEND-153: where the newest release of a CLI whose Update is the named exception comes from. `manifest`: the vendor's own release information, one fixed address; `file`: the only shape of address
 * a file may have (the vendor's own versioned, immutable storage path; capture 1 is the version, which must be the manifest's `version`); `maxBytes`: the most the file may be (the manifest names no size).
 * Nothing the server or the page sends is ever part of any of it. tests/runtime-cli-install-latest-153.test.ts pins that this table and the registry's `runtime.update` of kind `latest-unaudited` name the same CLIs.
 */
export const LATEST_UNAUDITED = Object.freeze({
  antigravity: {
    manifest: "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json",
    file: /^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\/(\d{1,6}\.\d{1,6}\.\d{1,6})-\d{1,20}\/windows-x64\/cli_windows_x64\.exe$/,
    maxBytes: 600 * 1024 * 1024,
  },
} satisfies Partial<Record<InstallableCliId, { manifest: string; file: RegExp; maxBytes: number }>>);
export type LatestCliId = keyof typeof LATEST_UNAUDITED;
export const isLatestCli = (id: unknown): id is LatestCliId => typeof id === "string" && Object.hasOwn(LATEST_UNAUDITED, id);
/** One release a vendor manifest named, after every check of its shape. */
export interface LatestRelease { version: string; url: string; sha512: string }
/**
 * The vendor manifest as text → the release it names, or null for anything that is not exactly that: a JSON object whose `version` is three plain numbers, whose `sha512` is 128 hex digits, and whose
 * `url` is the vendor's fixed address pattern for that very version. Extra fields are ignored (the vendor may add some); none of them is used.
 */
export function parseLatestManifest(id: LatestCliId, text: string): LatestRelease | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { version, url, sha512 } = value as Record<string, unknown>;
  if (typeof version !== "string" || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) || typeof url !== "string" || typeof sha512 !== "string" || !/^[0-9a-fA-F]{128}$/.test(sha512)) return null;
  const found = LATEST_UNAUDITED[id].file.exec(url);
  if (!found || found[1] !== version) return null;
  return { version, url, sha512: sha512.toLowerCase() };
}
/**
 * A certificate subject as Windows prints it (`CN="Anthropic, PBC", O="Anthropic, PBC", L=..., C=US`) as a list of [type, value]. A value is either plain
 * (up to the next comma; `\\` escapes the next character) or in double quotes (a comma inside is part of the value, `""` is one quote). Anything it cannot
 * read with certainty (an unclosed quote, text after a closing quote, a multi-valued RDN with `+`, an empty type) is null: an unreadable subject matches nothing.
 */
export function parseSubject(subject: string): Array<[string, string]> | null {
  const out: Array<[string, string]> = [];
  let at = 0;
  const blanks = (): void => { while (subject[at] === " " || subject[at] === "\t") at++; };
  while (at < subject.length) {
    blanks();
    const eq = subject.indexOf("=", at);
    if (eq < 0) return null;
    const type = subject.slice(at, eq).trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9-]*$|^(?:OID\.)?\d+(?:\.\d+)*$/.test(type)) return null;
    at = eq + 1; blanks();
    let value = "";
    if (subject[at] === '"') {
      at++;
      for (;;) {
        if (at >= subject.length) return null;
        if (subject[at] === '"') { if (subject[at + 1] === '"') { value += '"'; at += 2; continue; } at++; break; }
        value += subject[at++];
      }
      blanks();
      if (at < subject.length && subject[at] !== ",") return null;
    } else {
      while (at < subject.length && subject[at] !== ",") {
        if (subject[at] === "+") return null;
        if (subject[at] === "\\") { if (at + 1 >= subject.length) return null; value += subject[at + 1]; at += 2; continue; }
        value += subject[at++];
      }
      value = value.trim();
    }
    out.push([type, value]);
    if (subject[at] === ",") { at++; if (at >= subject.length) return null; }
  }
  return out.length ? out : null;
}
/** The subject's CN and O are each EXACTLY the expected one, and each appears once. "Anthropic, PBC Evil" or an O that is right beside a wrong CN is not it. */
export function signerMatches(subject: string, expected: ExpectedSigner): boolean {
  const parts = parseSubject(subject);
  if (!parts) return false;
  const only = (type: string): string | null => { const found = parts.filter(([name]) => name === type); return found.length === 1 ? found[0][1] : null; };
  const cn = only("CN"), o = only("O");
  return cn !== null && o !== null && cn === expected.cn && o === expected.o;
}
export const isInstallableCli = (id: unknown): id is InstallableCliId => typeof id === "string" && Object.hasOwn(INSTALLABLE_CLIS, id);

export type InstallStep = "installing" | "checking-integrity" | "checking-signatures" | "checking-publisher" | "ready";
export type InstallFailure = "npm-missing" | "install-failed" | "timed-out" | "integrity-mismatch" | "signature-check-failed" | "publisher-mismatch" | "cancelled" | "busy";
/** Its message is ours and safe to show anywhere: it carries no path, no npm output and no URL. */
export class CliInstallError extends Error {
  /** Set when a child process could not be confirmed ended: settles when it really has. The install lock, the Runtime's busy state and its update fence are kept until then. */
  readonly ended?: Promise<unknown>;
  constructor(readonly reason: InstallFailure, message: string, options: { ended?: Promise<unknown> } = {}) { super(message); this.name = "CliInstallError"; if (options.ended) this.ended = options.ended; }
}

export interface InstallDeps {
  /** `<pairing folder>\cli`. The only place anything is written. */
  root: string;
  nodePath?: string;
  /** Runs one program without a shell. Tests replace it; production uses execFile with this environment, a timeout and an exact-child cancel. */
  run?: (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal; killWaitMs?: number }) => Promise<{ code: number | null; stdout: string; /** The output went over the limit and the child was stopped for it (not a timeout). */ overflow?: boolean }>;
  env?: NodeJS.ProcessEnv;
  signerOf?: (file: string, signal?: AbortSignal) => Promise<{ status: string; subject: string }>;
  report?: (step: InstallStep) => void;
  /** The Runtime stopping: the install ends as `cancelled`. The overall deadline is separate and ends it as `timed-out`. */
  signal?: AbortSignal;
  /** The overall deadline of the whole install. Production never sets it (10 minutes); a test shortens it. */
  deadlineMs?: number;
  /** Renames a folder (the swap of the old install and the new one). Tests make it fail on purpose. */
  rename?: (from: string, to: string) => void;
  /** The Runtime's installation root, where the shared install lock (`.agend-runtime-install.lock`, #3258) is taken. Default: the managed install root this code runs from, else `root`. */
  installRoot?: string;
  /** Passed to `acquireRuntimeInstallLock` (a test's own process proof and observer). Default: the real observer on Windows, a local one elsewhere. */
  lockOptions?: Parameters<typeof AcquireRuntimeInstallLock>[1];
  /** After a child was told to stop, how long to wait for it to really end (default 5 s) before the install reports it as not confirmed ended. */
  killWaitMs?: number;
  /**
   * The Runtime's live admission check (the local install switch is still on and the request's connection is still the live one): throws when it is not. Called
   * immediately before each new process and in the same synchronous step as the activation, so a switch turned off or run out, or a connection replaced, while a step
   * was running stops the next one. Work that already runs is never abandoned by it.
   */
  gate?: () => void;
  /** How long to wait before trying again to release the lock when a release failed (default 1 s). Tests shorten it. */
  releaseRetryMs?: number;
  /** Tests only: a pinned download entry with a small file in place of the real one (the real pin is hundreds of MB). Production never sets it; nothing from the server can. */
  pins?: Partial<Readonly<Record<InstallableCliId, InstallableCli>>>;
}
/** What any child of an install may see: the Windows basics and the user's proxy/certificate settings, nothing else (same idea as nativeCliEnvironment). */
export function passThroughEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keep = ["SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "USERNAME", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined && keep.includes(key.toUpperCase())) env[key] = value;
  return env;
}
/** What a child npm may see: the pass-through environment plus npm's own settings. */
export function installEnvironment(source: NodeJS.ProcessEnv, cache: string, config?: NpmConfigFiles, prefix?: string): NodeJS.ProcessEnv {
  const env = passThroughEnvironment(source);
  // The user's and the global `.npmrc` are replaced by one controlled file, and npm is told to install locally under `prefix`: a user `global=true`, `prefix=` or a scoped
  // registry in their own `.npmrc` must not move the install out of the pairing folder or send it elsewhere.
  return { ...env, npm_config_cache: cache, npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_registry: NPM_REGISTRY, npm_config_ignore_scripts: "true",
    ...(config ? { npm_config_userconfig: config.user, npm_config_globalconfig: config.global } : {}), npm_config_global: "false", ...(prefix ? { npm_config_prefix: prefix } : {}) };
}
/** The two controlled npm configuration files: npm refuses one file for both levels ("double-loading"), so the same text is written twice. */
export interface NpmConfigFiles { user: string; global: string }
/** The controlled npm configuration (the same text for the user and the global level). */
const NPMRC_TEXT = `global=false\nregistry=${NPM_REGISTRY}\nignore-scripts=true\naudit=false\nfund=false\nupdate-notifier=false\n`;
/** The same selections on the command line, which wins over every file and environment variable. */
const npmLocalArgs = (config: NpmConfigFiles, prefix: string): string[] => ["--userconfig", config.user, "--globalconfig", config.global, "--global=false", "--prefix", prefix, "--registry", NPM_REGISTRY];
/**
 * The one command a pinned download runs, fixed text. The address and the file travel in the environment (AGEND_DOWNLOAD_URL / AGEND_DOWNLOAD_FILE), never in this text, and both come from
 * the pin in the table. It is Windows PowerShell's own `Invoke-WebRequest`, so the computer's proxy and its certificate store (a company that inspects TLS) apply as they do for the
 * user's own downloads. Nothing it fetched is run. AGEND-154 (Prism P2-2 on #3552): it follows NO redirect (`-MaximumRedirection 0`, where Windows PowerShell 5.1 would follow five; a 3xx answer is then an error, which is `exit 1`): the fixed address is the only place the
 * file may come from, so an official starting address cannot hand the fetch to another origin. The sha512 and the signer checks below are unchanged. What it saved is only believed after the Runtime has checked its size and sha512 against the pin and Windows has checked its signature.
 */
export const DOWNLOAD_COMMAND = "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }; "
  + "try { Invoke-WebRequest -UseBasicParsing -MaximumRedirection 0 -Uri $env:AGEND_DOWNLOAD_URL -OutFile $env:AGEND_DOWNLOAD_FILE } catch { exit 1 }";
/**
 * AGEND-153: the one command that reads the vendor's release information, fixed text like `DOWNLOAD_COMMAND`: the address travels in the environment (AGEND_DOWNLOAD_URL), it is Windows PowerShell's own
 * `Invoke-WebRequest` (the computer's proxy and certificate store apply; AGEND-154: no redirect is followed and a 3xx fails, as for `DOWNLOAD_COMMAND`), and what it fetched is only printed. The Runtime parses the output as data (`parseLatestManifest`); nothing in it is run.
 */
export const MANIFEST_COMMAND = "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }; "
  + "try { $r = Invoke-WebRequest -UseBasicParsing -MaximumRedirection 0 -Uri $env:AGEND_DOWNLOAD_URL; if ($r.StatusCode -ne 200) { exit 1 }; if ($r.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($r.Content) } else { $r.Content } } catch { exit 1 }";
/** sha512 of a file as lower-case hex, read as a stream (the download can be hundreds of MB). */
export const sha512OfFile = (file: string): Promise<string> => new Promise((done, fail) => {
  const hash = createHash("sha512"), stream = createReadStream(file);
  stream.on("data", part => hash.update(part)); stream.on("error", fail); stream.on("end", () => done(hash.digest("hex")));
});
/**
 * Runs one program: no shell, output capped at 512 KiB. A child that has a pid has ended ONLY when its `close` has come (an `error` event can also mean it could
 * not be killed); only one that never started (no pid) has ended without it. On the timeout, the Runtime's stop or the output limit the whole process tree is killed
 * and `close` is waited for up to `killWaitMs` more: if it has not come, the result is a ProcessNotConfirmedEnded, whose `ended` settles when the child really ends.
 */
const defaultRun: NonNullable<InstallDeps["run"]> = (file, args, { cwd, env, timeoutMs, signal, killWaitMs = 5_000 }) => new Promise((resolveRun, rejectRun) => {
  if (signal?.aborted) { resolveRun({ code: null, stdout: "" }); return; }
  const child = nodeSpawn(file, args, { cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "", bytes = 0, overflow = false, stopping = false, ended = false, settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined, gave: ReturnType<typeof setTimeout> | undefined;
  const closed = new Promise<void>(accept => { child.on("close", () => accept()); });
  closed.then(() => { ended = true; });
  const settle = (act: () => void): void => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(gave); signal?.removeEventListener("abort", stop); act(); };
  const stop = (): void => {
    if (stopping) return; stopping = true;
    killTree(child);
    gave = setTimeout(() => { if (!ended) settle(() => rejectRun(new ProcessNotConfirmedEnded(closed))); }, killWaitMs); gave.unref?.();
  };
  const take = (part: Buffer | string): void => {
    if (overflow) return;
    bytes += Buffer.byteLength(part);
    if (bytes > 512 * 1024) { overflow = true; stop(); return; }
    output += part.toString();
  };
  child.stdout?.on("data", take); child.stderr?.on("data", take);
  // A program that never started has nothing to wait for; one with a pid ends with its `close`.
  child.on("error", () => { if (child.pid === undefined) settle(() => resolveRun({ code: 1, stdout: "" })); });
  child.on("close", code => settle(() => resolveRun({ code: stopping || overflow ? null : code, stdout: output, ...(overflow ? { overflow: true } : {}) })));
  timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
});
/** Windows' own answer about who signed a file (Get-AuthenticodeSignature through Windows PowerShell; the path travels in the environment, never in the command text). */
export const windowsSignerOf = async (file: string, run = defaultRun, signal?: AbortSignal, killWaitMs?: number): Promise<{ status: string; subject: string }> => {
  const system = process.env.SystemRoot || "C:\\Windows";
  const result = await run(join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", "$s = Get-AuthenticodeSignature -LiteralPath $env:AGEND_CHECK_FILE; \"$($s.Status)|$($s.SignerCertificate.Subject)\""],
    { cwd: system, env: { SystemRoot: system, AGEND_CHECK_FILE: file }, timeoutMs: 60_000, ...(signal ? { signal } : {}), ...(killWaitMs !== undefined ? { killWaitMs } : {}) });
  // A verifier that did not end cleanly (non-zero, no exit code, output over the limit) says nothing, whatever it printed.
  if (result.overflow || result.code !== 0) return { status: "Error", subject: "" };
  const [status = "", ...rest] = result.stdout.trim().split("|");
  return { status, subject: rest.join("|") };
};
const inside = (base: string, path: string): boolean => { const rel = relative(base, path); return !!rel && !rel.startsWith("..") && !isAbsolute(rel); };

/** Where a managed CLI's runnable file is, once `install` finished for it. A pointer file, so a half-finished install is never used. */
export function managedCliExecutable(root: string, id: string): { command: string; args: string[]; version: string } | null {
  if (!isInstallableCli(id)) return null;
  try {
    const pointer = JSON.parse(readFileSync(join(root, id, "current.json"), "utf8")) as { version?: unknown };
    const cli = INSTALLABLE_CLIS[id];
    // An older pin than this Runtime's: reinstall. AGEND-153: a CLI whose Update is the named exception may have been taken to a NEWER release than the pin (a plain x.y.z the Runtime itself wrote
    // after its checks); that copy is the one in use. A pointer that is not three plain numbers is never followed (it becomes a folder name).
    const version = typeof pointer.version === "string" ? pointer.version : "";
    if (version !== cli.version && !(isLatestCli(id) && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) && compareVersions(version, cli.version) > 0)) return null;
    const file = join(root, id, version, cli.native.path);
    // No link anywhere on the way to the program, the managed root itself included: a managed folder is never a redirect to somewhere else (a junction reads as a link).
    for (let at = file; ; at = dirname(at)) {
      if (lstatSync(at).isSymbolicLink()) return null;
      if (at === root) break;
      if (!inside(root, at)) return null;
    }
    // And what the names resolve to still lies inside the root's own resolved place.
    if (!inside(realpathSync(root), realpathSync(file))) return null;
    return statSync(file).isFile() ? { command: file, args: [], version } : null;
  } catch { return null; }
}

/** Removes a path and swallows any failure (a file in use, a lock): used only for leftovers that the next install clears again. */
const bestEffortRemove = (path: string): void => { try { rmSync(path, { recursive: true, force: true }); } catch { /* cleared by the next install */ } };
/** After a switch: the other versions of this CLI and the npm cache are not needed any more. Their names are ours (`<x.y.z>`, `.old`, `.staging`); anything else stays. */
function pruneManaged(root: string, id: string, keep: string): void {
  try {
    for (const entry of readdirSync(join(root, id))) if (entry !== keep && /^\d+\.\d+\.\d+(?:\.old|\.staging)?$/.test(entry)) bestEffortRemove(join(root, id, entry));
  } catch { /* nothing to clear, or cleared next time */ }
  bestEffortRemove(join(root, ".npm-cache"));
}

/** The shared install lock lives in `.agend-runtime-install.lock` (#3258); its module is loaded when an install starts (it reaches windows-cli-worker, which imports this file). */
const lockModule = (): Promise<typeof import("./runtime-update-lock.js")> => import("./runtime-update-lock.js");
/**
 * The managed Runtime install root this code runs from (#3215: `<root>\<version>+<sha>\dist\runtime-cli-install.js` and `<root>\bin\current.txt`), or null for a
 * ZIP copy or a source tree. The CLI install shares that root's lock with `install.ps1` and the update supervisor, even though what it installs is in the pairing folder.
 */
export function managedInstallRoot(from: string = fileURLToPath(import.meta.url)): string | null {
  try {
    const root = resolve(dirname(from), "..", "..");
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    return existsSync(join(root, "bin", "current.txt")) || existsSync(join(root, ".agend-runtime-install.json")) ? root : null;
  } catch { return null; }
}
/** Off Windows (tests, development) the real process observer answers "unknown" for everything: a local one that knows this process and whether another pid exists. */
function localLockOptions(): NonNullable<InstallDeps["lockOptions"]> {
  let boot = "local";
  try { boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(); } catch { /* not Linux */ }
  const ownProof: RuntimeProcessProof = { pid: process.pid, birth: String(Math.round(performance.timeOrigin * 10_000)), boot: createHash("sha256").update(`agend-local-boot:${boot}`).digest("hex") };
  const observe = async (pid: number): Promise<RuntimeProcessObservation> => {
    if (pid === process.pid) return { state: "alive", proof: ownProof };
    try { process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH" ? { state: "gone" } : { state: "unknown" }; }
    return { state: "unknown" };
  };
  return { ownProof, observe };
}

/**
 * Installs the pinned CLI under `<root>\<id>\<version>`, verifies it, and only then points `current.json` at it.
 *   - Already installed (the pointer is this pin and its program is there): nothing is done at all.
 *   - One deadline covers every step. The Runtime stopping ends it as `cancelled`; the deadline ends it as `timed-out`.
 *   - The new folder replaces an old one by moving the old one aside (`<version>.old`), never by deleting it first: if the swap fails, the old one is moved back.
 */
export async function installManagedCli(id: unknown, deps: InstallDeps, latest?: LatestRelease): Promise<InstallResult> {
  if (!isInstallableCli(id)) throw new CliInstallError("install-failed", "This CLI cannot be installed from the dashboard");
  const pinned = deps.pins?.[id] ?? INSTALLABLE_CLIS[id];
  // AGEND-153: the named exception installs the release the vendor's manifest named, as a pinned download whose pin was read just now (version, address and sha512 from the manifest; the size only capped).
  if (latest && (!isLatestCli(id) || pinned.kind !== "download")) throw new CliInstallError("install-failed", "This CLI is not updated to a latest release from the dashboard");
  const cli: InstallableCli = latest && pinned.kind === "download" ? { ...pinned, version: latest.version, url: latest.url, sha512: latest.sha512, bytes: LATEST_UNAUDITED[id as LatestCliId].maxBytes, anySize: true } : pinned;
  const run = deps.run ?? defaultRun, report = deps.report ?? (() => {}), node = deps.nodePath ?? process.execPath, rename = deps.rename ?? renameSync;
  const fail = (reason: InstallFailure, message: string): never => { throw new CliInstallError(reason, message); };
  const folder = join(deps.root, id, cli.version), staging = `${folder}.staging`, old = `${folder}.old`;
  if (!inside(deps.root, folder) || !inside(deps.root, staging)) throw new CliInstallError("install-failed", "The install folder must stay inside the Runtime's CLI folder");
  // A link where we are about to write is not followed: the CLI folder and its id folder are ours, plain folders.
  for (const dir of [deps.root, join(deps.root, id)]) if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) fail("install-failed", "The Runtime's CLI folder is a link, so nothing was installed");
  const present = managedCliExecutable(deps.root, id);
  // Already there: this pin (nothing is done at all) — and, for a CLI whose Update is the named exception, any copy at or above what is asked for (an install never takes a newer copy back to the pin,
  // and an update to a release the computer already has or is past does nothing).
  if (present && (present.version === cli.version || (isLatestCli(id) && compareVersions(present.version, cli.version) >= (latest ? 0 : 1)))) { report("ready"); return { version: present.version, command: present.command }; }
  const npmCli = join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
  if (cli.kind === "npm" && !existsSync(npmCli)) fail("npm-missing", "npm was not found next to this computer's Node.js, so nothing was installed");
  mkdirSync(deps.root, { recursive: true, mode: 0o700 });
  const idDir = join(deps.root, id);
  const changed = (): CliInstallError => new CliInstallError("install-failed", "The Runtime's CLI folder was changed during the install, so it was stopped");

  // Containment: the CLI folder, the id folder and the staging folder are the ones admitted at the start, until the end. Their identity and where they resolve to are
  // looked at again after every await and before every write, rename, removal and the pointer; a folder that was swapped for a link or another folder stops the install,
  // and nothing is written, renamed or deleted through it. The baseline is taken BEFORE the wait for the lock (which can be long), and looked at again straight after it.
  const identity = new Map<string, { id: bigint; dev: bigint }>();
  let resolvedRoot = "";
  const plain = (path: string): BigIntStats => { const stat = lstatSync(path, { bigint: true }); if (!stat.isDirectory() || stat.isSymbolicLink()) throw changed(); return stat; };
  const admitFolders = (paths: string[]): void => {
    resolvedRoot = realpathSync(deps.root);
    for (const path of paths) { const stat = plain(path); identity.set(path, { id: stat.ino, dev: stat.dev }); }
  };
  const contained = (): void => {
    try {
      if (realpathSync(deps.root) !== resolvedRoot) throw new Error("moved");
      for (const [path, was] of identity) {
        const stat = plain(path);
        if (stat.ino !== was.id || stat.dev !== was.dev) throw new Error("replaced");
        const real = realpathSync(path);
        if (real !== resolvedRoot && !inside(resolvedRoot, real)) throw new Error("outside");
      }
    } catch (error) { if (error instanceof CliInstallError) throw error; throw changed(); }
  };
  const hadIdDirBeforeLock = existsSync(idDir);
  admitFolders(hadIdDirBeforeLock ? [deps.root, idDir] : [deps.root]);

  // The shared install lock (#3258): the same `.agend-runtime-install.lock` that `install.ps1` and the update supervisor take, so a CLI install, a manual reinstall and
  // an automatic switch cannot run at once. It is kept until the install's last child process has really ended, not only until this call returns.
  const lockRoot = deps.installRoot ?? managedInstallRoot() ?? deps.root;
  if (lockRoot === deps.root && process.platform !== "win32") { try { chmodSync(deps.root, 0o700); } catch { /* the lock module refuses a folder it cannot trust */ } }
  // The folder the lock lives in (the CLI folder itself when no install root is given) is the one looked at before the wait, and it must still be that one when the wait
  // ends and the lock folder, its owner record and the marker are written. A root that is not there is left to the lock module to refuse.
  let lockRootWas: { id: bigint; dev: bigint; real: string } | undefined;
  try { const stat = plain(lockRoot); lockRootWas = { id: stat.ino, dev: stat.dev, real: realpathSync(lockRoot) }; } catch (error) { if (error instanceof CliInstallError && existsSync(lockRoot)) throw error; }
  const checkLockRoot = (): void => {
    if (!lockRootWas) return;
    try {
      const stat = plain(lockRoot);
      if (stat.ino !== lockRootWas.id || stat.dev !== lockRootWas.dev || realpathSync(lockRoot) !== lockRootWas.real) throw new Error("replaced");
    } catch (error) { if (error instanceof CliInstallError) throw error; throw changed(); }
  };
  const locks = await lockModule();
  const baseObserve = deps.lockOptions?.observe ?? (process.platform !== "win32" ? localLockOptions().observe! : locks.observeRuntimeProcess);
  const baseOptions = deps.lockOptions ?? (process.platform !== "win32" ? localLockOptions() : {});
  let lock: RuntimeInstallLock;
  try {
    lock = await locks.acquireRuntimeInstallLock(lockRoot, { type: "installer", ...baseOptions,
      // Around every wait for a process observation the folders are looked at: swapped meanwhile, the acquisition stops before it creates anything.
      observe: async pid => { checkLockRoot(); contained(); const seen = await baseObserve(pid); checkLockRoot(); contained(); return seen; } });
  }
  catch (error) {
    if (error instanceof CliInstallError) throw error;
    if (error instanceof locks.RuntimeInstallLockError && error.reason === "held") fail("busy", "A CLI install or Runtime update is already running on this computer; wait for it to end");
    checkLockRoot(); contained();                // a folder swapped during the wait is reported as that, whatever the lock module said
    return fail("install-failed", "This computer could not lock its Runtime install folder, so nothing was installed");
  }
  // While the lock holds this marker nothing may reclaim it, even if this process is gone: a Runtime that dies with a child still running leaves the marker behind, so a
  // later owner sees uncertainty (a lock with anything beside its owner record stays held) instead of a free lock.
  const lockDir = join(lockRoot, locks.RUNTIME_INSTALL_LOCK), inflight = join(lockDir, "inflight");
  /**
   * The lock is positively not ours any more. Both ways need the folder the lock lives in to be the very one it was taken in (a folder moved away and replaced by an
   * empty one of the same name proves nothing): its lock folder is gone (and nothing else), or a COMPLETE, valid record of another owner is in it, read through the lock
   * module's own bounded, non-link reader. Anything unreadable, malformed, linked, partial or unclear is NOT that.
   */
  const notOursAnymore = (): boolean => {
    try { checkLockRoot(); locks.assertRuntimeInstallDirectory(lockRoot); } catch { return false; }
    try { lstatSync(lockDir); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
    try {
      locks.assertRuntimeInstallDirectory(lockDir);
      const file = locks.readRuntimeInstallFile(join(lockDir, "owner.json"), 2048);
      if (!file) return false;
      return locks.parseRuntimeInstallLock(JSON.parse(file.text)).nonce !== lock.record.nonce;
    } catch { return false; }
  };
  /**
   * Gives the lock back (marker first). A release that fails, or a lock that cannot be looked at, keeps the lease, never counts as released, and is tried again until it
   * works: the promise it returns (undefined when the first try worked) is what the caller keeps the Runtime busy on. Only positive evidence that the lock is no longer ours
   * ends the wait without a release.
   */
  const letGo = (): Promise<void> | undefined => {
    const attempt = (): boolean => {
      try { lock.assert(); } catch { return notOursAnymore(); }
      try { if (existsSync(inflight)) unlinkSync(inflight); lock.release(); return true; } catch { return false; }
    };
    if (attempt()) return undefined;
    return new Promise<void>(done => { const again = (): void => { if (attempt()) done(); else setTimeout(again, deps.releaseRetryMs ?? 1000).unref?.(); }; setTimeout(again, deps.releaseRetryMs ?? 1000).unref?.(); });
  };
  // Straight after the acquisition, before the marker or anything else is written: the lock's folder and the CLI folders are still the ones that were looked at.
  try { checkLockRoot(); contained(); }
  catch (error) { const retry = letGo(); throw retry && error instanceof CliInstallError ? new CliInstallError(error.reason, error.message, { ended: retry }) : error; }
  try { writeFileSync(inflight, JSON.stringify({ cli: id, version: cli.version }), { flag: "wx", mode: 0o600 }); }
  catch {
    const retry = letGo();
    throw new CliInstallError("install-failed", "This computer could not lock its Runtime install folder, so nothing was installed", retry ? { ended: retry } : {});
  }
  // One deadline for all of it; the Runtime's own stop is a separate reason and is checked first.
  const deadline = AbortSignal.timeout(deps.deadlineMs ?? CLI_INSTALL_TIMEOUT_MS);
  const signal = deps.signal ? AbortSignal.any([deps.signal, deadline]) : deadline;
  const stopped = (): void => {
    if (deps.signal?.aborted) fail("cancelled", "The install was cancelled");
    if (deadline.aborted) fail("timed-out", "The install did not finish in time and was stopped");
  };
  // The Runtime's own refusal (switch turned off or run out, connection replaced) is thrown as it is, so the caller records the right reason.
  let refusal: unknown;
  const admit = (): void => { try { deps.gate?.(); } catch (error) { refusal = error; throw error; } };

  const safeRemove = (path: string): void => { try { contained(); bestEffortRemove(path); } catch { /* a folder that is no longer ours is not touched */ } };
  const guardedRename = (from: string, to: string): void => { contained(); rename(from, to); };
  // Every boundary of the install: the stop signal and the deadline, the lock, the folders, and the Runtime's live admission.
  const boundary = (): void => { stopped(); lock.assert(); contained(); admit(); };

  let staged = false;
  try {
    stopped(); admit();
    // Straight after the wait for the lock, before anything is written: the folders are still the ones that were looked at before it, and an id folder that did not exist
    // then has not appeared since (it would have been planted while we waited).
    contained();
    if (!hadIdDirBeforeLock && existsSync(idDir)) throw changed();
    mkdirSync(idDir, { recursive: true, mode: 0o700 });
    admitFolders([deps.root, idDir]); contained();
    bestEffortRemove(staging); mkdirSync(staging, { recursive: true, mode: 0o700 }); staged = true;
    admitFolders([deps.root, idDir, staging]);
    const file = join(staging, cli.native.path);
    if (cli.kind === "npm") {
      const config: NpmConfigFiles = { user: join(staging, "agend-user.npmrc"), global: join(staging, "agend-global.npmrc") };
      writeFileSync(config.user, NPMRC_TEXT, { mode: 0o600 }); writeFileSync(config.global, NPMRC_TEXT, { mode: 0o600 });
      const env = installEnvironment(deps.env ?? process.env, join(deps.root, ".npm-cache"), config, staging);
      const npm = (args: string[]) => run(node, [npmCli, ...args, ...npmLocalArgs(config, staging)], { cwd: staging, env, timeoutMs: deps.deadlineMs ?? CLI_INSTALL_TIMEOUT_MS, signal, ...(deps.killWaitMs !== undefined ? { killWaitMs: deps.killWaitMs } : {}) });
      report("installing");
      contained(); writeFileSync(join(staging, "package.json"), '{"name":"agend-managed-cli","private":true,"version":"0.0.0"}\n');
      boundary();
      const installed = await npm(["install", `${cli.spec}@${cli.version}`, "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund"]);
      stopped();
      if (installed.overflow) fail("install-failed", "npm could not install the package (its output was far larger than expected)");
      if (installed.code === null) fail("timed-out", "The install did not finish in time and was stopped");
      if (installed.code !== 0) fail("install-failed", "npm could not install the package (see this computer's network and proxy settings)");
      report("checking-integrity");
      contained();
      const lockfile = JSON.parse(readFileSync(join(staging, "package-lock.json"), "utf8")) as { packages?: Record<string, { integrity?: string; version?: string }> };
      for (const [path, expected] of Object.entries(cli.integrity)) {
        const entry = lockfile.packages && Object.hasOwn(lockfile.packages, path) ? lockfile.packages[path] : undefined;
        if (entry?.integrity !== expected) fail("integrity-mismatch", "A downloaded package is not the one this AgEnD version expects, so nothing was installed");
      }
      report("checking-signatures");
      boundary();
      const audited = await npm(["audit", "signatures"]);
      stopped();
      if (audited.overflow) fail("signature-check-failed", "npm could not verify the registry signatures of the packages");
      if (audited.code === null) fail("timed-out", "The install did not finish in time and was stopped");
      if (audited.code !== 0) fail("signature-check-failed", "npm could not verify the registry signatures of the packages");
    } else {
      // A pinned download: our own fixed command saves the one file at the pinned address; nothing it saved is run. Its size, then its sha512, then its signature (below) must all be the pin's.
      const env = passThroughEnvironment(deps.env ?? process.env);
      const system = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
      report("installing");
      boundary();
      // A server that keeps sending past the pinned size is stopped as soon as the file is longer than the pin, not when the deadline comes.
      const oversize = new AbortController();
      const watch = setInterval(() => { try { if (statSync(file).size > cli.bytes) oversize.abort(); } catch { /* not there yet */ } }, 1000);
      watch.unref?.();
      let downloaded: Awaited<ReturnType<typeof run>>;
      try {
        downloaded = await run(join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", DOWNLOAD_COMMAND],
          { cwd: staging, env: { ...env, AGEND_DOWNLOAD_URL: cli.url, AGEND_DOWNLOAD_FILE: file }, timeoutMs: deps.deadlineMs ?? CLI_INSTALL_TIMEOUT_MS, signal: AbortSignal.any([signal, oversize.signal]), ...(deps.killWaitMs !== undefined ? { killWaitMs: deps.killWaitMs } : {}) });
      } finally { clearInterval(watch); }
      stopped();
      if (oversize.signal.aborted) fail("integrity-mismatch", "The download is larger than the file this AgEnD version expects, so it was stopped and nothing was installed");
      if (downloaded.overflow) fail("install-failed", "The download could not be completed (its output was far larger than expected)");
      if (downloaded.code === null) fail("timed-out", "The install did not finish in time and was stopped");
      if (downloaded.code !== 0) fail("install-failed", "The download could not be completed (see this computer's network, proxy and certificate settings)");
      report("checking-integrity");
      contained();
      let landed: BigIntStats | undefined;
      try { landed = lstatSync(file, { bigint: true }); } catch { /* checked below */ }
      if (!landed || !landed.isFile() || landed.isSymbolicLink()) fail("install-failed", "The download did not produce the expected file");
      // A pinned file has its exact size; a release read from the vendor's manifest has only a ceiling (the manifest names no size) and must not be empty.
      const size = Number(landed!.size);
      if (cli.anySize ? size <= 0 || size > cli.bytes : size !== cli.bytes) fail("integrity-mismatch", cli.anySize ? "The downloaded file is empty or larger than this AgEnD version allows, so nothing was installed" : "The downloaded file is not the one this AgEnD version expects (its size differs), so nothing was installed");
      boundary();
      if (await sha512OfFile(file) !== cli.sha512) fail("integrity-mismatch", cli.anySize ? "The downloaded file does not match the checksum in the vendor's release information, so nothing was installed" : "The downloaded file is not the one this AgEnD version expects (its checksum differs), so nothing was installed");
      stopped();
    }
    report("checking-publisher");
    contained();
    if (!existsSync(file) || !statSync(file).isFile()) fail("install-failed", cli.kind === "download" ? "The downloaded file is no longer in place after the checks, so nothing was installed" : "The package did not contain the expected program");
    boundary();
    const signer = await (deps.signerOf ?? ((f, s) => windowsSignerOf(f, run, s, deps.killWaitMs)))(file, signal);
    stopped();
    if (signer.status !== "Valid" || !signerMatches(signer.subject, cli.native.signer)) fail("publisher-mismatch", "The program is not signed by the expected publisher, so nothing was installed");
    // The swap. Whatever was there is moved aside, not deleted: a failure puts it back, and `current.json` is not touched until the new folder is in place. The last look at
    // the Runtime's consent and the connection, the lock and the folders is in the same synchronous step as the moves and the pointer write.
    boundary();
    safeRemove(old);
    const hadOld = existsSync(folder);
    let swapped = false;
    const pointer = join(deps.root, id, "current.json");
    try {
      if (hadOld) guardedRename(folder, old);
      guardedRename(staging, folder); swapped = true; identity.delete(staging);       // the staging folder is now the version folder, inside the id folder that is still looked at
      for (const name of ["agend-user.npmrc", "agend-global.npmrc"]) { try { unlinkSync(join(folder, name)); } catch { /* only ours, and harmless left */ } }
      writeFileSync(`${pointer}.tmp`, JSON.stringify({ version: cli.version }));
      lock.assert(); contained();
      guardedRename(`${pointer}.tmp`, pointer);
    } catch (error) {
      // Back to what it was: the new folder (if it landed) goes, the old one comes back.
      if (swapped) safeRemove(folder);
      if (hadOld) { try { if (!existsSync(folder)) guardedRename(old, folder); } catch { /* nothing more can be done from here */ } }
      safeRemove(`${pointer}.tmp`);
      throw error;
    }
    safeRemove(old);
    try { contained(); pruneManaged(deps.root, id, cli.version); } catch { /* a folder that is no longer ours is not touched */ }
    report("ready");
    return { version: cli.version, command: join(folder, cli.native.path), ...endedOf(letGo()) };
  } catch (error) {
    if (error instanceof ProcessNotConfirmedEnded) {
      // A child that was told to stop has not been confirmed gone: it may still be writing into the staging folder. The lock, its marker and the staging folder stay
      // until it really ends, and whoever called this keeps the Runtime busy (and the update fence held) until the lock has been given back after that.
      const settled = error.ended.then(() => { if (staged) safeRemove(staging); return letGo(); }, () => { if (staged) safeRemove(staging); return letGo(); });
      throw new CliInstallError(deps.signal?.aborted ? "cancelled" : deadline.aborted ? "timed-out" : "install-failed",
        "A program the install started could not be confirmed ended, so this computer stays busy until it is", { ended: settled });
    }
    if (staged) safeRemove(staging);
    const retry = letGo();
    // The Runtime's own refusal keeps its words and its reason; our own errors keep theirs; anything else could carry a path or a package line and says only that it failed.
    const out = error === refusal || error instanceof CliInstallError ? error
      : error instanceof locks.RuntimeInstallLockError ? new CliInstallError("install-failed", "This computer's Runtime install lock changed during the install, so it was stopped")
        : new CliInstallError("install-failed", "The install could not be completed on this computer");
    if (retry && out instanceof CliInstallError && !out.ended) throw new CliInstallError(out.reason, out.message, { ended: retry });
    if (retry && !(out instanceof CliInstallError)) Object.assign(out as object, { ended: retry });
    throw out;
  }
}
/**
 * AGEND-153: Update to the vendor's newest release (the named exception; `LATEST_UNAUDITED`). Reads the vendor's manifest from its one fixed address, checks its shape (`parseLatestManifest`), and
 * installs that release exactly as a pinned download is installed (`installManagedCli`): size ceiling, sha512 against the manifest, the Authenticode signer, the lock, the swap. A manifest that cannot
 * be read or is not the expected shape refuses the update before anything is written. The Runtime's live admission (`gate`) is asked before the fetch, as before every other step.
 */
export async function updateManagedCliToLatest(id: unknown, deps: InstallDeps): Promise<InstallResult> {
  if (!isLatestCli(id)) throw new CliInstallError("install-failed", "This CLI is not updated to a latest release from the dashboard");
  const report = deps.report ?? (() => {});
  if (deps.signal?.aborted) throw new CliInstallError("cancelled", "The update was cancelled");
  deps.gate?.();
  const env = passThroughEnvironment(deps.env ?? process.env);
  const system = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  report("installing");
  let read: Awaited<ReturnType<NonNullable<InstallDeps["run"]>>>;
  try {
    read = await (deps.run ?? defaultRun)(join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", MANIFEST_COMMAND],
      { cwd: system, env: { ...env, AGEND_DOWNLOAD_URL: LATEST_UNAUDITED[id].manifest }, timeoutMs: Math.min(deps.deadlineMs ?? CLI_INSTALL_TIMEOUT_MS, 60_000), ...(deps.signal ? { signal: deps.signal } : {}), ...(deps.killWaitMs !== undefined ? { killWaitMs: deps.killWaitMs } : {}) });
  } catch (error) {
    if (error instanceof ProcessNotConfirmedEnded) throw new CliInstallError(deps.signal?.aborted ? "cancelled" : "install-failed", "A program the update started could not be confirmed ended, so this computer stays busy until it is", { ended: error.ended });
    throw error;
  }
  if (deps.signal?.aborted) throw new CliInstallError("cancelled", "The update was cancelled");
  if (read.overflow || read.code === null) throw new CliInstallError("timed-out", "The vendor's release information could not be read in time");
  if (read.code !== 0) throw new CliInstallError("install-failed", "The vendor's release information could not be read (see this computer's network, proxy and certificate settings)");
  const release = parseLatestManifest(id, read.stdout.trim());
  if (!release) throw new CliInstallError("install-failed", "The vendor's release information is not what this AgEnD version expects, so nothing was installed");
  return installManagedCli(id, deps, release);
}
/** What an install answers: the version that landed and where its program is; `ended` only when the lock could not be given back yet (settles when it has been). */
export interface InstallResult { version: string; command: string; ended?: Promise<unknown> }
const endedOf = (retry: Promise<void> | undefined): { ended?: Promise<unknown> } => retry ? { ended: retry } : {};

/**
 * The Runtime's installer, as `RemoteAccounts` asks for it: it knows only the CLIs in the closed table (so any other id is refused before a `started` record).
 * One install at a time on the computer is the shared install lock's job (see installManagedCli), so a manual reinstall or an update is excluded too; this object
 * only follows what is under way, including a child process that could not be confirmed ended, for `running()`.
 */
export function managedInstaller(deps: Omit<InstallDeps, "signal" | "gate">, signal?: () => AbortSignal | undefined): {
  knows(cli: string): boolean; installed(cli: string): boolean; install(cli: string, gate?: () => void): Promise<{ version: string; ended?: Promise<unknown> }>; running(): boolean;
  /** AGEND-153: the CLIs whose Update goes to the vendor's newest release (the named exception), and that update. */
  knowsLatest(cli: string): boolean; update(cli: string, gate?: () => void): Promise<{ version: string; ended?: Promise<unknown> }>;
} {
  const active = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>): void => { active.add(work); const done = (): void => { active.delete(work); }; work.then(done, done); };
  return {
    knows: isInstallableCli,
    /** This CLI is already at the version this Runtime installs (what a repeated request would find, and do nothing about). */
    // A copy of a CLI whose Update is the named exception that is already NEWER than the pin counts too: an install would only put an older copy beside it (installManagedCli does nothing then).
    installed: cli => { if (!isInstallableCli(cli)) return false; const have = managedCliExecutable(deps.root, cli)?.version; return have === INSTALLABLE_CLIS[cli].version || (isLatestCli(cli) && !!have && compareVersions(have, INSTALLABLE_CLIS[cli].version) > 0); },
    running: () => active.size > 0,
    knowsLatest: isLatestCli,
    update: async (cli, gate) => {
      const attempt = updateManagedCliToLatest(cli, { ...deps, signal: signal?.(), ...(gate ? { gate } : {}) });
      track(attempt.then(result => result.ended, (error: unknown) => (error as { ended?: unknown } | null)?.ended instanceof Promise ? (error as { ended: Promise<unknown> }).ended : undefined));
      const { version, ended } = await attempt;
      return { version, ...(ended ? { ended } : {}) };
    },
    install: async (cli, gate) => {
      const attempt = installManagedCli(cli, { ...deps, signal: signal?.(), ...(gate ? { gate } : {}) });
      // The install counts as running until it, and any program it could not stop or any release of its lock that is still being retried, has ended.
      track(attempt.then(result => result.ended, (error: unknown) => (error as { ended?: unknown } | null)?.ended instanceof Promise ? (error as { ended: Promise<unknown> }).ended : undefined));
      const { version, ended } = await attempt;
      return { version, ...(ended ? { ended } : {}) };
    },
  };
}
