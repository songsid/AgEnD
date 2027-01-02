/**
 * M-3770 slice 2.3 (design update-transaction §5.1): what the update's snapshot covers, and who writes what.
 *
 * - **The scope** is an exclude list: every path in the home is included except these. `classify(rel)` answers for a
 *   path relative to the home (POSIX separators).
 * - **The writer inventory** lists every name the code writes under the home or outside it, with its **phase**:
 *   `pre-commit` (fleet startup in trial mode, migrations, the update and rollback themselves) or `post-commit` (agent
 *   launch, CLI activity, ordinary operation). A test scans the code's path literals and fails when one isn't listed.
 * - **Eligibility** for the transaction's automatic rollback (§5.1 rev 8): no pre-commit writer may touch excluded user
 *   state, a path outside the home that the transaction doesn't restore itself (the unit and package preimages, §6.3),
 *   or an excluded cache that an older build would refuse rather than rebuild (`olderBuildRebuilds`). Runtime files and
 *   logs are meaningless after a restore and don't count.
 */

import { LOCAL_PANE_LAYOUT_FLOOR } from "./local-pane-layout-floor.js";
import { HUB_OWNER_LEASE_FILES } from "./hub/owner-lease-paths.js";
import { ADDRESS_SWITCH_FILE, isAuditAddressFile } from "./hub/audit/address-files.js";
import { isAuditRecordFile } from "./hub/audit/record-files.js";

/** Why a path is left out of the snapshot. */
export type ExcludeKind =
  | "journal"      // the transaction's own state
  | "user-state"   // what agents and CLIs own; a pre-commit write here could not be rolled back
  | "cache"        // rebuildable
  | "log"          // history, never restored
  | "runtime"      // process state: pids, locks, sockets, tokens, tmux
  | "lease";       // the CLI state lease: its locks live on that inode (§5.1 rev 5)

interface Rule { match: (rel: string) => boolean; kind: ExcludeKind; rule: string }

const under = (dir: string) => (rel: string) => rel === dir || rel.startsWith(`${dir}/`);
const exactly = (...names: string[]) => (rel: string) => names.includes(rel);
const base = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
const underAgentSecrets = under("agent-secrets"), underSecretKeys = under("secret-keys"), underSecretMigrations = under("secret-migrations");
export const isAgentSecretUserState = (rel: string): boolean => underAgentSecrets(rel) || underSecretKeys(rel) || underSecretMigrations(rel);

const linuxMachines = under("runtime-linux-machines.json"), linuxDispatch = under("runtime-linux-dispatch");
export const isLinuxPairingState = (rel: string) => linuxMachines(rel) || linuxDispatch(rel);
export const isAssistantInboxState = under("assistant-inbox");
/** M-5961: which conversation is an agent's own. The conversations themselves (each account's folder) are not taken back either: an older record would send the agent back to an older one. */
const isConversationRecord = (rel: string): boolean => /^instances\/[^/]+\/claude-conversation\.json$/.test(rel);
// The receipt binds a held transcript by inode and ctime. Rebuilding either side loses
// Restore. Keep switch history and the operator's hold opt-out with the live profiles.
const isClaudeCopies = under("claude-transcript-copies");
const isClaudeHistory = (rel: string) => /^instances\/[^/]+\/claude-profile-history(\/|$)/.test(rel);
const isClaudeHoldOptOut = exactly("disable-claude-transcript-holds");
/** Earlier updaters could snapshot these stores. Never rewind revocations, notification sequences or the audit log. */
export const preserveOnRestore = (rel: string): boolean => isAgentSecretUserState(rel) || isLinuxPairingState(rel) || isAssistantInboxState(rel) || isAuditRecordFile(rel) || isConversationRecord(rel)
  || isClaudeCopies(rel) || isClaudeHistory(rel) || isClaudeHoldOptOut(rel);

