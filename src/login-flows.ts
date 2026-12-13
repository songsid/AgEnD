/**
 * Per-backend remote login flows for `/login`.
 *
 * Every command, menu label, prompt, and success string here was verified
 * against the installed CLI (`--help` output or strings extracted from the
 * release binary) rather than written from memory:
 *   - codex:  `codex login --device-auth`, success "Successfully logged in".
 *             The flag is KEPT on purpose (live-verified codex 0.153.4,
 *             headless): plain `codex login` starts a callback server on the
 *             HOST's localhost:1455 and waits for a browser redirect the
 *             admin's browser can never deliver; codex itself prints "On a
 *             remote or headless machine? Use `codex login --device-auth`".
 *             The flag is hidden from `--help` but still accepted.
 *   - grok:   `grok login` — plain login already IS device-code on grok 1.0.5
 *             (identical output to `--device-auth`), success "Login successful!".
 *             grok 1.0.46 (live-verified headless, #1137): "open this URL in
 *             your browser: https://accounts.x.ai/oauth2/device?user_code=…",
 *             "Confirm this code in your browser:" + the code on its own line,
 *             then only "Waiting for authorization..." — nothing to type, so it
 *             is a device-auth flow (URL + code to chat, no terminal). Its
 *             success line is now "Signed in as …" ("Login successful!" is gone
 *             from the binary).
 *   - kiro:   `kiro-cli login` (plain, per user request): shows the four-way
 *             selector incl. "Your Organization"; Identity Center is device-code
 *             regardless of `--use-device-flow` (live-verified 2.21.1). The
 *             arrow-key menu "Select login method" with exactly the four
 *             options below; Identity Center then asks "Enter Start URL" /
 *             "Enter Region"; success "Logged in successfully"/"Logged in with"
 *   - claude: `claude auth login`, paste-back prompt "Paste code here if
 *             prompted", success "Login successful"/"Logged in as"
 *   - agy:    no login subcommand — starting the TUI shows the device URL and
 *             code, and the main screen (ready markers) means auth completed.
 *
 * The login session runs in a dedicated tmux window, never in an instance
 * pane, so instance delivery, pane-state detection, and progress monitors are
 * untouched by design.
 */

import { codexHostSelection } from "./codex-host-selection.js";
import { claudeLoginScreenActive } from "./backend/claude-code.js";
import { agyLoginScreenActive } from "./backend/antigravity.js";
import { identityOf, parseClaudeAuthStatus, type AccountIdentity } from "./claude-auth-status.js";
import { hostFacts, hostIds, type HostCliWith } from "./cli-registry.js";
import { readAntigravityIdentity, readAntigravityIdentityIn } from "./antigravity-identity.js";

export interface AuthCheck {
  /** argv of a cheap, LLM-token-free status probe (5s timeout). */
  argv: string[];
  /**
   * Exit 0 alone is not proof for every CLI: `claude auth status` exits 0
   * either way and reports {"loggedIn": true|false} — verified live.
   */
  validPattern?: RegExp;
  /**
   * A reader that decides from the output instead of a pattern. `claude auth status` is read by the one shared parser
   * (claude-auth-status.ts), the same one the Windows Runtime and the sign-in list use, so they cannot drift.
   */
  valid?: (output: string) => boolean;
  /**
   * Only for `checkAuthSignedOut` (the isolation proof): what the CLI SAYS when it is signed out. A non-zero exit that does not say so (offline, a refused flag, a broken binary) is not
   * "signed out". Antigravity: `agy models` exits 1 with "Please sign in to view available models".
   */
  signedOutPattern?: RegExp;
}

