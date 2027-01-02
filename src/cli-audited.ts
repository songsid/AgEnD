/**
 * AGEND-136 (upstream #3521): the releases of each AI CLI that AgEnD has audited — the one list an "Update" button reads, on the AgEnD host and on a paired
 * Windows computer alike.
 *
 * AgEnD audits what a CLI's screens and prompts do (decision ffb8104e, the daily upstream watch) before it depends on a release, so an update goes to the newest
 * AUDITED release, never to "latest". The watch's own ledger lives on the maintainer's host; this is its shipped mirror, the same one the Windows pane gate has always
 * read (`NATIVE_CLI_AUDITED`, runtime-pane-native.ts, now derived from here): when a version is marked audited there, it is added here, in the same change that carries
 * its audit evidence (tests/<cli>-<version>-audit.test.ts and tests/fixtures/<cli>-<version>-audit/).
 *
 * Plain data and string comparison only; built-ins only: part of the Runtime bundle (RUNTIME_BUNDLE_MODULES).
 */
import type { CliId } from "./cli-capability.js";

/** Audited releases, oldest first. The last entry is the one an update goes to. A list is `readonly`: nothing at run time adds to it. */
export const AUDITED_CLI_VERSIONS: Readonly<Record<CliId, readonly string[]>> = Object.freeze({
  // The maintainer-confirmed ledger of 2026-11-15 (Taipei): Claude 2.1.325, Codex 0.169.0, Kiro 3.3.0, Grok 1.0.77, Antigravity 1.5.9, OpenCode 1.19.5 are
  // the newest audited release of each; Muse 1.4.24-R9131.1 was added with M-3396 and 1.4.25-R9361.1 with M-3550 (on the maintainer's ledger; the shipped list caught up after the 2026-11-23 CLI watch); Grok 1.0.89 lands with its M-3335 audit evidence (2026-11-18). (Maintaining this shipped ledger is part of our audit PRs: when a version is marked audited, the maintainer who audits it adds it here.)
  // 2.1.316: native persistent-pane acceptance. 2.1.318: upstream watch audit (#3048). 2.1.319: live-captured (tests/claude-cold-resume-2.1.319.test.ts). 2.1.325: upstream watch audit (tests/fixtures/claude-2.1.325-*).
  // 2.1.326: upstream watch audit (#4122 / #4124, tests/claude-2.1.326-*). 2.1.327: no detector change (M-3336, tests/claude-2.1.327-screens.test.ts).
  // 2.1.328: on the maintainer's ledger (the shipped list caught up in M-3477). 2.1.329: no detector change (M-3477, tests/claude-2.1.329-screens.test.ts).
  // 2.1.330: the file-send lead row and the usage-limit note are read in their new wording (M-3501, tests/claude-2.1.330-screens.test.ts).
  // 2.1.331: no detector change; the cold-resume prompt lost its summary row, a server-flagged auto-compact is watched (M-3652, tests/claude-2.1.331-screens.test.ts).
  // 2.1.332: no detector change; the MCP approval footer now says Esc to reject (M-3753, tests/claude-2.1.332-screens.test.ts).
  // 2.1.333: no detector change; the new session-owner send refusal was not reached by a cross-organization carry, file login or CLAUDE_CODE_OAUTH_TOKEN, flag on (rig, M-4043, tests/claude-2.1.333-screens.test.ts).
  // 2.1.334: the trust dialog for a whole git repository is held for a person, at every width (M-4089, #4735, #4738); no other detector change (tests/claude-2.1.334-screens.test.ts).
  // 2.1.335: December 3 watch, audited on the maintainer ledger (M-4125). The watch's one hard hit was its bundled release notes ("- [VSCode] Fixed the usage limit banner …"), which are not screen text; precheck now skips them.
  // 2.1.336: December 4 watch, audited on the maintainer ledger (M-4157); no detector change: the watch's one hard hit was claude-api skill prose ("rate limit header names and C# exception classes"), not screen text.
  // 2.1.337: isolated audit (M-4172, #4846): the new ∷ notice mark and the borderless sign-in code field are read (tests/claude-2.1.337-screens.test.ts, tests/claude-2.1.337-notice-mark-m4172.test.ts).
  // 2.1.339: isolated audit (M-4263, #4983): the swapped "Tab to amend · Esc to cancel" footer is read on Bash and MCP tool approvals; a prompt held behind unsent composer text is not a dialog (tests/claude-2.1.339-screens.test.ts, tests/claude-2.1.339-prompt-footer-m4263.test.ts).
  // 2.1.340: isolated audit (M-4285, #5018): the mv prompt under accept-edits is held for a person (tests/claude-2.1.340-screens.test.ts).
  // 2.1.341: isolated audit (M-4359, #5086): the dialogs' lower-case key hint rows are read (tests/claude-2.1.341-screens.test.ts, tests/claude-hint-key-case-m4359.test.ts).
  // 2.1.346: isolated audit (M-4447, #5186): no detector change; the precheck's screens captured live. Windows x64 installs pin it (M-4449).
  // 2.1.347: isolated audit (M-4594, #5367) restored detection of the auto-mode nudge. Windows x64 installs pin it (M-4595).
  // 2.1.348: isolated audit (M-4644, #5386): the onboarding theme picker's new key hint is read, and the unseen "Continue this conversation?" prompt is held for a person.
  // Windows x64 installs pin it (M-4657).
  // 2.1.351: M-4720, #5438: hold the MCP sign-in question for a person.
  // 2.1.352: M-4781, #5490: audited 12-18. Windows x64 installs pin it (M-4787).
  // 2.1.353: M-4821, #5536: the rewritten trust dialog is read; repository, home-folder and every-worktree trust are held for a person (tests/claude-2.1.353-screens.test.ts). Windows x64 installs pin it.
  // 2.1.354: M-5007: isolated audit (scripts/manual/claude-version-audit/m5007-screens.sh); no detector change. The precheck's missing "3. Stay" was 2.1.353's updater line
  // "… 2.1.353. Staying on 2.1.353." (the version number, never the exit prompt), and its three new y/n questions are `claude remote-control`'s own terminal setup. Windows x64 installs pin it.
  // 2.1.355: M-5153: isolated audit; no detector change. Against 2.1.354 the precheck is LOOK with no literal change; the
  // 2.1.353-based MAJOR was claude remote-control's consent text, identical to 2.1.354's.
  // 2.1.357: M-5429: marked audited in the 12-23 CLI watch.
  // 2.1.358: M-5521: marked audited in the 12-24 CLI watch (LOOK, hinted=0). Windows x64 installs pin it.
  // M-5063 (CLI-audit note, every release from 2.1.353): AgEnD's flag-level settings set promptSuggestionEnabled: false,
  // and the pane leaves the box row's faint text out of captures (TmuxManager.composerFaint). An audit checks that the
  // key still exists (strings) and that the box reads empty after a turn on the mock model.
  "claude-code": Object.freeze(["2.1.316", "2.1.318", "2.1.319", "2.1.325", "2.1.326", "2.1.327", "2.1.328", "2.1.329", "2.1.330", "2.1.331", "2.1.332", "2.1.333", "2.1.334", "2.1.335", "2.1.336", "2.1.337", "2.1.339", "2.1.340", "2.1.341", "2.1.346", "2.1.347", "2.1.348", "2.1.351", "2.1.352", "2.1.353", "2.1.354", "2.1.355", "2.1.357", "2.1.358"]),
  // 0.165.0: native persistent-pane acceptance (#2954 / #3001 / #3219). 0.166.0: upstream watch audit. 0.167.0: tests/codex-0167-audit.test.ts. 0.169.0: tests/codex-0169-audit.test.ts (#3830).
  // 0.170.0: isolated mock-backed audit (M-3337, tests/codex-0170-audit.test.ts); no detector change.
  // 0.171.0: isolated mock-backed audit (M-3476, #4287, tests/codex-0171-audit.test.ts); no detector change.
  // 0.172.0: audited on the maintainer ledger; shipped mirror caught up in M-3815.
  // 0.173.0: isolated mock-backed audit (M-4090, tests/codex-0173-audit.test.ts); no detector change.
  // 0.174.0: isolated mock-backed audit (M-4156, tests/codex-0174-audit.test.ts); the composer is ruled (`────` rows the
  // Codex readers drop), and a failed reconnect shows a `^r reconnect` footer instead of a status row.
  // 0.175.0: isolated mock-backed audit (M-4286, tests/codex-0175-audit.test.ts); no screen change. AgEnD now pins the
  // human approvals reviewer on its on-request launches (a resumed thread kept "Approve for me"), and the installer
  // picker matcher reads the `Update available · a → b` layout Codex has drawn since at least 0.174.
  // 0.177.1: December 11 watch; audited, a precheck false positive (M-4415).
  // 0.177.3: December 12 watch; audited (M-4448): the new rate-limit timeout diagnostic appears only in the CLI's log, no detector change.
  // 0.177.4: December 13 watch. The extra status_line match is a source path. Mirrored in M-4551. Windows x64 installs pinned it (M-4551).
  // 0.178.0: isolated audit (M-4645, #5387): no detector change; the update picker still reads its release-notes line. Windows x64 installs pin it (M-4657).
  // 0.179.0: M-4783: audited in the 12-18 CLI watch (precheck flag a false alarm). Windows x64 installs pin it (M-4783).
  // 0.180.0: isolated audit (M-5428, #5853, tests/codex-0180-audit.test.ts); no detector change. Windows x64 installs pin it (M-5433).
  codex: Object.freeze(["0.165.0", "0.166.0", "0.167.0", "0.169.0", "0.170.0", "0.171.0", "0.172.0", "0.173.0", "0.174.0", "0.175.0", "0.177.1", "0.177.3", "0.177.4", "0.178.0", "0.179.0", "0.180.0"]),
  // tests/kiro-*-audit.test.ts: 2.29.0 … 3.1.0. 3.3.0: no detector change (M-3072, #3831), on the maintainer's ledger.
  // 3.5.0: its chat.defaultModel warning is excluded from model_error (M-3398, tests/kiro-model-unavailable.test.ts).
  // 3.6.0: no detector change; it deleted the dead Classic (v1) harness (M-3752, tests/kiro-3.6.0-audit.test.ts).
  // 3.6.2: audited on the maintainer ledger (2026-11-26), mirrored in M-3815.
  // 3.7.0: audited on the maintainer ledger (2026-11-28 watch; static precheck against 3.6.2 MINOR, hard=0: two existing literals counted once more), mirrored in M-3930
  // (docs/evidence/cli-audited-m3930/). 3.7.1: audited on the maintainer ledger (2026-11-29 watch; static precheck against 3.7.0 NONE, hard=0), same evidence folder.
  // 3.8.0: December 1 watch, precheck NONE. 3.8.1: December 2 watch, audited on the maintainer ledger (M-4091).
  // 3.8.2: December 4 watch, precheck NONE; audited on the maintainer ledger (M-4157).
  // 3.9.0: December 8 watch; audited on the maintainer ledger (M-4265).
  // 3.10.0: December 9 watch, static precheck against 3.9.0 MINOR: no detector literal changed, no new prompt near a detector (M-4288).
  // 3.10.1: December 10 watch, static precheck against 3.10.0 NONE (M-4361).
  // 3.10.2: December 11 watch, static precheck against 3.10.1 NONE (M-4412).
  // 3.10.3: December 15 watch, audited against 3.10.2 (M-4595).
  // 3.11.0: isolated audit (M-4647, #5384): its organization sign-in prompt is recognized.
  // 3.11.1: M-4725: audited in the 12-17 CLI watch.
  // 3.12.1: M-4783: audited in the 12-18 CLI watch (precheck flag a false alarm).
  // 3.13.0: M-4824: audited in the 12-19 CLI watch (precheck LOOK, no hints).
  // 3.14.0: M-5429: marked audited in the 12-23 CLI watch.
  "kiro-cli": Object.freeze(["2.29.0", "2.29.1", "2.30.0", "2.33.0", "2.34.0", "2.37.0", "3.0.0", "3.1.0", "3.3.0", "3.5.0", "3.6.0", "3.6.2", "3.7.0", "3.7.1", "3.8.0", "3.8.1", "3.8.2", "3.9.0", "3.10.0", "3.10.1", "3.10.2", "3.10.3", "3.11.0", "3.11.1", "3.12.1", "3.13.0", "3.14.0"]),
  // tests/fixtures/agy-1.3.5-audit, agy-1.3.6-audit; 1.5.3, 1.5.9, 1.5.12 and 1.5.13 on the maintainer's ledger (1.5.12/1.5.13 shipped in M-3477; 1.5.14 in M-3500; 1.5.15 in M-3550: static precheck against 1.5.14 MINOR, one more "esc to cancel" literal).
  // 1.5.17 / 1.5.18: both audited on the maintainer ledger, mirrored in M-3815.
  // 1.5.19: audited on the maintainer ledger (2026-11-28 watch; static precheck against 1.5.18 MINOR, hard=0: one renamed approval-panel label; its
  // Esc-Esc rewind is not a trap, M-3914), mirrored in M-3930 (docs/evidence/cli-audited-m3930/).
  // 1.5.20: audited on the maintainer ledger (2026-11-29 watch; static precheck against 1.5.19 MINOR, hard=0); its new error-retry prompt is held
  // for a person, never answered (M-3933, #4618). Same evidence folder.
  // 1.5.21: December 1 watch, precheck MINOR. 1.5.22: December 2 watch, audited on the maintainer ledger (M-4091). Windows x64 installs pin the newest one's download.
  // 1.5.23: December 3 watch, precheck MINOR; audited on the maintainer ledger (M-4125). Windows x64 installs pinned its download.
  // 1.5.24: December 4 watch, precheck MINOR; audited on the maintainer ledger (M-4157). Windows x64 installs pinned its download.
  // 1.5.25: audited on the maintainer ledger (M-4174). Windows x64 installs pinned its download.
  // 1.5.26: December 8 watch; audited on the maintainer ledger (M-4265). Windows x64 installs pinned its download.
  // 1.5.27: December 9 watch, static precheck against 1.5.26 MINOR: no detector literal changed, no new prompt near a detector (M-4288).
  // Windows x64 installs pinned its download.
  // 1.5.28: December 10 watch; audited, unaffected, no code change (M-4360). Windows x64 installs pin this one's download (M-4361).
  // 1.5.29: December 11 watch; audited, a precheck false positive (M-4415). Windows x64 installs pin this one's download (M-4412).
  // 1.5.30: December 12 watch; marked audited 12-12. Windows x64 installs pin this one's download (M-4449).
  // 1.5.31: December 15 watch, audited (M-4595). Windows x64 installs pin this download.
  // 1.5.32: December 16 watch (M-4646). Tool, command and URL approvals are held for a person. The folder-trust wording is unchanged.
  // Windows x64 installs pinned this one's download.
  // 1.6.0: M-4782, #5492: audited 12-18. Windows x64 installs pinned this one's download (M-4787).
  // 1.6.1: M-4824: audited in the 12-19 CLI watch (its MAJOR, hard=1, a false alarm Fable confirmed: a reordered
  // string-table neighbour). Windows x64 installs pin this one's download.
  // 1.6.2: M-5154. "Yes, allow until Exit" is held for a person. Windows x64 installs pin this one's download.
  // 1.6.3: M-5426: audited in the 12-23 CLI watch; its LOOK (hinted=1) is a false alarm: reordered string-table neighbours.
  // 1.6.4: M-5521: marked audited in the 12-24 CLI watch (LOOK, hinted=0). Windows x64 installs pinned this one's download.
  // 1.6.5: M-5844 / M-5842: audited in the 12-29 CLI watch (false alarm: .rodata neighbour + embedded changelog; isolated live audit matched 1.6.2 signed-out screen). Windows x64 installs pinned this one's download.
  // 1.6.6: M-5938 / M-5940: live audit, no detector change needed.
  // 1.6.7: #6260 (5c9ca19b) / M-5940: lowercase Navigate/Amend command-approval hints and lowercase enter/esc model-error footer recognized; audited on the maintainer ledger. Windows x64 installs pin this one's download.
  antigravity: Object.freeze(["1.3.5", "1.3.6", "1.5.3", "1.5.9", "1.5.12", "1.5.13", "1.5.14", "1.5.15", "1.5.17", "1.5.18", "1.5.19", "1.5.20", "1.5.21", "1.5.22", "1.5.23", "1.5.24", "1.5.25", "1.5.26", "1.5.27", "1.5.28", "1.5.29", "1.5.30", "1.5.31", "1.5.32", "1.6.0", "1.6.1", "1.6.2", "1.6.3", "1.6.4", "1.6.5", "1.6.6", "1.6.7"]),
  // tests/grok-1.0.*-audit.test.ts: 1.0.52 … 1.0.89; 1.0.89 lands with its isolated real-binary evidence (M-3335); 1.0.92: precheck false alarm, switch rig identical (M-3500); 1.0.97: the Stop-subagents modal answered after AgEnD's own Stop (M-4044); 1.0.98: December 2 watch, static review a false alarm (M-4091).
  // 1.0.100: December 3 watch, static review a false alarm (GrokCore; M-4125).
  // 1.0.104: audited on the maintainer ledger (M-4173); its free-usage modal is held for a person (#4848, tests/grok-free-usage-limit-4175.test.ts).
  // 1.0.106: December 8 watch; audited (M-4264), no detector drift.
  // 1.0.112: audited with the memory panel delivery fix (#5233, M-4481).
  // 1.0.116: M-4824: audited after GrokCore's isolated live audit (M-4823, no change found).
  // 1.0.122: explicit Ask in the interactive CLI, subagent permission and command palette (tests/grok-1.0.122-audit.test.ts).
  grok: Object.freeze(["1.0.52", "1.0.60", "1.0.67", "1.0.70", "1.0.77", "1.0.88", "1.0.89", "1.0.92", "1.0.97", "1.0.98", "1.0.100", "1.0.104", "1.0.106", "1.0.112", "1.0.116", "1.0.122"]),
  // tests/muse-1.4.*-audit.test.ts. Keep builds for the audited 1.4.23-R8977.1 (M-3290), 1.4.24-R9131.1 (M-3396) and 1.4.25-R9361.1 (M-3550, maintainer's ledger);
  // another build of the same x.y.z is not that audited release. Older entries keep their numbers (1.4.14 was R7309.1,
  // 1.4.15 was R8339.1, 1.4.20 was R8619.1; fixtures retain the exact provenance).
  // 1.4.28-R10562.1: December 9 watch; isolated live audit against 1.4.25-R9361.1, structured questions held and answerable from the chat (M-4287, #5017).
  // 1.5.0-R11039.1: isolated audit (M-4648), no detector change: approvals and structured questions held, saved-ID resume recovered; browser approval and Peer messages static only.
  // 1.5.1-R11278.1: isolated audit (M-4822): the remote-host "Trust this host?" prompt is held for a person (synthetic fixtures; it needs a relay to render); the rig's full phase matches 1.4.28.
  // 1.5.4-R11531.1: isolated audit (M-5427, #5854, tests/muse-1.5.4-audit.test.ts): the first-run color picker is skipped, the remote-host
  // trust question stays with a person, and busy rows without a timer are read.
  // 1.5.5-R11585.1: M-5521: isolated audit (tests/muse-1.5.5-audit.test.ts); no detector change: the check's "new" remote host question has 1.5.4's words.
  muse: Object.freeze(["1.4.4", "1.4.6", "1.4.7", "1.4.11", "1.4.12", "1.4.13", "1.4.14", "1.4.15", "1.4.20", "1.4.23-R8977.1", "1.4.24-R9131.1", "1.4.25-R9361.1", "1.4.28-R10562.1", "1.5.0-R11039.1", "1.5.1-R11278.1", "1.5.4-R11531.1", "1.5.5-R11585.1"]),
  // tests/fixtures/opencode-1.18.34-*; 1.19.5 and 1.19.6 on the maintainer's ledger (1.19.6 shipped in M-3477).
  // M-4507 and #5269: isolated 2.5.1 permission, launch and resume audit.
  // 2.6.1: M-4725: audited in the 12-17 CLI watch.
  // 2.6.4: M-4783: audited in the 12-18 CLI watch (precheck flag a false alarm).
  // 2.6.6: audited in the 12-20 CLI watch (no hard hits or hints).
  // 2.6.7: M-5155: marked audited in the 12-22 CLI watch.
  // 2.7.0: M-5842: marked audited in the 12-29 CLI watch (static LOOK, hard=0, hinted=0).
  opencode2: Object.freeze(["2.5.1", "2.6.1", "2.6.4", "2.6.6", "2.6.7", "2.7.0"]),
  opencode: Object.freeze(["1.18.34", "1.19.5", "1.19.6"]),
});