/** §5.1's exclude list. Order doesn't matter: a path excluded by any rule is excluded. */
export const EXCLUDED: readonly Rule[] = [
  { rule: ".update-journal/", kind: "journal", match: under(".update-journal") },
  { rule: "update-in-progress.json", kind: "journal", match: exactly("update-in-progress.json") },
  // Prism #4896 r2: a receipt's own outcome beside the marker (update-marker.ts setOwnUpdateProgressStage).
  { rule: "update-in-progress.<startedAt>-<pid>.outcome.json", kind: "journal", match: rel => /^update-in-progress\.\d+-\d+\.outcome\.json$/.test(rel) },
  // S-329: which attempt a web Go back's line reads, recorded by its updater (update-goback-outcome.ts).
  { rule: "update-goback-result.json", kind: "journal", match: exactly("update-goback-result.json") },
  { rule: "workspaces/", kind: "user-state", match: under("workspaces") },
  // Go back must not resurrect deleted or replaced secrets. Keep the records and key together as live user state.
  { rule: "agent-secrets/, secret-keys/, secret-migrations/", kind: "user-state", match: isAgentSecretUserState },
  // M-4350: a sub-topic's own folder when its parent's folder is outside git — a working directory, like workspaces/.
  { rule: "sub-topics/", kind: "user-state", match: under("sub-topics") },
  { rule: "credential-profiles/", kind: "user-state", match: under("credential-profiles") },
  { rule: "cx/", kind: "user-state", match: under("cx") },
  // muse's isolated XDG home per instance (backend/muse.ts): links into the user's ~/.config — the CLI's own config
  // home, the same kind as cx/ and credential-profiles/ (Fable #4523 F3).
  { rule: "claude-transcript-copies/", kind: "user-state", match: isClaudeCopies },
  { rule: "instances/*/claude-profile-history/", kind: "user-state", match: isClaudeHistory },
  { rule: "disable-claude-transcript-holds", kind: "user-state", match: isClaudeHoldOptOut },
  { rule: "instances/*/claude-conversation.json", kind: "user-state", match: isConversationRecord },
  { rule: "instances/*/muse-xdg/", kind: "user-state", match: rel => /^instances\/[^/]+\/muse-xdg(\/|$)/.test(rel) },
  // M-5948 (Fable design review): Claude safeguard transcript backups & last-trim metadata stay out of update snapshots
  // (the transcripts themselves aren't snapshotted either, and a rollback must not resurrect expired copies).
  { rule: "instances/*/safeguard-backups/", kind: "user-state", match: rel => /^instances\/[^/]+\/safeguard-backups(\/|$)/.test(rel) },
  { rule: "cache/", kind: "cache", match: under("cache") },
  { rule: "cache-codex-rollouts.json, usage-last-good.json", kind: "cache", match: exactly("cache-codex-rollouts.json", "usage-last-good.json") },
  { rule: "search.db*", kind: "cache", match: rel => !rel.includes("/") && rel.startsWith("search.db") },
  { rule: "*.log", kind: "log", match: rel => base(rel).endsWith(".log") },
  { rule: "profiles/", kind: "log", match: under("profiles") },
  { rule: "tmux/, operator/", kind: "runtime", match: rel => under("tmux")(rel) || under("operator")(rel) },
  { rule: "*.sock", kind: "runtime", match: rel => base(rel).endsWith(".sock") },
  { rule: "fleet.pid, fleet.lock (+ its reclaim/handoff/tmp files)", kind: "runtime", match: rel => rel === "fleet.pid" || rel === "fleet.lock" || rel.startsWith("fleet.lock.") },
  { rule: ".update.lock, .service.lock (+ reclaim markers)", kind: "runtime", match: rel => /^\.(update|service)\.lock(\.reclaim)?$/.test(rel) },
  { rule: "tunnel.lease, web.token, view.token", kind: "runtime", match: exactly("tunnel.lease", "web.token", "view.token") },
  // Keep Linux revocations and connection generations across Go back.
  { rule: "runtime-linux-machines.json", kind: "user-state", match: linuxMachines },
  { rule: "runtime-linux-dispatch/", kind: "user-state", match: linuxDispatch },
  // Rewinding a consumer sequence can replay acknowledged events or reuse a spent cursor.
  { rule: "assistant-inbox/", kind: "user-state", match: isAssistantInboxState },
  // S-1539: what happened between an update and going back stays in the audit log. The two belong together: one holds codes,
  // the other says who they stand for. The recorder notices that the Hub's own database went back (recorder/handover.ts).
  { rule: "hub/audit/record.sqlite, people.sqlite (+ -journal, -wal, -shm)", kind: "user-state", match: isAuditRecordFile },
  // M-5866: turning full IP addresses off deletes them, so no copy stays in a snapshot. A restore deletes the file itself:
  // the version it goes back to may not know it, and would keep it for good.
  { rule: "hub/audit/addresses-<id>.sqlite (+ -journal, -wal, -shm)", kind: "user-state", match: isAuditAddressFile },
  // …and the last choice stays: whoever turned them off after the update finds them off after going back (hub/audit/address-switch.ts).
  { rule: ADDRESS_SWITCH_FILE, kind: "user-state", match: exactly(ADDRESS_SWITCH_FILE) },
  { rule: LOCAL_PANE_LAYOUT_FLOOR, kind: "user-state", match: exactly(LOCAL_PANE_LAYOUT_FLOOR) },
  { rule: ".state-lease.sqlite (+ -journal)", kind: "lease", match: exactly(".state-lease.sqlite", ".state-lease.sqlite-journal") },
  { rule: ".hub-owner.sqlite (+ -journal)", kind: "lease", match: exactly(...HUB_OWNER_LEASE_FILES) },
];