export interface LoginFlow {
  /** AgEnD backend id this flow signs in. */
  backend: string;
  /** Shell command started inside the dedicated login window. */
  command: string;
  /**
   * The verdict line's marker (unattended-install.ts installExitMarker), when the command prints one: the exit code is
   * read from `<marker><code>` when tmux has none (its SIGCHLD missed), and the line is never shown.
   */
  exitMarker?: string;
  /** Pre-check run before starting a session; valid auth asks for confirmation. */
  authCheck?: AuthCheck;
  /**
   * The CLI's own logged-out startup screen (binary-verified strings). Matched
   * only during the spawn/startup dialog phase — a CLI sitting here is an auth
   * incident, not a crash and not an MCP failure.
   */
  loginScreenPattern?: RegExp;
  /**
   * Structural check for the logged-out screen, used INSTEAD of the bare
   * `loginScreenPattern.test` when present. Needed where the pattern's wording
   * can also sit in a resumed transcript (a conversation about the login menu):
   * the predicate anchors on the live bottom of the pane.
   */
  loginScreenActive?: (pane: string) => boolean;
  /**
   * Evaluate the login screen BEFORE the ready pattern during the startup scan.
   * Claude's login menu and OAuth prompt carry the `❯` selector that its ready
   * pattern matches, so checked after ready (the default) the screen was
   * declared ready and the check never ran. Opt-in: other backends' patterns
   * are loose substrings that a resumed transcript could contain.
   */
  loginScreenBeforeReady?: true;
  /** Overrides the generic first-URL capture when the CLI prints several URLs. */
  urlPattern?: RegExp;
  /** One-time user code displayed next to the URL, when the CLI prints one. */
  codePattern?: RegExp;
  /** Present the provider URL + code together, without an AgEnD browser terminal. */
  deviceAuth?: true;
  /** Pane content that proves the CLI finished signing in. */
  successPattern: RegExp;
  /** Hard cap for the whole login session. */
  timeoutMs: number;
  /**
   * Deterministic shell command run in the same window right before `command`
   * (`pre; command`). `token-present`: only when the auth pre-check said the
   * CLI still holds a token and the admin confirmed a re-login — kiro refuses
   * `login` outright while any token record exists (live-verified 2.21.1).
   */
  preCommand?: { command: string; when: "always" | "token-present" };
  /** Known failure strings in the dead pane → human wording + suggested next step (web mode). */
  failures?: Array<{ pattern: RegExp; message: string; suggest?: "relogin" | "check-args" | "retry" }>;
  /**
   * Explicit allowlist for the web terminal (design §2.3/§3): set only after a
   * human reviewed that this CLI's login TUI offers no shell escape. A flow
   * without it never gets a browser terminal — the scope guarantee "one
   * command, no shell" depends on it.
   */
  noShellEscape?: true;
  /**
   * This flow may be offered over a public tunnel (web_terminal.tunnel.allow_public) — an
   * ADDITIONAL review on top of `noShellEscape`: the link then reaches the internet instead of
   * this machine, so it is opt-in per flow and only for CLIs whose login terminal was checked
   * to put nothing sensitive on screen beyond the sign-in itself.
   */
  tunnelOk?: true;
  /**
   * Remote /login is declined outright for this backend (every mode), with a
   * user-facing reason. Kept in LOGIN_FLOWS only for authCheck /
   * loginScreenPattern, which the daemon still uses.
   */
  remoteLogin?: "unsupported";
}

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Cheap auth probes for backends that do not have an AgEnD-managed /login
 * flow. OpenCode exits 0 even with zero credentials, so its output marker is
 * required in addition to the exit status (live-verified with OpenCode 1.18.20).
 */
export const BACKEND_AUTH_CHECKS: Readonly<Record<string, AuthCheck>> = {
  opencode: {
    argv: ["opencode", "auth", "list"],
    validPattern: /(?:^|\D)[1-9]\d*\s+credentials?\b/i,
  },
};

/**
 * Generic https matcher. Login panes are captured with wrapped lines joined
 * (`capture-pane -J`), so a long OAuth URL arrives as one logical line.
 */