/** A release as it is written in a command: three whole numbers, nothing else. A command's `{version}` is only ever filled with one of these. */
export const AUDITED_VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
/** A release as it is written in the ledger: three whole numbers and, where a CLI ships one (Muse), its build — `1.4.14-R7309.1`. */
export const AUDITED_RELEASE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-R\d{1,9}(?:\.\d{1,6})*)?$/;

/**
 * The release inside what a CLI printed for `--version` ("codex-cli 0.165.0", "2.1.316 (Claude Code)", "1.4.14-R7012.1"): the first x.y.z, not glued to other digits or dots,
 * WITH the build a CLI ships after it (Muse's `-R7309.1`) — the full release identity, so "installed 1.4.14-R7012.1" and the audited "1.4.14-R7309.1" are told apart. Any other
 * prerelease suffix is dropped (it never changes which x.y.z the release is). Null when there is none.
 */
export function versionOf(printed: unknown): string | null {
  const m = typeof printed === "string" ? /(?<![\d.])(\d{1,6}\.\d{1,6}\.\d{1,6})(?:-R(\d{1,9}(?:\.\d{1,6})*))?(?!\d|\.\d)/.exec(printed) : null;
  return m ? (m[2] ? `${m[1]}-R${m[2]}` : m[1]!) : null;
}