export type Classified = { included: true } | { included: false; kind: ExcludeKind; rule: string };

/** §5.1: is `rel` (relative to the home, `/`-separated, no leading `./`) in the snapshot's scope? */
export function classify(rel: string): Classified {
  if (rel === "" || rel.startsWith("/") || rel.split("/").some(p => p === "" || p === "." || p === "..")) throw new Error(`not a relative path in the home: ${JSON.stringify(rel)}`);
  for (const r of EXCLUDED) if (r.match(rel)) return { included: false, kind: r.kind, rule: r.rule };
  return { included: true };
}

export type Phase = "pre-commit" | "post-commit";
export interface Writer {
  /** Home: the top-level name under the home. Outside: the path relative to the user's home directory. */
  path: string;
  where: "home" | "outside";
  phase: Phase;
  /** Who writes it (module or role), for the reader. */
  by: string;
  /** Outside paths the transaction restores itself (§6.3). */
  restoredBy?: "unit-preimage" | "package-preimage";
  /**
   * An excluded cache written before commit: an older build that finds it rebuilds or ignores it (a schema it doesn't
   * know, an unknown shape) rather than refusing to start. Required for any pre-commit cache writer (§5.1 rev 8).
   */
  olderBuildRebuilds?: true;
}

const home = (path: string, phase: Phase, by: string, extra: Pick<Writer, "olderBuildRebuilds"> = {}): Writer => ({ path, where: "home", phase, by, ...extra });
const outside = (path: string, phase: Phase, by: string, restoredBy?: Writer["restoredBy"]): Writer => ({ path, where: "outside", phase, by, ...(restoredBy ? { restoredBy } : {}) });

/**
 * The writer inventory (§5.1). Home names are top-level entries under the home. Names reached only through a helper
 * that takes the home as a parameter (no literal join over a home root) are listed by hand, marked "via <helper>". The test
 * `update-snapshot-scope-m3770` scans the code's `join` calls over a home root (or over the user's home directory) with a
 * literal name, and fails when a name is missing here: a new path is classified before it ships.
 */
