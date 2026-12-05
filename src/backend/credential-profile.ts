/**
 * Running one fleet against more than one subscription of the same backend.
 *
 * Every CLI backend keeps its login in one place on disk, and every instance
 * shares it — so the whole fleet is one account. A `credential_profile` gives a
 * named, separate copy of that place: instances with the same profile share a
 * login, instances with different profiles have different ones, and instances
 * with no profile keep using exactly what they use today.
 *
 * The mechanism is backend-agnostic by construction. What differs per backend
 * is one record: the environment variable that relocates the credential home,
 * where inside it the store sits, and which entries may be shared back. Adding
 * Codex or Claude later is a new entry in `CREDENTIAL_HOMES`, not a new design.
 *
 * Two rules the layout has to respect, both learned the hard way:
 *
 * - **The store itself is never a symlink.** SQLite resolves a symlinked
 *   database to its target and writes its journal beside the target, so a
 *   linked store is not isolated at all — it is the shared store with extra
 *   steps. The Codex backend carries the same warning for the same reason.
 * - **Sharing is an allow list, not an exclusion list.** Codex shares
 *   everything except its config because its home is small and well understood.
 *   A credential home is neither: this one holds an 8 GB runtime cache next to
 *   the login, a refresh lock, and a runtime socket directory. An entry nobody
 *   has classified stays private, which costs disk and never leaks a session.
 */
import { constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { hostFacts, hostIds } from "../cli-registry.js";
import { managedClaudeUsable } from "../claude-credential-launch.js";
import { antigravityStoreHasLogin } from "../antigravity-store.js";
import { kiroStoreHasLogin } from "./kiro-auth-store.js";

/** Profile names become a directory; keep them boring. */
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Whether `name` is a profile name a profile directory can have (#2236: listing the profiles on the host). */
export const isCredentialProfileName = (name: string): boolean => PROFILE_NAME.test(name);
/** The shared-login selector is reserved even on case-insensitive filesystems. */
export const isSharedCredentialProfile = (value: unknown): boolean =>
  typeof value === "string" && value.trim().toLowerCase() === "default";

/**
 * The two shapes a credential home comes in.
 *
 * `relocate-home` moves the backend's whole home with an environment variable
 * and links the shareable parts back. `redirect-files` leaves the home exactly
 * where the backend already has it and swaps a named file or two for the
 * profile's copy — which is the only option when something else already owns
 * that backend's home variable, and the cheapest one when the login is a single
 * file rather than a store entangled with everything else.
 *
 * `launch-argument` (AGEND-119, Antigravity) has no variable at all: the CLI is
 * handed the account's folder as an argument (`agy --app_data_dir <folder>`) and
 * keeps its sign-in in one file there. Its keyring is the same for every folder,
 * so every launch also carries the registry's `pin` (variables that make it keep
 * the sign-in in that file); see `credentialProfileLaunch`.
 */
export type CredentialHomeKind = "relocate-home" | "redirect-files" | "launch-argument";

export interface CredentialHomeSpec {
  kind: CredentialHomeKind;
  /**
   * The variable that moves the credential home, prepended at launch.
   *
   * Only meaningful for `relocate-home`. A `redirect-files` backend names the
   * variable it already uses, for the login command it prints, and nothing
   * prepends it.
   */
  env: string;
  /** The shared home this backend uses when the variable is unset. */
  sharedRoot(): string;
  /**
   * Where under the root the backend's own files live. `XDG_DATA_HOME` points
   * at a directory of many programs' data, so kiro's store is one level down;
   * a backend whose variable points straight at its own home leaves this "".
   */
  storeSubdir: string;
  /**
   * Entries that must be real files in the profile. Everything the login is
   * made of, plus anything the store cannot be separated from.
   */
  isolate: readonly string[];
  /**
   * Entries linked back to the shared home when they exist there. Only
   * content-addressed runtimes and caches belong here — things that are
   * expensive to duplicate and carry no identity.
   */
  share: readonly string[];
  /**
   * Private entries a new profile starts as a copy of, when the shared home has them and the profile does not yet
   * (#1699: claude's settings.json — the user's permissions, hooks, env and which plugins are enabled). Copied once;
   * from then on the profile's own, so `/model` in one profile never reaches another. Each must also be in `isolate`.
   */
  seed?: readonly string[];
  /**
   * `redirect-files` only: the files the profile owns, relative to the home the
   * backend is already using.
   *
   * Everything not named here keeps coming from wherever it came from before,
   * which is the point: for a backend whose login is one file, swapping that
   * file is the entire mechanism and nothing else has to move.
   */
  files: readonly string[];
  /**
   * Whether this store holds a login, given its store directory.
   *
   * A profile nobody has logged into is not an empty session — the CLI stops at
   * an interactive sign-in prompt and waits there, so an agent pointed at one
   * never starts. A backend that cannot answer this omits it, and the switch is
   * allowed rather than blocked on a check that does not exist. `null`: the store
   * is there but cannot be read, so it can say neither (#1699) — the same as no
   * check, never "signed out".
   */
  hasLogin?: (storeHome: string) => boolean | null;
  /** The subcommand that logs a store in, for telling the user what to run. */
  loginSubcommand: string;
  /** The CLI binary that subcommand belongs to, when it is not the backend's name (claude-code → `claude`). */
  binary?: string;
  /**
   * Whether changing profile means the conversation is gone.
   *
   * Kiro keeps its conversations in the same database as the login, so a
   * different subscription is a different set of them: true. Codex keeps its
   * login in one file beside stores that carry no account, so the conversation
   * stays put: false. This is not a policy either way — it is what each
   * backend's files force.
   */
  switchStartsFreshSession: boolean;
  /**
   * #1753: a switch can take the conversation along — the backend's transcript copied into the new profile's store
   * and resumed there (claude-code). When the copy cannot be made, `switchStartsFreshSession` is what happens instead.
   */
  switchCarriesConversation?: boolean;
}

/**
 * Kiro keeps its login in `$XDG_DATA_HOME/kiro-cli/data.sqlite3`, beside
 * several gigabytes of downloaded runtimes. Measured on a real install: `kas`
 * 8.2G, `node` 103M, `bun` 98M, `cli-checkouts` 56M — duplicating those per
 * profile is what makes the naive "just move XDG_DATA_HOME" approach expensive.
 */
const KIRO_HOME: CredentialHomeSpec = {
  kind: "relocate-home",
  env: "XDG_DATA_HOME",
  sharedRoot: () => resolve(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share")),
  storeSubdir: "kiro-cli",
  isolate: [
    "data.sqlite3",
    // The refresh lock guards this store's token refresh; a shared lock would
    // serialise two unrelated logins against each other.
    ".refresh.lock",
    // Per-login runtime sockets.
    "run",
  ],
  share: [
    "kas", "kas.sha256",
    "node", "node.sha256",
    "bun", "bun.sha256",
    "cli-checkouts",
  ],
  files: [],
  hasLogin: kiroStoreHasLogin,
  loginSubcommand: "login",
  switchStartsFreshSession: true,
};

/**
 * Codex keeps its identity in one plain file and nothing else.
 *
 * Verified read-only against a real `~/.codex` (2026-09-21): `auth.json` holds
 * the whole login, and every conversation store — `sessions/` rollout JSONL
 * plus the thread/state/memory/goal databases — is keyed by thread and project
 * with no account column anywhere. So swapping that one file swaps the account
 * and leaves the conversation where it is, which is the opposite of kiro and
 * for the opposite reason: not a policy, just the file layout.
 *
 * It is `redirect-files` rather than `relocate-home` because `CODEX_HOME` is
 * already taken. Every instance gets its own codex home so its `config.toml`
 * (which carries AgEnD's MCP wiring) is private, and that home links almost
 * everything back to the shared one. A profile changes where exactly one of
 * those links points.
 */
const CODEX_HOME: CredentialHomeSpec = {
  kind: "redirect-files",
  env: "CODEX_HOME",
  sharedRoot: () => resolve(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex")),
  storeSubdir: "",
  isolate: ["auth.json"],
  share: [],
  files: ["auth.json"],
  hasLogin: codexStoreHasLogin,
  loginSubcommand: "login",
  switchStartsFreshSession: false,
};

/**
 * A codex login is `auth.json` with a token in it.
 *
 * Read for shape only — never a value, and never rewritten. An API-key-only
 * file counts: codex will run with it, and whether it can report usage is a
 * different question from whether the agent can start.
 */
function codexStoreHasLogin(storeHome: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(storeHome, "auth.json"), "utf8")) as {
      tokens?: { access_token?: unknown };
      OPENAI_API_KEY?: unknown;
    };
    return typeof parsed.tokens?.access_token === "string" && parsed.tokens.access_token.length > 0
      || typeof parsed.OPENAI_API_KEY === "string" && parsed.OPENAI_API_KEY.length > 0;
  } catch {
    return false;
  }
}

/**
 * Claude Code keeps its whole state under one directory that `CLAUDE_CONFIG_DIR` moves (#1699, claude 2.1.296, binary
 * plus a live TUI on Linux and macOS against a mock API): the login (`.credentials.json`, or on macOS the Keychain item
 * `Claude Code-credentials-<sha256(dir)[0..8]>` — keyed by the directory, so two profiles never overwrite each other),
 * the global config `.claude.json` (account, onboarding, per-project trust), and every conversation under `projects/`.
 * Nothing goes to `~/.claude` or `~/.claude.json` while it is set.
 *
 * Only a NAMED profile sets it. Unset is the user's existing login: on macOS the Keychain item has no suffix then, and
 * setting the variable at all — even to `~/.claude` — would look up a different item and the login would seem gone.
 *
 * The user's own instructions, agents, commands, skills, output styles and plugins are linked back; everything that is
 * an account, a conversation or a setting `/model` writes stays private. `settings.json` starts as a copy of the
 * user's (permissions, hooks, env, which plugins are enabled) and is the profile's own from then on. A different profile is a different
 * `projects/`, so a switch finds no conversation there (verified: `--resume <id>` and `--continue` find nothing) — unless
 * it is copied over, which is what a switch does (#1753, claude-carry.ts): copied, it resumes; when it cannot be, fresh.
 */
const CLAUDE_HOME: CredentialHomeSpec = {
  kind: "relocate-home",
  env: "CLAUDE_CONFIG_DIR",
  sharedRoot: () => resolve(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude")),
  storeSubdir: "",
  isolate: [
    ".credentials.json", ".claude.json", "settings.json", "settings.local.json",
    "projects", "sessions", "history.jsonl", "backups", "todos", "shell-snapshots", "statsig", "ide", "session-env", "file-history",
  ],
  share: ["CLAUDE.md", "agents", "commands", "skills", "output-styles", "plugins"],
  seed: ["settings.json"],
  files: [],
  hasLogin: claudeStoreHasLogin,
  loginSubcommand: "auth login",
  binary: "claude",
  switchStartsFreshSession: true,
  switchCarriesConversation: true,
};

/**
 * A Claude Code login in a config dir: an OAuth token in `.credentials.json` (Linux), or the account claude records in
 * `.claude.json` when it signs in (every platform — on macOS the token itself is in the Keychain, which this never
 * reads). Shape only, never a value. Neither file there: signed out. A file there that cannot be read or parsed, and
 * no proof in the other: null — unknown, never "signed out" (#1699).
 */
export function claudeStoreHasLogin(storeHome: string): boolean | null {
  // M-2825: a login in .credentials.json that is over is no login, whatever .claude.json still names (the second-account case).
  if (claudeStoreEnded(storeHome)) return false;
  let unreadable = false;
  const read = (name: string): Record<string, any> | null => {
    try {
      const value: unknown = JSON.parse(readFileSync(join(storeHome, name), "utf8"));
      if (value && typeof value === "object") return value as Record<string, any>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    }
    unreadable = true;
    return null;
  };
  const token = read(".credentials.json")?.claudeAiOauth?.accessToken;
  if (typeof token === "string" && token.length > 0) return true;
  const account = read(".claude.json")?.oauthAccount?.accountUuid;
  if (typeof account === "string" && account.length > 0) return true;
  return unreadable ? null : false;
}

/**
 * M-2825: the Claude login in this config dir's `.credentials.json` is shown to be over — the CLI blanked it after a refused
 * refresh (`invalid_grant`: `expiresAt` 0, both tokens empty — while `claude auth status` still says loggedIn). Read from
 * the file only: emptiness, never a token's value. No file, or no login in it (macOS keeps the token in the Keychain): false.
 *
 * M-2932 (the owner, alpha.14: a working login was flagged 「需要重新連接」): the stored `refreshTokenExpiresAt` is NOT
 * evidence. Claude Code merges a refresh as min(old, new), so the date stays the first sign-in's end while the server keeps
 * accepting the rotated refresh token, and Claude Code itself ignores it once a refresh landed past it. A past date with a
 * login in the file says nothing; a login that really stopped shows up when its refresh is refused (the blank above).
 */
export function claudeStoreEnded(storeHome: string, _now: number = Date.now()): boolean {
  let o: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(readFileSync(join(storeHome, ".credentials.json"), "utf8"));
    const c = v && typeof v === "object" ? (v as Record<string, unknown>).claudeAiOauth : null;
    o = c && typeof c === "object" ? c as Record<string, unknown> : null;
  } catch { return false; }
  if (!o) return false;
  if (o.expiresAt === 0) return true;
  const empty = (x: unknown) => typeof x !== "string" || x.length === 0;
  return empty(o.accessToken) && empty(o.refreshToken);
}

/**
 * Antigravity (AGEND-119): the sign-in is one file, `antigravity-oauth-token`, in agy's app-data folder — `~/.gemini/antigravity-cli` for the default sign-in, and for a named account its own folder
 * under AgEnD's `credential-profiles`, which agy is handed as `--app_data_dir <path relative to ~/.gemini>` (a `..` path is accepted; an absolute one is refused by agy). Nothing is linked back: the
 * conversations, the brain and the cache that sit beside the token are the account's own, and `~/.gemini/config` (the MCP launcher AgEnD writes) stays shared because it is not in the folder.
 * Which store holds the login is agy's choice at start (the keyring, or the file), and the keyring is not per folder: the registry's `pin` is what keeps a named account in its file.
 */
const ANTIGRAVITY_HOME: CredentialHomeSpec = {
  kind: "launch-argument",
  env: "",
  sharedRoot: () => resolve(process.env.GEMINI_HOME?.trim() || join(homedir(), ".gemini"), "antigravity-cli"),
  storeSubdir: "",
  isolate: [],
  share: [],
  files: ["antigravity-oauth-token"],
  // No `seed`: nothing is copied from the default account's folder, ever (upstream #3330). A new account's first-run files are GENERATED by the agent's launch (backend/antigravity.ts `seedFirstRun`).
  hasLogin: antigravityStoreHasLogin,
  loginSubcommand: "acp --login",
  binary: "agy",
  switchStartsFreshSession: true,
};

/** Backends that can hold more than one login. */
export const CREDENTIAL_HOMES: Readonly<Record<string, CredentialHomeSpec>> = {
  "kiro-cli": KIRO_HOME,
  "codex": CODEX_HOME,
  "claude-code": CLAUDE_HOME,
  "antigravity": ANTIGRAVITY_HOME,
};

/**
 * Backends whose credential profile can be signed in from chat — `/login <backend> <profile>` runs the backend's own
 * login in the browser terminal with the profile's variable (#1699 part 2). Only those whose login TUI was checked
 * under a relocated home; the others' profiles are signed in on the host with credentialProfileLoginCommand.
 * #3212 PR 4: Codex and Kiro use the same profile environment for login as for launch: CODEX_HOME and XDG_DATA_HOME.
 * Relocated-home evidence and its scope are recorded on #3212 / #3307; the registry owns named-login admission.
 */
export const CHAT_PROFILE_LOGIN_BACKENDS: ReadonlySet<string> = new Set(hostIds("dashboardSignIn").filter(id => hostFacts(id, "dashboardSignIn")!.named));

export function credentialHomeSpec(backendName: string): CredentialHomeSpec | null {
  return CREDENTIAL_HOMES[backendName] ?? null;
}

/**
 * The profile a backend was asked for, or null for "behave exactly as before".
 *
 * Null is the whole backward-compatibility story: no profile means no variable
 * is prepended and no directory is created, so an instance that does not opt in
 * cannot be affected by this feature at all.
 */
export function resolveCredentialProfile(backendOptions: Record<string, unknown> | undefined): string | null {
  const raw = backendOptions?.credential_profile;
  if (raw === undefined || raw === null || raw === "" || isSharedCredentialProfile(raw)) return null;
  const name = String(raw).trim();
  if (!PROFILE_NAME.test(name)) {
    throw new Error(`credential_profile must match ${PROFILE_NAME} (got ${JSON.stringify(name)})`);
  }
  return name;
}

/**
 * Where a profile lives: under the fleet's data directory, not an instance's.
 *
 * A subscription is shared by however many agents the user points at it, so the
 * directory belongs to the fleet. Putting it under an instance would make
 * "these three agents use the work account" impossible to express.
 */
export function credentialProfileHome(dataDir: string, backendName: string, profile: string): string {
  // Absolute and normalised (#1699): claude names its macOS Keychain item after this exact string, so every writer and
  // reader of a profile must spell it the same way — no relative AGEND_HOME, no trailing slash.
  return resolve(dataDir, "credential-profiles", backendName, profile);
}

/**
 * The credential profile's store an instance's CLI writes to, if any (#1007).
 *
 * Same resolution the daemon's transcript factory uses: the conversation
 * lives in the same file as the login, so a profiled instance's transcript
 * is in its own store, not the shared one. A malformed name resolves to
 * undefined here — a reader must not fail over a name the writer refuses.
 */
export function credentialStoreHomeForInstance(
  dataDir: string,
  backendName: string,
  backendOptions: Record<string, unknown> | undefined,
): string | undefined {
  let profile: string | null;
  try {
    profile = resolveCredentialProfile(backendOptions);
  } catch {
    return undefined;
  }
  if (!profile) return undefined;
  return credentialProfileStoreHome(dataDir, backendName, profile);
}

/**
 * Create the profile home and link the shareable parts back.
 *
 * Idempotent: it only ever adds links that are missing, and never replaces
 * anything that already exists in the profile — a real directory there is
 * someone's data, and this is not the code that decides to delete it.
 */
export function prepareCredentialProfileHome(spec: CredentialHomeSpec, profileHome: string): void {
  if (isSharedCredentialProfile(basename(profileHome))) throw new Error("The default credential profile uses the shared login");
  if (spec.kind === "redirect-files" || spec.kind === "launch-argument") {
    prepareRedirectedFiles(spec, profileHome);
    return;
  }
  const profileStore = spec.storeSubdir ? join(profileHome, spec.storeSubdir) : profileHome;
  const sharedStore = spec.storeSubdir ? join(spec.sharedRoot(), spec.storeSubdir) : spec.sharedRoot();

  // The same trap one level up: if the profile directory — or the store
  // directory inside it — is itself a link to the shared home, every file below
  // is the shared login. `mkdir -p` follows the link and succeeds, and the
  // store is a real file at the far end, so nothing else here would notice.
  // Refuse rather than launch: starting would quietly bill the wrong account.
  for (const level of new Set([profileHome, profileStore])) {
    try {
      if (!lstatSync(level).isSymbolicLink()) continue;
    } catch {
      continue; // absent; mkdir will create it
    }
    throw new Error(
      `credential profile path is a symlink, so it is not isolated: ${level}. Remove the link and let AgEnD create a real directory.`,
    );
  }

  mkdirSync(profileStore, { recursive: true, mode: 0o700 });

  // A link where a private entry belongs means this profile is not isolated at
  // all — it is the shared login wearing a different path. Remove the link and
  // let the backend create its own; never touch a real file, which is somebody's
  // actual login.
  for (const name of spec.isolate) {
    const target = join(profileStore, name);
    try {
      if (!lstatSync(target).isSymbolicLink()) continue;
      unlinkSync(target);
      console.warn(`[agend] removed a shared link where ${name} must be private: ${target}`);
    } catch {
      // Absent, or removed by a concurrent start. Either way there is no link.
    }
  }

  for (const name of spec.seed ?? []) {
    if (!spec.isolate.includes(name)) continue;
    const source = join(sharedStore, name);
    try {
      if (!statSync(source).isFile()) continue;
      // EXCL: a profile that already has its own (a later start, or a concurrent one) is never overwritten.
      copyFileSync(source, join(profileStore, name), fsConstants.COPYFILE_EXCL);
    } catch {
      // Absent in the shared home, or already in the profile: nothing to start from, or nothing to do.
    }
  }

  for (const name of spec.share) {
    // Isolation wins over sharing, so a name in both lists is never linked.
    if (spec.isolate.includes(name)) continue;
    const source = join(sharedStore, name);
    const target = join(profileStore, name);
    if (!existsSync(source)) continue;
    try {
      symlinkSync(source, target, lstatSync(source).isDirectory() ? "dir" : "file");
    } catch {
      // EEXIST is the ordinary case on every start after the first, and it is
      // also what protects anything already in the profile from being replaced.
      // A cache that could not be linked costs a re-download, not correctness.
    }
  }
}

/**
 * Make the directory a `redirect-files` profile owns.
 *
 * Nothing is linked *into* it: the backend's home stays where it is and the
 * files here are the originals, so the only job is to create the directory and
 * refuse the one arrangement that would silently un-isolate it.
 */
function prepareRedirectedFiles(spec: CredentialHomeSpec, profileHome: string): void {
  try {
    if (lstatSync(profileHome).isSymbolicLink()) {
      throw new Error(
        `credential profile path is a symlink, so it is not isolated: ${profileHome}. `
        + "Remove the link and let AgEnD create a real directory.",
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("not isolated")) throw err;
    // Absent; mkdir will create it.
  }
  mkdirSync(profileHome, { recursive: true, mode: 0o700 });

  // A file the profile owns must be the real thing. A link here would point
  // back at the shared login, and this profile would be that login wearing a
  // different name — the same trap as a symlinked store, one level down.
  for (const name of spec.files) {
    const target = join(profileHome, name);
    try {
      if (!lstatSync(target).isSymbolicLink()) continue;
    } catch {
      continue; // not there yet: the backend will create it on login
    }
    throw new Error(
      `${name} in ${profileHome} is a symlink, so this profile shares the login it exists to separate. Remove it and log the profile in again.`,
    );
  }
}

/**
 * The profiles a fleet is configured to use for one backend, in a stable order.
 *
 * Read from the configuration rather than from the directories on disk: the
 * config is what the fleet will actually launch, a directory can linger after a
 * profile is removed, and a profile configured but never started has no
 * directory yet. Instances sharing a profile name collapse into one entry,
 * because they share one login and one quota.
 */
export function listConfiguredProfiles(
  config: { instances?: Record<string, { backend?: string; backend_options?: Record<string, Record<string, unknown>> }>; defaults?: { backend?: string; backend_options?: Record<string, Record<string, unknown>> } } | null,
  backendName: string,
): string[] {
  const found = new Set<string>();
  const collect = (options: Record<string, Record<string, unknown>> | undefined) => {
    try {
      const profile = resolveCredentialProfile(options?.[backendName]);
      if (profile) found.add(profile);
    } catch {
      // A malformed name is rejected where it is written; usage must not throw
      // because a config it only reads has something wrong in it.
    }
  };
  collect(config?.defaults?.backend_options);
  for (const instance of Object.values(config?.instances ?? {})) {
    collect(instance.backend_options);
  }
  return [...found].sort();
}

/**
 * The directory the backend's own files sit in, for one profile.
 *
 * One level below the profile home whenever the relocating variable points at a
 * directory of many programs' data — `XDG_DATA_HOME/kiro-cli`, not
 * `XDG_DATA_HOME`. Everything that reads a profile's store (the usage panel,
 * the transcript reader, the login check) must agree on this path, so it is
 * computed here rather than reassembled at each call site.
 */
export function credentialProfileStoreHome(dataDir: string, backendName: string, profile: string): string {
  const spec = credentialHomeSpec(backendName);
  const home = credentialProfileHome(dataDir, backendName, profile);
  return spec?.storeSubdir ? join(home, spec.storeSubdir) : home;
}

/**
 * Whether a profile can be started, and what to run if it cannot.
 *
 * `unknown` is not a failure: a backend with no login probe, or a profile on a
 * backend that has no credential home at all, is simply not something this can
 * speak about, and a caller must not treat silence as a refusal.
 */
export type CredentialProfileLogin =
  | { readonly state: "logged-in" }
  | { readonly state: "signed-out"; readonly loginCommand: string }
  | { readonly state: "unknown" };

/**
 * What a run of a backend's CLI needs to act on a profile's login: its environment, and arguments to put right after the binary (`agy --app_data_dir <folder> models`). The same variable, path and
 * argument its launch uses, so a token-free probe, a sign-in and a logout read and write exactly what the agent's CLI does. Null for a backend without profiles.
 *  - `relocate-home` / `redirect-files`: `{ [env]: <profile folder> }`, no arguments.
 *  - `launch-argument`: the registry's `pin` as the environment, and the folder as an argument relative to the CLI's own home (agy refuses an absolute one).
 */
export function credentialProfileLaunch(dataDir: string, backendName: string, profile: string): { env: Record<string, string>; args: string[] } | null {
  const spec = credentialHomeSpec(backendName);
  if (!spec || isSharedCredentialProfile(profile)) return null;
  return credentialProfileLaunchAt(backendName, credentialProfileHome(dataDir, backendName, profile));
}

/** `credentialProfileLaunch` for a folder that is not an account's (the isolation probe's scratch folder): the same variables and argument, pointed at `folder`. */
export function credentialProfileLaunchAt(backendName: string, folder: string): { env: Record<string, string>; args: string[] } | null {
  const spec = credentialHomeSpec(backendName);
  if (!spec) return null;
  if (spec.kind === "launch-argument") {
    const facts = hostFacts(backendName, "namedAccounts");
    if (!facts || facts.home !== "launch-argument") return null;
    return { env: { ...facts.pin }, args: [facts.arg, relativeToCliHome(folder)] };
  }
  return { env: { [spec.env]: folder }, args: [] };
}

/** A path the way agy wants it: relative to `~/.gemini` (where it resolves `--app_data_dir`), with `..` where the account's folder is outside it. */
function relativeToCliHome(folder: string): string {
  return relative(resolve(homedir(), ".gemini"), folder);
}

export function credentialProfileEnv(dataDir: string, backendName: string, profile: string): Record<string, string> | null {
  return credentialProfileLaunch(dataDir, backendName, profile)?.env ?? null;
}

/** Arguments a run of the backend's CLI on this profile is given right after its binary (empty for a backend that moves its home with a variable). */
export function credentialProfileArgs(dataDir: string, backendName: string, profile: string): string[] {
  return credentialProfileLaunch(dataDir, backendName, profile)?.args ?? [];
}

/** The whole shell line that signs a profile in, for a person to run on the host. Null for a backend without profiles. */
export function credentialProfileLoginCommand(dataDir: string, backendName: string, profile: string): string | null {
  const launch = credentialProfileLaunch(dataDir, backendName, profile), spec = credentialHomeSpec(backendName);
  if (!launch || !spec) return null;
  const env = Object.entries(launch.env).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(" ");
  const binary = spec.binary ?? backendName;
  return [env, binary, ...launch.args.map(arg => JSON.stringify(arg)), spec.loginSubcommand].filter(part => part !== "").join(" ");
}

export function credentialProfileLogin(
  dataDir: string,
  backendName: string,
  profile: string,
): CredentialProfileLogin {
  if (isSharedCredentialProfile(profile)) return { state: "unknown" };
  const spec = credentialHomeSpec(backendName);
  if (!spec?.hasLogin) return { state: "unknown" };
  const storeHome = credentialProfileStoreHome(dataDir, backendName, profile);
  const login = spec.hasLogin(storeHome);
  if (login === null) return { state: "unknown" };
  if (login) return { state: "logged-in" };
  return {
    state: "signed-out",
    // The whole command, not a description of one: this is read by an agent
    // relaying it to a person who has to run it, and a paraphrase of a shell
    // line is how a person ends up logging the wrong profile in.
    loginCommand: credentialProfileLoginCommand(dataDir, backendName, profile)!,
  };
}

/**
 * M-4082: the login a switch or a picker should go by — the CLI's own login, or for claude-code a saved managed
 * credential (setup-token or API key, not one that last failed) the launcher would start on even when the CLI's login file is ended.
 */
export function credentialProfileSignIn(dataDir: string, backendName: string, profile: string): CredentialProfileLogin {
  const login = credentialProfileLogin(dataDir, backendName, profile);
  if (login.state === "signed-out" && backendName === "claude-code" && managedClaudeUsable(dataDir, profile)) return { state: "logged-in" };
  return login;
}

/**
 * Does switching this backend's profile cost the conversation?
 *
 * Unknown backends answer yes. Assuming a conversation survives when nobody has
 * checked is how an agent ends up resuming into a store that does not have it;
 * assuming it is lost only costs a handover message nobody needed.
 */
export function credentialSwitchStartsFresh(backendName: string): boolean {
  return credentialHomeSpec(backendName)?.switchStartsFreshSession ?? true;
}

/**
 * The one "is this profile signed out?" check Settings and New agent share (#3212): the login command to show when it is
 * certainly signed out, null when it is signed in OR cannot be told (a backend with no probe, a probe that throws) —
 * silence is never a refusal.
 */
export function signedOutCredentialProfile(dataDir: string, backendName: string, profile: string): { readonly loginCommand: string } | null {
  try {
    const login = credentialProfileSignIn(dataDir, backendName, profile);
    return login.state === "signed-out" ? { loginCommand: login.loginCommand } : null;
  } catch { return null; }
}

/** #1753: does a profile switch on this backend copy the conversation into the new profile and resume it there? */
export function credentialSwitchCarriesConversation(backendName: string): boolean {
  return credentialHomeSpec(backendName)?.switchCarriesConversation === true;
}

/** The profile one instance runs under, or null for the shared login. */
export function instanceCredentialProfile(
  instance: { backend_options?: Record<string, Record<string, unknown>> } | undefined,
  defaults: { backend_options?: Record<string, Record<string, unknown>> } | undefined,
  backendName: string,
): string | null {
  for (const options of [instance?.backend_options, defaults?.backend_options]) {
    const selected = options?.[backendName];
    if (isSharedCredentialProfile(selected?.credential_profile)) return null;
    try {
      const profile = resolveCredentialProfile(selected);
      if (profile) return profile;
    } catch { /* reported by the validator, not here */ }
  }
  return null;
}

/** Entries that are real (not links) in a prepared profile — for tests and doctor. */
export function profilePrivateEntries(spec: CredentialHomeSpec, profileHome: string): string[] {
  const profileStore = spec.storeSubdir ? join(profileHome, spec.storeSubdir) : profileHome;
  let names: string[];
  try { names = readdirSync(profileStore); } catch { return []; }
  return names.filter(name => {
    try { return !lstatSync(join(profileStore, name)).isSymbolicLink(); } catch { return false; }
  }).sort();
}
