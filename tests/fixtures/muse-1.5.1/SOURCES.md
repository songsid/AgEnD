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

## `live/`: the isolated rig run (r1, 12-19)

These come from `tests/fixtures/muse-1.4.28/rig` unchanged, phase `full`. That means `bwrap --unshare-all`, a scratch HOME, a private tmux socket, and the loopback Responses mock with a fake key. No account or network was used.

**1.5.1** captured the echo panes (idle, busy, done, quit, resumed, after Escape) and the single structured question (Down×4, Esc). Then tmux exited ("server exited unexpectedly") at the multi-question case. The rig's later phases, including approvals, didn't run.

**The 1.5.0 control** stopped in its first case: `/quit` was echoed as message text, so the wait for its resume hint timed out.

The approval and multi-question screens are covered statically: the precheck finds every approval and question literal unchanged ("MISSING 0").

`echo-busy` is a turn's first frame. It's a bare `◇ Thinking` with no timer, which AgEnD's busy pattern doesn't read. 1.5.0 draws it the same way, so it isn't new in 1.5.1. It's kept as evidence and followed up on its own card.
