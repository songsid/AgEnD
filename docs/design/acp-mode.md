# ACP mode on the 2.5 alpha line: integration note (M-4318)

Status: integration note for review. Nothing here is built. It does **not** redesign ACP mode. It adopts the
reviewed design and adds only what the 2.5 alpha line needs.

- **The design:** issue #3731 and the colleague's design document `docs/design/3731-acp-execution-mode.md`
  (fork draft PR 67, read at `dcd17555`). The Step 1 spike (fork PR 68) and the test build (fork PR 82) are its evidence.
- **The decision:** the maintainer's design review on #3731 (12-03), "Go" for the `acp` adapter as an opt-in mode
  for grok and agy, with five must-fixes and a five-PR split (A–E).
- **The line:** decision 78fc5f67 (12-10). Sub-topic chats and ACP are built on `release/2.5-alpha`. The 2.4.x line
  (`release/2.3.5-alpha`) takes fixes only.

Where this note and the reviewed design seem to differ, the reviewed design wins and this note is wrong.

## 1. What is already decided (summary, not a restatement)

- **The setting.** `cli_adapter: tmux | acp` per instance. If it's absent, the instance is `tmux`, exactly as today.
  It is chosen at create or edit time. There is no automatic fallback between adapters: an `acp` instance that fails,
  fails visibly.
- **The rule.** Use official ACP if the CLI ships it. Otherwise use the CLI's own structured protocol. Otherwise stay
  on tmux. No third-party ACP wrappers.
- **v1 scope.** `acp` for grok and agy, with no leader (one process and one session per instance) and MCP identity
  through `mcpServers`.
- **Out of v1.** The Step 1 leader observer, kiro and opencode over ACP, `claude-stream-json`, `codex-app-server`,
  quota notices over ACP, keeping the child alive across a daemon restart, resuming a tmux conversation in ACP mode,
  and named accounts beyond the default sign-in.
