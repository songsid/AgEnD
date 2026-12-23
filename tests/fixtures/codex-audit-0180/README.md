## Codex CLI 0.179.0 to 0.180.0 on Linux x64

The static precheck reported MAJOR with two missing literals and nine nearby strings.
Both missing literals refer to the release-notes line. In 0.179.0 the label and URL
are adjacent in the executable. In 0.180.0 the label and URL occur separately.
The full screen controls dismissal in `codexUpdatePromptScreenVisible`. The shorter
expression is the runtime dialog's pattern. Its `isActive` predicate takes precedence.

### Count changes

- `r retry` fell from eight to six across the executable and code-mode host.
  Both lost substrings came from “Noise executor retrying” (credential resolution
  and registry registration). Neither was a standalone writer-lock footer.
  `codexSessionLockVisible` requires the retry and exit keys together.
- `status_line` rose from 13 to 14. The additional match is the source path
  `bottom_pane/effort_status_line.rs`. The configured status row is checked below.

### Nine nearby strings

Each prefix also occurs in 0.179.0. Binary proximity alone does not establish
that two strings appear on the same screen.

| Prefix or new neighbour | Detector check in src/backend/codex.ts |
| --- | --- |
| Press R to retry Analytics | No sign-in options for codexSelectionCard. |
| Press R to retry + task descendant groups | No command-center trust choice or matching footer. |
| Press R to retry + paragraph | No model-provider picker or session-lock footer. |
| Resume the task to continue, or retry + Dot | The embedded retry substring cannot match the anchored lock footer. |
| Usage limit reached + Reopen | The existing heading still needs the specific offer and choices to trigger a response. |
| continue this session, run + Connection changed | The resume hint is unchanged. The new neighbour is outside the command. |
| press Esc to clear the reply + marketplace | No composer, shortcuts footer or credit offer. |
| rate limit exceeded, sleeping + tools | No 429 status or error marker. Bare text does not trigger failover. |
| rate limit reset credit detail + shard | A timeout diagnostic lacks the required error and exhaustion markers. |

The managed workspace-write launch explicitly sets `approvals_reviewer="user"`
for on-request approvals in both `CodexBackend` and `persistentNativeArguments`.
The new upstream default does not replace that setting. The launch assertions in
`codex-0175-audit.test.ts` cover both paths.

### Live inventory

Use the npm Linux x64 distributions with the following executable SHA-256 values.

- 0.179.0 `edfc602904a8b44824d8741ee1c38574ba880734157e17181de72aa56deac316`
- 0.180.0 `046cfe6da4cb02263537141873d63f8a7b457062aabc4a47d99a08c37ccec51b`

Run each CLI in the [audit network namespace](../../../scripts/manual/codex-version-audit/netns.sh)
with only loopback, a private tmux server, empty homes and the local Responses mock.
Use workspace-write, on-request, the explicit user reviewer and a status line
with model-name and context-remaining. No signed-in account or turn is needed.

Each version produced eight captures from six launches. The two update screens
and three trust screens matched byte for byte after substituting the version.
Only the new version's representative frames are stored. Scratch paths are
rendered as `/audit` and trailing empty rows are removed.

- Seed a fresh version.json with latest_version 9.9.9 in a trusted project.
  Capture at 80 and 150 columns before and after Escape. The later banner still
  mentions the installer but accepts input and no longer needs dismissal.
- Launch in an untrusted project subdirectory, a linked worktree subdirectory,
  and a third directory under the outer checkout. The last also detected its
  enclosing Git repository. All three offered Trust and continue with Esc back.
  The linked worktree named the main checkout as the trust root. No keys were
  sent to any trust prompt.
- Launch once more in the trusted project without an update. All three composer
  captures per version showed the configured model and remaining context.
  The scratch home was under the rig's temporary directory, so Codex warned
  about PATH aliases. This check covers rendering only, not helper execution.