const GENERIC_URL = /https:\/\/[^\s"'<>\])]+/;

/**
 * A device code standing on its own line (live-verified codex 0.149 output:
 * "Enter this one-time code (expires in 15 minutes)\n   677A-4BGJ6").
 */
const STANDALONE_DEVICE_CODE = /^\s*([A-Z0-9]{4,10}-[A-Z0-9]{4,10})\s*$/m;

/**
 * The sign-in screen kiro-cli falls back to ON ITS OWN once a stored token has
 * expired (kiro-cli 2.14.2), as opposed to the menu `kiro-cli login` opens.
 *
 * This matches a LIVE screen, not the words anywhere on the pane. Both lines
 * must be complete rows, close together, and nothing but blank space may follow
 * the "Press enter …" instruction — because while that screen is up, waiting
 * for the key, it is the last thing drawn.
 *
 * Requiring the two phrases somewhere within 200 characters was not enough:
 * this fleet maintains AgEnD, so the whole screen gets pasted into ordinary
 * conversation while people discuss this very bug, and a quoted copy followed
 * by prose matched exactly like the real thing. That is not a harmless false
 * positive — the startup scanner sets authFailureUnresolved on a hit, which
 * suppresses hang notifications and holds MCP auto-restart, and nothing clears
 * it when the auth probe later says the credentials are fine.
 *
 * The welcome line is matched without the product name because that is all the
 * binary contains (", let's get you signed in!" — the name is filled in at
 * runtime). No `^`/`$` and no reliance on flags: the same source is reused in a
 * pattern compiled with different flags, and this must mean the same thing in
 * both.
 *
 * Exported because the same screen has to be recognised from two places at two
 * different moments — the startup scan (via loginScreenPattern below) and the
 * runtime output monitor (via kiro's auth error pattern) — and two copies of
 * this would drift.
 */
export const KIRO_EXPIRED_LOGIN_SCREEN =
  /(?:^|\n)[^\n]*, let's get you signed in![ \t]*\n(?:[^\n]*\n){0,8}?[ \t]*Press enter to continue to the browser or esc to cancel[ \t]*(?![\s\S]*\S)/;

/** 3.0's pre-chat login choice, captured offline; the two options must own the screen tail. */
export const KIRO_LOGIN_REQUIRED_SCREEN = /(?:^|\n)[ \t]*You are not logged in\. Login now\?[ \t]*\n[ \t]*(?:[❯›] )?Yes[ \t]*\n[ \t]*(?:[❯›] )?No[ \t]*(?![\s\S]*\S)/;

/** Either kiro sign-in screen: the deliberate login menu, or the expiry fallback. */
const KIRO_LOGIN_SCREEN = new RegExp(`Select login method|${KIRO_EXPIRED_LOGIN_SCREEN.source}|${KIRO_LOGIN_REQUIRED_SCREEN.source}`);

/**
 * #3474 (M-2716, #3471 review): both maps are looked up with words a person types (`/login <backend>`), so they have no
 * prototype — `__proto__`, `constructor` or `toString` must read as "no such backend", never an inherited property.
 */
export const LOGIN_FLOWS: Record<string, LoginFlow> = Object.assign(Object.create(null) as Record<string, LoginFlow>, {
  "codex": {
    noShellEscape: true,   // login TUI reviewed: menu/prompts/device code only, no shell
    backend: "codex",
    // Keep --device-auth: plain login needs a browser redirect to THIS host's
    // localhost:1455, which a remote admin's browser cannot deliver (see header).
    command: "codex login --device-auth",
    authCheck: { argv: ["codex", "login", "status"] },
    loginScreenPattern: /Sign in with ChatGPT/,
    deviceAuth: true,
    urlPattern: /https:\/\/auth\.openai\.com\/codex\/device(?=$|[\s"'<>\]),.])/,
    codePattern: STANDALONE_DEVICE_CODE,
    successPattern: /Successfully logged in/,
    timeoutMs: LOGIN_TIMEOUT_MS,
  },
  "grok": {
    noShellEscape: true,   // login TUI reviewed: menu/prompts/device code only, no shell
    backend: "grok",
    command: "grok login",
    authCheck: { argv: ["grok", "models"] },
    loginScreenPattern: /Run `grok login`/,
    // Device code only (#1137): the URL and code go to chat, never a terminal.
    deviceAuth: true,
    // Its pane shows one URL, the device page: the generic URL match finds it.
    // Binary template is "enter code: $CODE"; the standalone form is a fallback.
    codePattern: /\bcode[:\s]+([A-Z0-9][A-Z0-9-]{3,})|^\s*([A-Z0-9]{4,10}-[A-Z0-9]{4,10})\s*$/im,
    successPattern: /Login successful!|\bSigned in (?:as |\(user_id:)/,
    timeoutMs: LOGIN_TIMEOUT_MS,
  },
  "kiro-cli": {
    noShellEscape: true,   // login TUI reviewed: menu/prompts/device code only, no shell
    tunnelOk: true,        // the escape hatch exists for this flow: a phone can finish the browser sign-in
    backend: "kiro-cli",
    command: "kiro-cli login",
    authCheck: { argv: ["kiro-cli", "whoami", "--format", "json"] },
    // Two DIFFERENT sign-in screens, and only the first was covered:
    //
    //   "Select login method"  — the menu `kiro-cli login` opens deliberately.
    //   "…, let's get you signed in!" / "Press enter to continue to the
    //     browser or esc to cancel" — where kiro-cli DROPS BY ITSELF once the
    //     stored token expires (seen on kiro-cli 2.14.2). No ready prompt will
    //     ever appear on it, so without this the startup scan waited out its
    //     budget and the instance was reported as working, then stuck.
    //
    // Both alternatives come from the kiro-cli binary's own strings. The
    // welcome line is matched WITHOUT the product name because the binary only
    // contains ", let's get you signed in!" — the name is filled in at runtime —
    // and both of its lines are required together, so prose that happens to
    // mention one of them does not read as a live sign-in screen.
    loginScreenPattern: KIRO_LOGIN_SCREEN,
    codePattern: /Code:\s*([A-Z0-9][A-Z0-9-]{3,})/,
    // 3.0 removed the first (2.x) literal; its social/IdP messages retain the second.
    successPattern: /Logged in successfully|Logged in with |Authenticated with API key/,
    timeoutMs: LOGIN_TIMEOUT_MS,
    // kiro-cli 2.21.1 (live-verified): any stored token record — even an
    // expired one with a refresh token — makes `login` exit 1 with "Already
    // logged in"; only `logout` clears it. The saved Identity Center start
    // URL/region survive logout and pre-fill the prompts in the terminal.
    preCommand: { command: "kiro-cli logout", when: "token-present" },
    failures: [
      { pattern: /Already logged in, please logout/, message: "kiro-cli still holds a token — use Re-login (it logs out first)", suggest: "relogin" },
      { pattern: /error: dispatch failure/, message: "Identity Center rejected the request — check the Start URL and Region", suggest: "check-args" },
    ],
  },
  "claude-code": {
    noShellEscape: true,   // login TUI reviewed: menu/prompts/device code only, no shell
    // The sign-in pastes a code back into this terminal, so finishing it from a
    // phone needs the terminal reachable: the public link may front it (#1137).
    tunnelOk: true,
    backend: "claude-code",
    command: "claude auth login",
    authCheck: { argv: ["claude", "auth", "status"], valid: output => parseClaudeAuthStatus(output).loggedIn === true },
    loginScreenPattern: /Select login method:|Sign in (?:to|with) your Anthropic account|Paste code here if prompted/,
    loginScreenActive: claudeLoginScreenActive,
    loginScreenBeforeReady: true,
    successPattern: /Login successful|Logged in as/,
    timeoutMs: LOGIN_TIMEOUT_MS,
    // Live-verified (claude 2.1.289): a code that LOOKS right but the server refuses ends the command with exit 1 and
    // "Login failed: Request failed with status code 400" — which the terminal page shows as "Ended", like an
    // interruption. claude 2.1.319 says it in words instead: "Login failed: That code wasn't accepted. It may be incomplete,
    // expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code." (A malformed code only
    // prints "Invalid code…" and the prompt stays open for another try.)
    failures: [
      {
        pattern: /Login failed: Request failed with status code 400|Login failed: That code wasn't accepted/,   // two whole messages (not a grouped alternation): the upstream precheck's manifest keeps each as one literal
        message: "The sign-in code was rejected — it expired, was already used, was pasted more than once, or came from a different login attempt. Start /login again, open only the new link, and paste the code once",
        suggest: "relogin",
      },
    ],
  },
  "antigravity": {
    // Remote login is UNSUPPORTED (user decision, v2.1.5): bare `agy` is the
    // full agent CLI (tools, permission prompts, MCP) and has no isolated
    // login sub-command — "logging in" means running the whole agent, which
    // violates the web terminal's "one login command, no shell" boundary.
    // /login agy is declined outright (there is no fallback mode) until upstream
    // ships a dedicated login command. authCheck / loginScreenPattern stay for
    // the daemon's own use.
    remoteLogin: "unsupported",
    backend: "antigravity",
    command: "agy",
    authCheck: { argv: ["agy", "models"], signedOutPattern: /\bplease sign in\b/i },
    loginScreenPattern: /You are currently not signed in|not logged into Antigravity|https:\/\/\S*google\.com\/device/i,
    // The screen itself (1.0.10 and 1.3.1): the bare pattern's old wording is only in agy's log file, so a
    // logged-out agy was never reported (CLI audit, 2026-10-07).
    loginScreenActive: agyLoginScreenActive,
    codePattern: STANDALONE_DEVICE_CODE,
    // agy has no terminal success line — reaching the normal TUI ready screen
    // (same markers as the backend's ready pattern) means auth completed.
    successPattern: /\? for shortcuts|^>\s*$/m,
    timeoutMs: LOGIN_TIMEOUT_MS,
  },
} satisfies Record<string, LoginFlow>);

/**
 * Chat-command aliases accepted by `/login <backend>`: every CLI's id and the other names its spec gives it (cli-registry.ts: `host.chatLogin`). That includes
 * a CLI chat declines (`agy`) and one it can only install (`opencode`: no sign-in flow); the flow table above says which.
 */
export const LOGIN_BACKEND_ALIASES: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, Object.fromEntries(
  hostIds("chatLogin").flatMap(id => [id, ...hostFacts(id, "chatLogin")!.aliases].map(name => [name, id] as const)),
));

/**
 * Extract the authorization URL and one-time code from joined pane text.
 * Returns nulls until the CLI has printed them.
 */
export function extractLoginHint(
  pane: string,
  flow: Pick<LoginFlow, "urlPattern" | "codePattern" | "deviceAuth">,
): { url: string | null; code: string | null } {
  const urlMatch = pane.match(flow.urlPattern ?? GENERIC_URL);
  // A trailing period/comma is prose punctuation, not part of the URL.
  const url = urlMatch ? urlMatch[0].replace(/[.,]+$/, "") : null;
  const codeMatch = flow.codePattern ? pane.match(flow.codePattern) : null;
  // Alternation patterns carry several capture groups — take the one that hit.
  const code = codeMatch ? codeMatch.slice(1).find(group => group !== undefined) ?? null : null;
  // Pane output can arrive in pieces. Do not latch a device URL before its
  // code is visible, or observers that deduplicate URLs would lose the code.
  return { url: flow.deviceAuth && !code ? null : url, code };
}

export type AuthCheckResult = "valid" | "invalid" | "unknown";

export type AuthCheckRunner = (
  argv: string[],
  timeoutMs: number,
  /** Added to the fleet's environment: a credential profile's variable (#1699 follow-up). */
  env?: Record<string, string>,
) => Promise<{ code: number | null; output: string }>;

const AUTH_CHECK_TIMEOUT_MS = 5_000;

let authCheckRunnerOverride: AuthCheckRunner | null = null;
/** Test seam — replaces the real process runner (pass null to restore). */
export function setAuthCheckRunnerForTests(run: AuthCheckRunner | null): void {
  authCheckRunnerOverride = run;
}

async function runAuthCheckProcess(argv: string[], timeoutMs: number, env?: Record<string, string>, replaceEnv = false): Promise<{ code: number | null; output: string }> {
  const { execFile } = await import("./child-process.js");
  return new Promise(resolve => {
    execFile(argv[0], argv.slice(1), { timeout: timeoutMs, encoding: "utf8", ...(env ? { env: replaceEnv ? env : { ...process.env, ...env } } : {}) }, (err, stdout, stderr) => {
      const anyErr = err as (Error & { code?: number | string; killed?: boolean }) | null;
      // A timeout kill or a spawn failure (CLI missing) has no meaningful exit
      // code — that is "unknown", not "logged out".
      if (anyErr && (anyErr.killed || typeof anyErr.code !== "number")) {
        resolve({ code: null, output: `${stdout ?? ""}${stderr ?? ""}` });
        return;
      }
      resolve({ code: anyErr ? (anyErr.code as number) : 0, output: `${stdout ?? ""}${stderr ?? ""}` });
    });
  });
}

/**
 * Probe whether a backend's credentials still work, without spending LLM
 * tokens. "valid" gates the /login confirmation prompt; "invalid" and
 * "unknown" (timeout, missing binary) both proceed straight to login — an
 * uncertain check must never block a re-login the admin asked for.
 * `env`: a credential profile's variable, so the probe reads that profile's login rather than the default one.
 */
/**
 * Which account is a backend's sign-in (the default one, or a credential profile's `env`): the whole e-mail address and a plan, for Claude Code. Nothing is run for a CLI whose spec says it has no
 * identity. The output is parsed and dropped here: it is never logged or kept, and what is returned is the one address field (and a plan).
 *
 * The behaviour that backs each registry `host.identity` (cli-registry.ts), keyed by the CLI id and exhaustive over the CLIs whose spec says "yes": a CLI that gains the capability does
 * not compile until it has its reader, and tests/cli-registry-completeness.test.ts checks that the reader's `from` is the spec's `source`. `status-command`: parsed from the output of the
 * SAME status command `authCheck` runs, so no extra login and no network request is made. `token-file`: one field of the CLI's own token file, read locally (antigravity-identity.ts):
 * nothing is started and nothing leaves this machine, and nothing else of the file is read, kept or logged. What comes back is the whole address; the output (or the file's text) is dropped here.
 */
type IdentityCli = HostCliWith<"identity">;
const IDENTITY_READERS: Record<IdentityCli, { from: "status-command"; parse: (output: string) => AccountIdentity | undefined } | { from: "token-file"; read: (env?: Record<string, string>, folder?: string) => AccountIdentity | undefined }> = {
  "claude-code": { from: "status-command", parse: output => identityOf(parseClaudeAuthStatus(output)) },
  // `folder`: a named account's own folder (AGEND-119); none: the default sign-in's.
  "antigravity": { from: "token-file", read: (env, folder) => folder ? readAntigravityIdentityIn(folder) : readAntigravityIdentity({ ...process.env, ...(env ?? {}) }) },
};
/** How a CLI's identity is read (null: it has none), for the completeness test. */
export function identityReaderKind(backend: string): "status-command" | "token-file" | null { return hostFacts(backend, "identity") ? IDENTITY_READERS[backend as IdentityCli]?.from ?? null : null; }
export function authIdentitySupported(backend: string): boolean { return hostFacts(backend, "identity") !== null && !!IDENTITY_READERS[backend as IdentityCli]; }
/**
 * `profile` (AGEND-119): the launch of a NAMED account for a CLI that is told its account by an argument (credentialProfileLaunch): `args` go right after the binary, `folder` is where its sign-in is kept
 * (read for the identity of a token-file CLI). `env` alone is a variable-based profile's, as before.
 */
export interface AuthProfileLaunch { args?: readonly string[]; folder?: string }
export async function checkAuthIdentity(backend: string, env?: Record<string, string>, profile?: AuthProfileLaunch): Promise<AccountIdentity | undefined> {
  if (!authIdentitySupported(backend)) return undefined;
  const reader = IDENTITY_READERS[backend as IdentityCli];
  if (reader.from === "token-file") { try { return reader.read(env, profile?.folder); } catch { return undefined; } }
  const check = LOGIN_FLOWS[backend]?.authCheck;
  if (!check) return undefined;
  const run = authCheckRunnerOverride ?? runAuthCheckProcess;
  const argv = withProfileArgs(check.argv, profile?.args);
  try {
    const { code, output } = await (env ? run(argv, AUTH_CHECK_TIMEOUT_MS, env) : run(argv, AUTH_CHECK_TIMEOUT_MS));
    return code === 0 && (!check.valid || check.valid(output)) ? reader.parse(output) : undefined;
  } catch { return undefined; }
}
/** A command with the arguments a named account's launch adds put right after the binary (`agy models` → `agy --app_data_dir <folder> models`). */
export function withProfileArgs(argv: readonly string[], args: readonly string[] | undefined): string[] {
  const binary = argv[0] === "codex" ? codexHostSelection()?.binary : undefined;
  return binary || args?.length ? [binary ?? argv[0]!, ...(args ?? []), ...argv.slice(1)] : [...argv];
}
/**
 * The STRICT reading for the isolation proof: "invalid" (signed out) only when the CLI exited non-zero AND said it is signed out (`signedOutPattern`). Any other failure (offline, a flag the
 * CLI refused, a broken binary, a timeout) is "unknown", never "signed out": an isolation proof that any failure could pass would pass for a CLI that is not running at all.
 */
export async function checkAuthSignedOut(check: AuthCheck, env?: Record<string, string>, args?: readonly string[]): Promise<AuthCheckResult> {
  const run = authCheckRunnerOverride ?? runAuthCheckProcess;
  const argv = withProfileArgs(check.argv, args);
  try {
    const { code, output } = await (env ? run(argv, AUTH_CHECK_TIMEOUT_MS, env) : run(argv, AUTH_CHECK_TIMEOUT_MS));
    if (code === null) return "unknown";
    if (code === 0) return "valid";
    return check.signedOutPattern && check.signedOutPattern.test(output) ? "invalid" : "unknown";
  } catch { return "unknown"; }
}
export async function checkAuthStatus(check: AuthCheck, env?: Record<string, string>, args?: readonly string[], replaceEnv = false): Promise<AuthCheckResult> {
  const run: AuthCheckRunner = authCheckRunnerOverride ?? ((argv, ms, vars) => runAuthCheckProcess(argv, ms, vars, replaceEnv));
  const argv = withProfileArgs(check.argv, args);
  try {
    const { code, output } = await (env ? run(argv, AUTH_CHECK_TIMEOUT_MS, env) : run(argv, AUTH_CHECK_TIMEOUT_MS));
    if (code === null) return "unknown";
    if (code !== 0) return "invalid";
    if (check.validPattern && !check.validPattern.test(output)) return "invalid";
    if (check.valid && !check.valid(output)) return "invalid";
    return "valid";
  } catch {
    return "unknown";
  }
}
