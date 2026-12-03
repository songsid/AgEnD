# Codex 0.172.0 to 0.173.0 audit (M-4090)

**Outcome: no production detector change needed.** The daily precheck said MAJOR (`hard=2; hinted=5`). Every string it
flagged is in `rust-v0.172.0` source too; only its neighbours in the binary changed. On a loopback mock, every captured
screen has the same production reading on both versions, including the rate-limit, usage-limit and retry screens.

## The precheck's findings

| finding | what it is |
|---|---|
| `"rate limit"` count 37 → 36, `"less than"` 49 → 44 | binary string churn. The near-limit warning still raises the low-usage advisory on 0.173 (`near-suppressed`). |
| `Press R to refresh Analytics.`, `Press R to retry Analytics.` | `backend-client/src/analytics_session.rs`, unchanged |
| `Press R to retry.` (report, chats, tasks) | the analytics view (`tui/src/analytics/`); one new "repeated a cursor" text there |
| `Resume the task to continue, or retry the action.` | the agents overview (`agents_overview_actions.rs:441`), unchanged |
| `rate limit exceeded; sleeping.` | a library log line, in both binaries |
| `rate limit reset credit detail request timed out; …` | rate-limit reset diagnostics, in both |
| APPEARED `Visit https://chatgpt.com/settings/usage for up-to-date` | `/status` card text built from two literals in both versions (`status/card.rs`); the compiler now keeps it joined |

`protocol/src/error.rs` (the usage-limit and rate-limit messages), `key_hint.rs`, onboarding, trust and the approval
overlay are unchanged. The TUI's string changes are in the image-paste path (new "Failed to paste image" and 1 GiB
limit errors) and the resume picker's cloud glyph (`☁︎` → `☁️`); AgEnD matches neither.

## Live method

Both versions were installed from npm into scratch prefixes, and each root package matched the registry's
`dist.integrity`. The Linux x64 binaries ran in user and network namespaces with loopback only (`netns.sh`), with
fresh, short, audit-owned homes and private tmux sockets. No real account, provider, Windows process or user pane was
used. Production `writeConfig` and `buildCommand` generated the launches, and every turn went to the rig's mock.

- `pass1.sh` and `pass2.sh`: 25 phases each. They cover launch and resume, busy, near-limit, usage limit, workspace
  limits, 401, 500, capacity, model not found, compaction, the app server killed, trust, and the rate-limit picker at
  150x45 and 80x24. That gave 114 frames for 0.172 and 113 for 0.173.
- `status-layout.sh`: 24 states each, with production flags and the lab's owned layout.
- `signin.sh`: the empty-profile sign-in menu and the secondary method menu. No sign-in method was chosen.
- Real-CLI e2e (`AGEND_CODEX_E2E=1`, loopback mock, inert auth file, `vitest.config.codex-e2e.ts`): **7/7 on each
  version**. The version gates in `codex-exact-cwd-resume-e2e` and `codex-status-line-e2e` now include 0.172 and 0.173.

## Fixtures

Each version has 50 fixtures: 23 baseline screens, 3 sign-in screens and 24 status states. Each one is the scenario's
last frame, except `busy` (the first busy frame) and `resume-loading` (the first frame of the resume-loading
transient).

`codex-0173-audit.test.ts` checks that each 0.173 fixture's reading equals 0.172's, and pins the readings that matter on
their own:
- idle, busy and loading;
- the quota, auth and model error types;
- the workspace-limit and rate-limit dialogs owning their screens;
- production status layouts reading ready;
- sign-in never being answered automatically.

Normalization rewrote audit paths to `/audit/…` and session ids to synthetic ones, and stripped OSC sequences. The
picker checked that it changed no frame's reading. Codex itself shortens the scratch path on narrow status rows
(`~/.cache/…`); those fragments carry no user name and are left as captured. `sources.json` maps each fixture to its
capture and SHA-256.

The lab's owned layout in main focus at 150 columns reads ready on both versions. That frame is one composer above a
one-line status row: no sidebar is shown. In the 0.171 fixtures, a longer normalized path wrapped that row. Production
always passes `--no-alt-screen`, so it never shows this layout.

Near-limit: only the `weekly` warning matches AgEnD's advisory pattern (`hourly|daily|weekly|monthly`). The `5h limit`
line next to it does not match, the same on both versions; this audit does not change that.

## Release pin

The shipped audited ledger gains 0.173.0. The Windows Runtime pin moves to 0.173.0: the root and win32-x64 tarballs
were downloaded, and each SHA-512 matches the registry. `codex.exe` is at the same path, with an `MZ` header. This is
a static package check, not a run on Windows; the installer still verifies the publisher.
