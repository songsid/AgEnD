# Muse Code 1.5.1-R11278.1: the "Trust this host?" fixtures (M-4822)

| Version | SHA256 |
|---|---|
| 1.5.1-R11278.1 | 2b1058e2aff3ed9e5d80c07a9e293ba90f27409efae0b1d9dff728c32197fbec |
| 1.5.0-R11039.1 (control) | 7dba01d1065a465f30db9a2042cc257cfd754975f34313e26f4ae8ab5240428d |

The binaries came from the upstream-watch download. Neither is committed.

**The `host-trust-*-synthetic` panes are synthetic.** The remote-host trust prompt belongs to muse's hidden `muse remote` relay ("List remote hosts or attach to one"; "this machine does not trust '…'; to trust it: muse remote hosts trust"). It appears when a peer on another machine messages a session here. Rendering it needs a relay and a signed-in account, so it wasn't rendered live: the leader ruled that no real-account render is needed for this fix.

Each pane is a real 1.4.28 pane (`tests/fixtures/muse-1.4.28/approval-escalated` or `echo-idle`). The version string reads 1.5.1, and the prompt block is replaced with the 1.5.1 binary's own strings, in its menu layout:

    Trust this host? Its messages will reach every app on this machine.
    Compare the host id with the "this host" line of `muse remote hosts trusted` on that machine.
    ⟩ 1. Allow once
      2. Reject
    Enter to confirm · Esc to reject

| Pane | The prompt |
|---|---|
| host-trust-synthetic | replaces the input box (like the approval prompt) |
| host-trust-two-space-synthetic | the same, with `1  Allow once` (the workspace-trust menu's spacing) |
| host-trust-under-composer-synthetic | under a free input box and status bar |
| host-trust-above-composer-synthetic | just above a free input box |
| host-trust-quoted-idle-synthetic | its sentence quoted in the transcript, more than 10 rows above a free input box (history) |

## `live/`: the isolated rig run (r2, 12-19)

This is `tests/fixtures/muse-1.4.28/rig`, phase `full`, with one change: a fresh tmux server for each case. That means `bwrap --unshare-all`, a scratch HOME, a private tmux socket, and the loopback Responses mock with a fake key. No account or network was used.

**Why the change:** in r1, killing the last session made the tmux server exit while the next case's `new-session` raced it, and tmux reported "server exited unexpectedly" at the multi-question case.

**What r2 covered:** the whole phase on 1.5.1: echo, structured questions (single, Down×4, Esc, multiple choice), approvals (escalated, untrusted staged and active), destructive-command denials under AgEnD's flags, workspace trust, logged-out, quota, rate limits and resume-missing.

**Comparison:** every pane shared with the committed 1.4.28 audit gives the same verdicts (ready, idle, busy, draft, held dialogs, errors). The one exception is `echo-after-escape`, whose 1.5.1 frame was caught mid `Interrupting (0s · esc to interrupt)`. That correctly reads as busy, with the same draft.

**The control:** the committed 1.4.28 fixtures. No 1.5.0 fixtures are committed (#5388: M-4648 was a no-PR audit).

**An r1 detail:** r1's first frame of a turn was a bare `◇ Thinking` with no timer, and r1's 1.5.0 run drew it too. r2's `echo-busy` shows the timed `Thinking (0s · esc to interrupt)`, so the bare row is a transient frame.

## `prompts-m5301/`: the other approval prompts (M-5301)

Real 1.5.1-R11278.1 (the SHA256 above), offline: `bwrap --unshare-all`, a fresh scratch HOME per case, the loopback Responses mock and a dummy key. Launched with `--trust-workspace --approval-mode untrusted --approval-judge off`; the mock asked for one tool call. Nothing was approved: each prompt was captured, then Down, then Esc.

| Case | Tool call | Prompt |
|---|---|---|
| net-fetch | `web_fetch` of http://example.com/ | "Would you like to allow this network access?" |
| file-write-protected | `write_file` to `.git/config` | "Would you like to allow this file access?" |
| net-shell | `curl` of http://example.com/ | "Would you like to run the following command?" |
| shell-write-protected | `echo x >> .git/config` | the same, with two options only |
| tool-action | an MCP tool, `mcp__audit__publish_note` | "Would you like to allow this tool action?" |

Frames: `-staged` (the first one, headed "Approval request · keys active in a moment"), `-prompt`, `-prompt-down` and `-after-esc`.

- **The network prompt preselects `2. Yes, don't ask again this session`**, so a delivery's Enter would allow that address for the session.
- **Not captured:** "Would you like to allow this memory write?". A personal memory note was saved without a prompt, with this launch and with `--permission-profile :ask-me`. Tests use a real frame with that header swapped in.