/**
 * -1, 0 or 1: the numbers of two releases compared one by one (never as text, so 2.1.99 < 2.1.316). Then the build, if either has one: numbers one by one (R7012.1 < R7309.1),
 * and a release with no build is before the same x.y.z with one.
 */
export function compareVersions(a: string, b: string): number {
  const [ax, ab] = a.split("-R"), [bx, bb] = b.split("-R");
  const x = ax!.split(".").map(Number), y = bx!.split(".").map(Number);
  for (let i = 0; i < 3; i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d !== 0) return d < 0 ? -1 : 1; }
  if (ab === undefined && bb === undefined) return 0;
  if (ab === undefined) return -1;
  if (bb === undefined) return 1;
  const p = ab.split(".").map(Number), q = bb.split(".").map(Number);
  for (let i = 0; i < Math.max(p.length, q.length); i++) { const d = (p[i] ?? 0) - (q[i] ?? 0); if (d !== 0) return d < 0 ? -1 : 1; }
  return 0;
}

/** AGEND-154 (Prism P2-1 on #3552): the field of an Update request that says "I know this goes to the vendor's latest, which AgEnD has not audited" (web-host-install.ts, runtime-api.ts, the pages). */
export const LATEST_ACK_FIELD = "acceptLatestUnaudited";

