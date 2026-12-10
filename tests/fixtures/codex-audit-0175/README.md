# Codex 0.174.0 to 0.175.0 audit (M-4286)

**Outcome: no screen change. Two launch and dialog fixes, both found by the audit, are in this PR.** The daily precheck
said MAJOR (`hard=0`). Every captured surface reads the same on both versions (`codex-0175-audit.test.ts`).

1. **AgEnD pins the human approvals reviewer** on its on-request launches: `-c approvals_reviewer="user"` on the Linux
   `skipPermissions: false` launch (fresh and every resume shape) and on the Windows native pane. Measured on a loopback
   mock, the same on 0.174 and 0.175 (`/status` → Configuration → Permissions):

   | launch | Permissions |
   |---|---|
   | fresh, `--ask-for-approval on-request` | Ask for approval |
   | fresh, `-c approvals_reviewer="auto_review"` | Approve for me |
   | resume of that thread, no pin (AgEnD's launch before this PR) | **Approve for me**: the thread keeps its reviewer |
   | resume with `-c approvals_reviewer="user"` | Ask for approval |
   | `/new` after a resume, pinned or not | Ask for approval |
   | `--dangerously-bypass-approvals-and-sandbox` | Full Access (no reviewer, no prompt) |

   0.175's docs say eligible OpenAI sessions default to `auto_review` (#65236/#65237). The pin keeps escalations on the
   human prompt (`approval-prompt`: "Would you like to run the following command?"). Known limit: a managed
   `/etc/codex/requirements.toml` with `allowed_approvals_reviewers = ["auto_review"]` still wins. Codex then shows
   "Approve for me" with the pin, with no launch failure and no notice. That is the organisation's policy.
2. **The installer picker matcher reads the current layout.** Since at least 0.174 Codex draws
   `Update available · <from> → <to>`, the release-notes row, the three options and `enter continue · esc skip`
   (`update_prompt.rs`, identical in 0.175). The strict matcher only knew the 0.153-era `Update available!` /
   `Press enter to continue` layout, so the automatic Escape never fired. Delivery was still safe: the generic
   "interactive selection needs human input" hold kept the pane undeliverable. AgEnD's launch keeps
   `-c check_for_update_on_startup=false`, which suppresses the picker on both versions. The captures render it
   offline from a cached `$CODEX_HOME/version.json` (`latest_version` 9.9.9); nothing was installed and no key was
   pressed on it.

## Other leader checks

| check | result |
|---|---|
| `-c` (#65357): unknown keys hard-fail on 0.175 | every key AgEnD passes is accepted on both versions, including the full Windows native set together (rc=0). `no_such_key` fails only on 0.175. |
| `mcp list` with a plain and a dotted MCP name | plain: accepted. Dotted: rejected on **both** versions (0.174 "invalid transport", 0.175 "unknown configuration field"). Pre-existing: connectors-only reports not-verified and the launch does not fail. |
| `--approve-for-me` (#65563) | AgEnD never passes it. |
| TurnAborted (#65341) | the event AgEnD reads (`transcript-records.ts`) is unchanged. |
| the usage-reset picker | unchanged since 0.174 (identical snapshots); held by the generic picker hold. AgEnD presses nothing on it. |
| `/new` in a git folder | both versions open "Where should the new conversation run?" (`new-worktree-picker`); held, no delivery. |

## Method

Isolated per ffb8104e/bd0c88aa: npm tarballs checked against the registry integrity, a scratch `HOME` and `CODEX_HOME`
per run, a private tmux socket, a loopback-only network namespace and the rig's mock provider
(`scripts/manual/codex-version-audit`). Never the live host, account or tmux. Fixture frames: session ids are replaced
with `00000000-0000-7000-8000-000000000174`/`…175` and rig paths with `~/audit/` or `/audit/`; `sources.json` lists each
frame's source capture and sha256.
