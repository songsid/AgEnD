# Muse Code 1.5.5-R11585.1

Linux build SHA-256 `cd34211ca3e22a1847108c0ea2631a54f5e682b5c4ccda2312443685cde409af`, against 1.5.4-R11531.1
(`1c0648c6ebae998b31b94e5ff9f5d6779332ec4cd6b61b0e68b273905bb7f8c8`), side by side with
`scripts/manual/muse-version-audit/capture.sh` and `switch.sh`: one container each without a network, private tmux, fresh homes, a dummy
key and the stand-in provider on the container's own loopback. No account, relay or live model. Panes are 120×36, `question-narrow` and
`workspace-narrow` 72 wide.

Only `host-trust-synthetic.pane.txt` is rebuilt: the program's own words above the captured empty box. Muse shows that question only
when a session on another computer of a signed-in account writes through its maker's relay.

## What changed against 1.5.4

* The remote host question: the same words. Its key hint is stored as "Esc to reject" again; 1.5.4 had " to reject" with the key apart.
  That alone made the upstream check say MAJOR.
* The workspace question names MCP servers, and says "load and run".
* `/model` and `/effort` in a running session: the same answers, and the next request carries them.

In both versions alike: an "Auto-review" judge answers an approval before a person does, so the two approval prompts here were taken with
`--approval-judge off`; and a memory note is written without a question.