/** The newest audited release of a CLI, or null for an id with none. */
export function auditedVersion(id: string): string | null {
  const list = Object.hasOwn(AUDITED_CLI_VERSIONS, id) ? AUDITED_CLI_VERSIONS[id as CliId] : undefined;
  if (!list?.length) return null;
  return [...list].sort(compareVersions)[list.length - 1] ?? null;
}

/**
 * Where an installed CLI stands against its audited release:
 *  - `current`: it is the audited release. Nothing to update.
 *  - `behind`: it is older than the audited release. An update to it is offered where the CLI has one (`canUpdate`); a CLI that updates itself shows the versions only.
 *  - `newer`: it is newer than anything AgEnD has audited ("not verified by AgEnD yet"). No button.
 *  - `unknown`: its version could not be read.
 */
export type CliUpdateState = "current" | "behind" | "newer" | "unknown";
export interface CliUpdateView {
  state: CliUpdateState;
  /** The newest audited release (what an update installs). */
  audited: string;
  /** The version read from the installed CLI; null when it could not be read. */
  installed: string | null;
  /** The Update button is offered: the CLI is behind and has an update the registry knows (`host.update`/`runtime.update`); for the named exception (`latest`), whenever its version could be read. */
  button: boolean;
  /**
   * AGEND-153: the update is the named exception (the registry's `release: "latest-unaudited"` / `kind: "latest-unaudited"`): it goes to the newest release the vendor serves, NOT to `audited`,
   * so it is offered at, below or above the audited release, and the page labels it "not audited by AgEnD".
   */
  latest: boolean;
}

/**
 * Pure. `printed`: what the binary probe read; `canUpdate`: the registry has an update for this CLI on this side; `latest`: that update is the named exception that goes to the vendor's
 * newest release (AGEND-153), so the audited release does not decide whether it is offered. Null for an id with no audited release.
 */
export function cliUpdateView(id: string, printed: unknown, canUpdate: boolean, latest = false): CliUpdateView | null {
  const audited = auditedVersion(id);
  if (!audited) return null;
  const installed = versionOf(printed), exception = canUpdate && latest;
  if (!installed) return { state: "unknown", audited, installed: null, button: false, latest: exception };
  const order = compareVersions(installed, audited);
  const state: CliUpdateState = order < 0 ? "behind" : order > 0 ? "newer" : "current";
  return { state, audited, installed, button: canUpdate && (exception || state === "behind"), latest: exception };
}