export const WRITER_INVENTORY: readonly Writer[] = [
  // ── Fleet startup and migrations (pre-commit: the trial fleet starts before commit) ──
  home(LOCAL_PANE_LAYOUT_FLOOR, "post-commit", "local Windows pane layout selection"),
  home("fleet.yaml", "pre-commit", "config load and migrations (fleet-yaml-patch, cli)"),
  home("fleet.pid", "pre-commit", "fleet start"),
  home("fleet.lock", "pre-commit", "fleet start (fleet-lock)"),
  home("fleet.lock.reclaim", "pre-commit", "fleet-lock's reclaim marker (the update's owned re-take of a dead holder)"),
  home("fleet.log", "pre-commit", "fleet logger"),
  home("fleet-fatal.log", "pre-commit", "fleet fatal handler"),
  home("daemon.log", "pre-commit", "daemon logger"),
  home("update.log", "pre-commit", "agend update"),
  home("service-install.log", "pre-commit", "web Install as a service (the fleet, whenever an admin presses it; S-246)"),
  home("update-in-progress.json", "pre-commit", "agend update (marker)"),
  home("update-in-progress.<startedAt>-<pid>.outcome.json", "post-commit", "the fleet: a web Go back's own failure (update-marker.ts, via outcomePath)"),
  home("update-goback-result.json", "pre-commit", "agend update --go-back, before its attempt opens (update-phase2.ts, keepGoBackResult / forgetGoBackResult)"),
  home("events.db", "pre-commit", "event log (opened at start)"),
  home("scheduler.db", "pre-commit", "scheduler (opened at start; CLI under the state lease)"),
  home("delivery-outbox.db", "pre-commit", "delivery outbox (opened at start)"),
  home("profiles.db", "pre-commit", "web profiles (opened at start)"),
  home("reply-buttons.db", "pre-commit", "reply buttons (opened at start)"),
  home("prompts.db", "pre-commit", "durable prompts (opened at start)"),
  home("instances", "pre-commit", "instance state at start (instances/<name>/…)"),
  home("tmux", "pre-commit", "private tmux server"),
  home("tmux-migration.json", "pre-commit", "tmux migration"),
  home("operator", "pre-commit", "operator socket"),
  home("web.token", "pre-commit", "web server start"),
  home("view.token", "pre-commit", "web server start"),
  home("tunnel.lease", "pre-commit", "tunnel at start"),
  home("cli-env", "pre-commit", "CLI environment files at start"),
  home("hub-member", "pre-commit", "Hub member state at start"),
  home("hub-member-invalidate.pending", "pre-commit", "Hub member invalidation"),
  home("kiro-v3", "pre-commit", "kiro engine at start"),
  home("kiro-engine-ledger.json", "pre-commit", "kiro engine at start"),
  home("kiro-identity", "pre-commit", "kiro engine identity"),
  home(".update-journal", "pre-commit", "the update transaction"),
  ...HUB_OWNER_LEASE_FILES.map(name => home(name, "pre-commit", "Hub ownership lease")),
  home("host-monitoring.sqlite", "pre-commit", "host monitoring (a SQLite database opened at fleet start; §5.3 treats it as one)"),
  home("rollback.json", "pre-commit", "tmux migration rollback (tmux-rollback)"),
  home("kiro-classic-archives", "pre-commit", "kiro classic migration (kiro-classic-archive, kiro-migration-verify)"),
  home("kiro-reconciliations", "pre-commit", "kiro reconcile store"),
  home("search.db", "pre-commit", "search index (startSearchIndex at fleet start); another schema → rebuilt (search-store meta.schema)", { olderBuildRebuilds: true }),
  home("cache-codex-rollouts.json", "pre-commit", "cache service's codex rollout metadata; unknown entries are skipped (cache-service)", { olderBuildRebuilds: true }),
  home("usage-last-good.json", "pre-commit", "usage last-good rows; another version or shape is ignored (usage-api loadLastGood)", { olderBuildRebuilds: true }),
  // ── Ordinary operation (post-commit) ──
  home("host-monitoring-suggestion-dismissed", "post-commit", "Settings decision on the host monitoring suggestion"),
  home("workspaces", "post-commit", "agent launch and legacy agent-secret migration"),
  // Trial starts skip migration, and the Fleet and CLI refuse store writes until the update commits.
  home("agent-secrets", "post-commit", "encrypted agent records, metadata and notices (agent-secret-store), including migration"),
  home("secret-migrations", "post-commit", "one-time legacy workspace import receipts"),
  home("secret-keys", "post-commit", "agent secrets key (via agent-secret-store)"),
  home("sub-topics", "post-commit", "sub-topic start, outside git (src/sub-topic-controller.ts: the child's own folder)"),
  home("sub-topic-notes.json", "post-commit", "sub-topic close: a parent's held notes (src/sub-topic-controller.ts)"),
  home("sub-topic-discord.json", "post-commit", "Discord sub-topic bindings and deduplication receipts (src/sub-topic-discord.ts)"),
  home("sub-topic-proposals.json", "post-commit", "propose_sub_topic: an agent's open proposals (src/sub-topic-controller.ts)"),
  home("claude-transcript-copies", "post-commit", "Claude transcript receipts and held files"),
  home("instances/*/claude-profile-history", "post-commit", "Claude session profile transitions"),
  home("credential-profiles", "post-commit", "agent launch (the CLIs' homes, each profile's .claude.json)"),
  home("cx", "post-commit", "codex backend at agent launch"),
  home("instances/*/muse-xdg", "post-commit", "muse backend at agent launch (its isolated XDG home: links into ~/.config)"),
  home("instances/*/safeguard-backups", "post-commit", "Claude safeguard recovery transcript backups and last-trim metadata (claude-safeguard-recovery)"),
  home("cache", "post-commit", "caches"),

  home("usage-quota-history.jsonl", "post-commit", "usage"),
  home("quota-notices.json", "post-commit", "usage notices"),

  home("profiles", "post-commit", "CPU profiles"),
  home("access", "post-commit", "channel access lists"),
  home("inbox", "post-commit", "attachments inbox"),
  home("avatars", "post-commit", "web avatars"),
  home("cards", "post-commit", "web cards"),
  home("archived-topics.json", "post-commit", "topic archive"),
  home("backend-signin-pending.json", "post-commit", "backend sign-in"),
  home("bin", "post-commit", "cloudflared install"),
  home(".env", "post-commit", "quickstart settings"),
  home("classicBot.yaml", "post-commit", "ClassicBot"),
  home("codex-host-selection.json", "post-commit", "confirmed host Codex launcher selection"),
  home("credential-vault", "post-commit", "credential vault"),
  // S-338: in the snapshot like .env and credential-vault, so a rollback restores the secrets and recorded tool lists
  // together with the fleet.yaml mcp_servers they belong to.
  home("runtime-linux-dispatch", "post-commit", "paired Linux dispatch receipts and unresolved turns"),
  home("runtime-linux-machines.json", "post-commit", "paired Linux machine identities and revocations, independent of Windows v1"),
  home("connectors", "post-commit", "AgEnD connectors: the gateway secret file and recorded tool lists (connector-secrets, connector-tools); in the snapshot scope, not EXCLUDED"),
  home("delivery-audit", "post-commit", "delivery audit"),
  home("forged-envelope-reports.json", "post-commit", "envelope reports"),
  home("hub-address-notices.json", "post-commit", "Hub addresses opened from outside: \"Got it\" in Needs you (M-5838)"),
  home("hub-external-spike-notices.json", "post-commit", "Hub external-address spike alerts: 1-hour \"Got it\" dismissal in Needs you (M-5856)"),
  home("hub-room-history-notice.json", "post-commit", "Hub room history is on by default: told once in Needs you, \"Got it\" (S-1554)"),
  home("hub-assistant", "post-commit", "Hub room assistant"),
  home("hub-classic-private.json", "post-commit", "Hub ClassicBot sharing"),
  home("hub-contact-windows.json", "post-commit", "Hub contact windows"),
  home("hub-policy-reminded.json", "post-commit", "Hub sharing-policy reminders already sent (M-4097 P3)"),
  home("assistant-inbox", "post-commit", "personal assistant reply notifications"),
  home("muse-door-tokens.json", "post-commit", "Muse door owner tokens (muse-door-tokens)"),
  home("pending-owner-notices.json", "post-commit", "owner notices"),
  home("setup-complete.json", "post-commit", "setup marker (setup-marker markSetupComplete; first-run trial eligibility reads it)"),
  home("first-run-duel-offered.json", "post-commit", "first-run two-agent trial once-per-fleet record (first-run-duel)"),
  home("skipped-skills.json", "post-commit", "skill sync"),
  home("web-app-icon", "post-commit", "web settings"),
  home("web-authority.json", "post-commit", "web sign-in"),
  home("web-authorization-cards.json", "post-commit", "web sign-in"),
  home("web-authorizations.json", "post-commit", "web sign-in"),
  home("web-chat-copy.json", "post-commit", "chat copies kept in browsers: their key's secret (web-chat-copy)"),
  home("web-devices.json", "post-commit", "web sign-in"),
  home("web-host-authorized", "post-commit", "web host"),
  home("web-mods", "post-commit", "web mods"),
  home("web-mods.json", "post-commit", "web mods"),
  home("web-office-skins", "post-commit", "web office"),
  home("web-offices.json", "post-commit", "web office"),
  home("web-scenes", "post-commit", "web Test Room scenes (#4567)"),
  home("web-scene-assets", "post-commit", "web Test Room scenes' private asset libraries (#4915)"),
  home("web-owner-css", "post-commit", "web theme"),
  home("web-pins.json", "post-commit", "web pins"),
  home("web-remote-access.json", "post-commit", "web remote access and per-admin TOTP (web-remote-access)"),
  home("web-sessions.json", "post-commit", "web sessions"),
  home("web-seen-users.json", "post-commit", "web chat mention names (M-3827)"),
  home("web-themes", "post-commit", "web themes"),
  home("web-themes.json", "post-commit", "web themes"),
  home("needs-you-message.json", "post-commit", "Needs-you hub"),
  home("needs-you-replies.json", "post-commit", "Needs-you reply receipts"),
  home("needs-you-quota-acks.json", "post-commit", "Needs-you quota acknowledgements"),
  home("agy-statusline.sh", "post-commit", "antigravity backend at agent launch"),
  home("shared", "post-commit", "web office packs (web-office-pack-read; its stateDir is the home)"),
  home("signin-launch", "post-commit", "web sign-in links — via web-signin-link's join over the home it is passed (cli.ts passes DATA_DIR)"),
  // ── Outside the home ──
  outside(".claude.json", "post-commit", "claude-code backend at agent launch (trust, onboarding); $CLAUDE_CONFIG_DIR/.claude.json when set"),
  outside(".claude", "post-commit", "claude-code backend and usage at agent launch"),
  outside(".codex", "post-commit", "codex backend at agent launch"),
  outside(".gemini", "post-commit", "gemini profiles at agent launch"),
  outside(".grok", "post-commit", "grok backend at agent launch"),
  outside(".kiro", "post-commit", "kiro backend at agent launch"),
  outside(".local", "post-commit", "backend CLIs' data at agent launch"),
  outside("AppData", "post-commit", "Windows pane stdio"),
  outside(".agend", "pre-commit", "the default AgEnD home itself (paths.ts) — the home, not outside it"),
  outside(".config", "pre-commit", "the systemd user unit (service-installer)", "unit-preimage"),
  outside("Library", "pre-commit", "the launchd agent plist (service-installer)", "unit-preimage"),
  outside(".npm-global", "pre-commit", "the npm prefix (the install itself)", "package-preimage"),
  outside(".nvm", "pre-commit", "nvm's Node prefix (the install itself)", "package-preimage"),
];

export type Eligibility = { ok: true } | { ok: false; offenders: Writer[] };

/**
 * §5.1 eligibility (rev 8): no pre-commit writer touches excluded user state, an outside path the transaction doesn't
 * restore itself, or an excluded cache an older build wouldn't rebuild. Runtime files and logs don't count. (The
 * default home under `~/.agend` is the home, so it's judged as a home path.)
 */
export function rollbackEligible(inventory: readonly Writer[] = WRITER_INVENTORY): Eligibility {
  const offenders = inventory.filter(w => {
    if (w.phase !== "pre-commit") return false;
    if (w.where === "outside") return w.path !== ".agend" && !w.restoredBy;
    const c = classify(w.path);
    if (c.included) return false;
    if (c.kind === "user-state") return true;
    return c.kind === "cache" && !w.olderBuildRebuilds;          // an older build must rebuild it, never refuse it
  });
  return offenders.length ? { ok: false, offenders } : { ok: true };
}
