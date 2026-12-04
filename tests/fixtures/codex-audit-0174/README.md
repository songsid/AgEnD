# Codex 0.173.0 to 0.174.0 audit (M-4156)

**Outcome: three detector changes are needed, and this PR makes them.** The daily precheck said MAJOR (`hard=5`). Most
of what it flagged is binary churn. Capturing the live screens found two changes the precheck could not see, plus the
reworded failed-reconnect screen it did flag:

1. **The composer is ruled.** From 0.174 Codex draws a `────` row directly above the `›` composer and another directly
   below its last row, on every screen (`bottom_pane/chat_composer.rs`: the composer block gets
   `Borders::TOP | Borders::BOTTOM`). It does this when the user-message style has no background and the terminal
   palette has a gray. tmux in the rig has one. Without the fix, a 0.174 idle pane reads `ready=false` and
   `redraw=false`, and the resume-loading screen is not recognised (`resume=false`, `stable=true`).
   - The fix: `codexPaneRows` (`codex-footer-hints.ts`) drops exactly those two rows before any Codex row reader runs.
     The readiness regexes allow a rule row between the composer and its footer.
   - A rule row that does not touch a column-zero `›` row stays, and so does an indented one. An assistant cannot paint
     a column-zero `›`.
2. **A failed reconnect has no status row any more** (`chatwidget/reconnect.rs`, `reconnect_failed`). Codex hides the
   status indicator and adds an error item: `■ Automatic reconnect failed. Check the server and press Ctrl+R to retry.`
   or `■ … could not restore this session.`. It also replaces the footer hints with `^r reconnect · ^c quit` (or
   `^c quit` alone).
   - `codexAppServerDisconnected` reads the new footer. A bare `^c quit` also needs the give-up item since the last user
     message.
   - Two network notices cover the two cases. The Ctrl+R one tells the user to retry in the pane.
   - Up to 0.173 the old `• Reconnect failed — …` status row still counts.
3. **The startup trust screen's footer** gains ` · ^c quit` when it fits (`onboarding/trust_directory.rs`). The options
   and cursor are unchanged, so the own-folder trust answer accepts that footer too.

## The precheck's findings

| finding | what it is |
|---|---|
| MISSING `Reconnect failed — check the endpoint, then relaunch` | gone from 0.174. See item 2 above. |
| MISSING `Release notes: https://github.com/openai/codex/releases/latest` / `…/releases` | binary churn. `update_prompt.rs`, `notices.rs` and `RELEASE_NOTES_URL` have the same text in both versions; only the event plumbing around them changed. The rig cannot show the picker (update checks are off for scratch homes), so this rests on the source. |
| `Sign in with ChatGPT` 9 → 10 | source literals 10 → 12: test and onboarding plumbing. The sign-in screens read the same on both versions (`signin-*`). |
| `rate_limit` 49 → 47 | source literals 140 → 139. AgEnD's `"rate_limit"` is its own error-type name, not screen text. |
| `codex resume` 5 → 4 | `exit_summary.rs` prints the same quit text; only its lines moved. The daemon's `isCodexResumeScreen` (`/codex\s+resume\b/`) still matches it. |
| NEW `press Ctrl+R to retry. Your draft is still editable…` | the failed-reconnect item, item 2. |
| NEW `rate limit reset credit detail request timed out…` | a diagnostics line, never an error event on the chat pane. `codex-0174-audit.test.ts` pins that it matches no error pattern. |

Other source changes seen in the diff: `footer.rs` adds ` to cycle` hint styling. `status_indicator_widget` adds
`Working (1s • esc to interrupt)`, which is a test assertion. `rate_limits.rs` now offers the rate-limit model-switch
picker only to the OpenAI provider (`quota_provider_id() == OPENAI_PROVIDER_ID`). Its popup snapshot is byte-identical.
AgEnD writes `hide_rate_limit_model_nudge = true` for its instances anyway.

## Live method

Same rig as M-4090 (`scripts/manual/codex-version-audit`):
- Both versions were installed from npm into scratch prefixes, and each root package matched the registry's
  `dist.integrity`.
- The Linux x64 binaries ran in loopback-only network namespaces (`netns.sh`), with fresh, short, audit-owned homes and
  private tmux sockets.
- Production `writeConfig` and `buildCommand` generated the launches, and every turn went to the rig's mock.
- No real account, provider, fleet, Windows process or user pane was used.

The runs:
- `pass1.sh` and `pass2.sh`: 25 phases each.
- `status-layout.sh`: 24 states.
- `signin.sh`: the sign-in menus; no method was chosen.
- Real-CLI e2e (`AGEND_CODEX_E2E=1`, loopback mock, inert auth file, `vitest.config.codex-e2e.ts`), run with this
  change: **7/7 on each version**. The version gates in `codex-exact-cwd-resume-e2e` and `codex-status-line-e2e` now
  include 0.174.

The rig cannot reach the reconnect panes: AgEnD runs codex with an embedded app server, and killing that process does
not disconnect the TUI (`13-app-server-killed` stays idle). The four `derived/` panes are therefore drawn from the
`rust-v0.174.0` snapshots `active_reconnect__reconnect_failed` and `image_preparation_disconnected`, and from the
`reconnect_failed()` texts, with Linux key labels.
- The snapshots have no palette, so the composer borders are blank rows there.
- The test checks each pane as drawn and with the rule rows a real terminal paints.
- It also checks a right-aligned footer item (lesson #3060).

## Fixtures

Each version has 50 fixtures. Each one is the scenario's last frame, except `busy` (the first busy frame) and
`resume-loading` (the first frame of the resume-loading transient; 0.174's lasts about 0.4 s).

`codex-0174-audit.test.ts` checks:
- each 0.174 reading equals 0.173's;
- the rate-limit picker frames separately: with the mock provider 0.174 shows the limit warnings and no picker, and the
  rig's Escape then reached the idle composer, which shows Codex's long-standing `esc again to edit previous message`
  hint (no dialog; only the #978 stable-composer proof holds);
- the 0.174 disconnect panes and their notices;
- the rule-row reader, including what it must leave alone;
- that the new precheck strings raise no error.

Normalization rewrote audit paths to `/audit/…` and session ids to synthetic ones, and stripped OSC sequences.
`sources.json` maps each fixture to its capture and SHA-256.

`codex-device-hint-real-pane-2981` fails 2 tests in this environment. It fails the same way on the base branch, so it
is not this change.

## Release pin

The shipped audited ledger gains 0.174.0. The Windows Runtime pin moves to 0.174.0:
- The root and win32-x64 tarballs were downloaded, and each SHA-512 matches the registry.
- `codex.exe` is at the same path, with an `MZ` header.

This is a static package check, not a run on Windows; the installer still verifies the publisher.