- **What ACP mode gives over tmux.** Live thinking and tool steps in the chat as they happen, not after the
  transcript block ends (the gap #3648 can't close). Turn start and end come from the protocol, not pane scraping.
  Permission requests are structured. No breakage when a CLI rewords its screens.
- **What it costs.** No terminal view, no `agend attach`, no typing into the CLI. ACP mode never replaces tmux and is
  never the default.
- **Must-fixes**, carried by the PRs named in §4:
  1. turn and delivery parity with tmux, including the request context;
  2. permission answers bound to AgEnD's step id and the child generation;
  3. no cancel on someone else's behalf;
  4. version-gated fields with a safe fallback;
  5. child process lifetime across a daemon crash.

## 2. Per-backend table, re-checked on today's CLIs

Checked on this host on 12-10 with `--version` and `--help` only. No handshake was run and no account was used.
"Reviewed" is the column from the reviewed design (§3.2 there).

| Backend | Version here | ACP entry point today (local `--help`) | Reviewed design | 2.5 v1 |
|---|---|---|---|---|
| grok | 1.0.70 | `grok agent stdio`; `grok agent --help` also lists `--leader`, `--no-leader` and `--leader-socket`. | `acp`, floor 1.0.77 | `acp`. This host's grok binary is 1.0.70, **below the floor**, so it would be refused here. The repo's grok audits go up to 1.0.89 (`tests/fixtures/grok-1.0.89-audit`), so the fleet's grok is newer than this copy. Either way, the newest version verified for ACP is 1.0.77, and an acceptance rig needs a current grok with its own fixture. |
| agy | 1.5.27 | `agy acp`, now with `--agent`, `--login` ("ACP terminal auth") and `--log-file`. | `acp`, floor 1.5.8, verified to 1.5.10 | `acp`. 1.5.27 is **far above the newest verified version**. Under must-fix 4 it starts with the "unverified version" state, and every quirk-dependent behaviour takes the safe path until a fixture for a current version is added. agy updates itself, so this gap will keep coming back. |
| kiro-cli | 3.3.0 | **`kiro-cli acp` exists.** It has engines v2/v3, `--trust-all-tools` and `--trust-tools` (v2 only), `--auth-method cli\|client` and `--login`. | `acp` "if verified" | Out of v1. The entry point is now confirmed, so the later phase starts from a handshake spike rather than a search. Note `--auth-method client`: the engine can ask the ACP client for access tokens. AgEnD must keep the default `cli` and never answer token requests. |
| muse | 1.4.28 | **`muse acp` exists**: "serve the Agent Client Protocol (ACP v1) to an editor over stdio". The approval mode is chosen per session by the client, and there's no approval flag. `--no-session-log` disables load/resume/list. | tmux only ("no protocol known") | Out of v1. Under the rule, muse now **qualifies for `acp`**: it moves from "stays tmux" to the kiro/opencode phase. AgEnD must not pass `--no-session-log`, because resume needs session load. |
| claude-code | 2.1.341 | No ACP. `-p --output-format stream-json --include-partial-messages` are present. | `claude-stream-json` | Out of v1, unchanged. |
| codex | 0.169.0 | No ACP. `codex app-server` is still "[experimental]". It now also has `daemon`, `proxy` and a `unix://` transport, and `codex remote-control` exists. | `codex-app-server` | Out of v1, unchanged. When it's taken up, use the per-instance stdio child, not the shared app-server daemon, which would mix instances (#1411). |
| opencode | not installed | unknown | `acp` "if verified" | Out of v1. |

**Change against the reviewed design:** kiro and muse now ship an ACP entry point. This doesn't change v1. It makes
the later phase "kiro + muse (+ opencode)", and each still needs the reviewed design's one-day verification spike
(a handshake and one real turn on a scratch account) before a profile.

## 3. Interplay

### 3.1 Sub-topic chats (#5015)

Both land on 2.5, so the build order matters. The sub-topic design makes a child "a normal instance with `parent`
set: same backend, model, AI account and tool set".

- **The child inherits `cli_adapter`.** A child of an ACP parent is ACP, and a child of a tmux parent is tmux. The
  same no-automatic-fallback rule applies: if the parent's adapter can't start for the child (for example, the CLI is
  now below the floor), the start fails with the reason, rather than giving a tmux child the person didn't expect.
  There is no per-child override in the first build.
- **ACP removes the child's session collision for grok and agy.** The sub-topic design (§6 there) lists grok, muse
  and agy as "collides": two agents in one folder can pick up each other's "newest session in this folder". An ACP
  instance stores the id that `session/new` returned and resumes with `session/load <id>`, so there's no guess. An
  ACP child in the parent's folder is therefore safe for grok and agy without the "attribution by session id" work
  the sub-topic design asks for first. A tmux child keeps that requirement.
- **Fresh session plus handoff works unchanged.** The child's first `session/prompt` carries the summary and the
  brief. ACP has no fork in the methods grok and agy advertise (`session/fork` isn't in their capabilities in the
  reviewed evidence), so the sub-topic decision of "no fork in the first build" holds for ACP too.
- **The close is cleaner.** The sub-topic close runs one conclusion turn with a 10-minute limit. On ACP, the end of
  that turn is the `session/prompt` response. The timeout is `session/cancel` plus a stop, which uses must-fix 5's
  stop path, and must-fix 1 decides the outcome of a message caught in it.
- **Idle archive and reopen** use the existing pause → wake path, which the ACP runner already drives (the fork's
  auto-pause work): wake resumes the session by id.
- **Caps and usage** roll up to the parent the same way. ACP context % comes from the protocol (agy `usage_update`,
  grok `response_completed`), so the child's context shows from the first turn.
- **Surfaces.** The child's web sub-chat, Discord thread and Telegram topic don't depend on the adapter. One
  difference: a permission card for an ACP child goes to the child's own thread or topic, and remains admin-only.
- **Build order.** Sub-topic Phase 0 (`created_by`, creator delete, the dirty-worktree rule) doesn't touch the
  adapter, so it can go first. ACP PR A (the seam) should land **before** sub-topic Phase 1 creates children. The
  child-creation path then calls `selectAdapter` once, instead of being written for tmux and changed later.

### 3.2 Needs you

- **A waiting permission request** on an ACP instance becomes the existing `awaiting_input` item with reason
  `permission`. It's raised when `session/request_permission` arrives and cleared when it's answered, cancelled, or
  when the turn ends. The answer button routes to the step id (must-fix 2), not to the terminal.
- **Reasons that assume a pane don't occur for ACP instances**, and the item must not offer "open the terminal".
  These are `terminal_input`, `dialog` and the startup dialogs.
- **"Unverified version"** (must-fix 4) is a state on the instance card. It isn't a Needs you item, because the
  instance still works on the safe path. It joins Needs you only if a start is refused (below the floor), as the
  `backend` type it already uses for a CLI that can't start.
- **A sub-topic child's** Needs you items name the child and link to its sub-chat.

### 3.3 View and Log

- **View (the terminal)** isn't offered for an ACP instance. The page says plainly that the agent has no terminal and
  points to the chat and the Log. The fork already removed the "View shows its screen" sentence for pane-less agents.
- **The Log and the chat's activity block** get their steps live from `session/update`, through the same `LogStep`
  model #3648 uses. Thoughts stay admin-only, as for every backend.
- **Sub-topic children** use the same rules, in their own sub-chat.

### 3.4 Restart and resume

- **Instance stop/start and crash:** resume by the stored id (`session/load`), with the existing backoff and
  `crash_loop` rule.
- **Fleet or daemon restart:** the running turn is lost and the session resumes by id. A durable cross-instance
  delivery taken into the turn is `uncertain` and the sender is told. A person's message gets a visible outcome too:
  delivered, failed, or `uncertain` with a notice, never dropped silently (must-fix 1).
- **A daemon killed hard:** no second process may serve the session. On start, a recorded, verified leftover child is
  stopped with its process group, and the start is refused if a leftover can't be verified (must-fix 5).
- **Switching an instance between `tmux` and `acp`** starts a new conversation. v1 doesn't carry a conversation
  across, and the setting says so at Save.
- **Sub-topic orphans** (§11 there) follow the same resume rules. A child in `closing` after a restart re-runs its
  conclusion turn through `session/load`.

## 4. Mapping PRs A–E onto `release/2.5-alpha`

The split and the must-fix placement are the maintainer's. This adds only the line and its order. Each PR targets
`release/2.5-alpha`, never the 2.4.x line. A moved base comes in by merge, never rebase. C, D and E each carry
isolated real-CLI acceptance at their head, with the grok and agy versions used.

| PR | Content (from the review) | Must-fix | Sub-topic touchpoint | Effort, author (agent-days) | Review |
|---|---|---|---|---|---|
| A | The seam: `CliAdapter`, `InstanceRunner`, `TmuxAdapter`, `selectAdapter`; the `cli_adapter` field (tmux only). No behaviour change. Start goes through `selectAdapter` in one place. | — | Lands before sub-topic Phase 1, so child creation uses `selectAdapter` | 1 | Fable (shared code paths) |
| B | The protocol layer, not wired: client, decoder, reducer, grok/agy profiles, fixtures | 4 | — | 1.5 | Prism |
| C | The runner behind `cli_adapter: acp`: lifetime, resume, delivery outcomes, permission policy, step-id binding, the admin card | 5, 1, 2 | The child's adapter inheritance and its tests | 3 | Fable (process lifetime, auth, permissions) |
| D | Web: the Terminal/ACP setting, live feed, context %, the unverified state, "no terminal" wording | — | The sub-chat's activity block uses the same feed | 2 | Prism, with the leader's copy check |
| E | Interject and Send now: `/steer`, `steer: true`, Ctrl+Enter, queued placement, the `/ui/send-now` gateway check | 3 | Send now in a child's sub-chat follows the same author-or-admin rule | 2 | Fable (cancel authority), Prism |

Author total: about 9.5 agent-days, plus this line's integration (inheritance in C, the Needs you mapping above, the
build order with sub-topic Phase 1) at about 1 agent-day. Most of the code exists in fork PR 82, so most of the
remaining cost is the must-fixes, the merge to the current base and fresh acceptance on current CLI versions. A
current agy fixture is part of B.

## 5. Open questions for the user

1. **Who builds A–E?** The design and the test build are the colleague's. Do they open A–E against
   `release/2.5-alpha` as planned, with fleet reviewers, or does a fleet dev take any of them?
2. **The version gap.** The newest versions verified for ACP are agy 1.5.10 and grok 1.0.77. Today's agy is 1.5.27,
   and it updates itself, and the repo already audits grok 1.0.89. Should v1 wait until B carries fixtures for a
   current agy and grok, or ship with the floor and the "unverified version" safe path? I recommend current fixtures
   in B.
3. **kiro and muse now have ACP.** Schedule their one-day verification spikes as the first 2.5 follow-up after E,
   ahead of the stream-json and app-server adapters?
4. **Sub-topic order.** Hold sub-topic Phase 1 (children) until ACP PR A has merged, so children are created through
   `selectAdapter` from the start? Sub-topic Phase 0 isn't affected.
5. **Default permission policy for ACP children.** A child inherits the parent's `skipPermissions`. Confirm that a
   child never gets a looser policy than its parent.
