# Grok 1.0.97 audit (M-4044)

Real Linux x86_64 CLI captures against a local model mock. No real account, credential or Fleet was used, and the
installed CLI (1.0.70 on the audit host) was not changed.

| Binary | SHA-256 |
| --- | --- |
| 1.0.70 (the audit host's) | 22d281c5964c5444147328096ba2a221f3f0874c6858e27c825656a80f6e58e9 |
| 1.0.92 (last audited) | add4d201dbf2c0bd6077a36feb55a76939de30bae48dbb06f16b2307d38ceacb |
| 1.0.97 (this audit) | 35a69ef3d4d480e5c4cae199fe07c39eaa9610cf7a6b5227d77a22f4a2b50270 |

`precheck-1.0.92-1.0.97.txt` is the daily watch's MAJOR verdict (hard=1), with the download paths replaced.

## What the precheck flagged, and what it is

- **"Approve Mode… Subagents are still running. Stop them?"** (the unhinted hard item). The question is not new:
  1.0.70 and 1.0.92 have it too; only a neighbouring string changed. It is grok's answer to **Ctrl+C on a turn that is
  waiting for a subagent** (`spawn_subagent` with `background: false`). Ctrl+C is AgEnD's grok cancel key
  (`GrokBackend.getCancelKey`).
  - **Before this change AgEnD never answered it.** The pane read busy (the spinner behind the modal), with no input box
    and no dialog of its own, and the unrecognised-prompt catch-all only looks at a pane that is not busy. The person's
    Stop did nothing, and messages queued behind the modal.
  - The options are `1 Stop running`, `2 Continue to run` and two "Always" rows. **1.0.70 preselects Stop running;
    from 1.0.92 Continue to run is preselected** and rows 3 and 4 swapped places. Measured on 1.0.97:
    `1` + Enter stops the subagent and the turn; Enter (Continue) cancels the turn and leaves the subagent running;
    Escape closes the modal and stops nothing; a second Ctrl+C acts as Enter does.
  - **Fix (the leader's decision, option A):**
    - Right after AgEnD's own Stop (within `GROK_STOP_ANSWER_MS`, 10 s; the daemon tells the backend through
      `noteCancelSent()`), the modal is answered `1` + Enter, so the subagent and the turn both stop. That is what the
      person asked for, and 1.0.70's default.
    - Opened by anyone else's Ctrl+C (an attached pane), it is held for a person (`holdOnly`, input blocked) and never
      answered.
    - It is recognised by its question, its `1 … Stop running` row and its own legend at the bottom of the pane, never
      by which row is preselected.
- **"rate limit exceeded; sleeping." / "service not ready; poll_ready must be called first"** (hinted). These are the
  AWS SDK's (smithy) internal texts, next to its auth-scheme resolvers and retry classifiers; they are never shown on
  screen. The 1.0.67 audit found the same. No change.
- A background subagent (the tool's default) leaves the pane idle with its composer: `◉ 1 subagent still running`.
  AgEnD delivers the next message and grok answers it (`subagent-bg-new-message`). No change.

## Captures (`panes/`, 120 columns, trailing spaces trimmed)

| File | What |
| --- | --- |
| `stop-subagents-dialog{-1.0.70,-1.0.92,}` | the modal after one Ctrl+C, per version (no suffix = 1.0.97) |
| `stop-subagents-second-ctrl-c{-1.0.70,-1.0.92,}` | a second Ctrl+C |
| `stop-subagents-answer-{1-enter,enter,escape}` | 1.0.97 after each answer |
| `subagent-fg-waiting`, `subagent-fg-escape-hint` | a turn waiting on a subagent; Escape only hints at Ctrl+C |
| `subagent-bg-idle`, `subagent-bg-new-message` | a background subagent: the idle pane, and the next message |

## Rig (`rig/`)

Docker image from `rig/Dockerfile` (node 22 with tmux and git), run `--network none --user 1000`, the binaries mounted
read-only, a fresh HOME, a private tmux socket, a dummy key and `mock.js` on loopback. The mock answers
`use tool please` with `TOOL_NAME`/`TOOL_ARGS`, and never answers a request whose task says `SLOWSUB`, so the subagent
stays running.

```sh
# layout: <dir>/go.sh, <dir>/bin/grok-<v>, <dir>/rig/*, <dir>/out/
./go.sh 1.0.97 "bash /rig/subagent-fg.sh 1.0.97 120 C-c"     # the modal
./go.sh 1.0.97 "bash /rig/stop-answer.sh 1.0.97 stop"        # stop | enter | esc
./go.sh 1.0.97 "bash /rig/subagent.sh 1.0.97 120"            # background subagent
./go.sh 1.0.97 "bash /rig/tools.sh 1.0.97"                   # the tool list and schemas
```
