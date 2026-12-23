# Muse Code 1.5.4-R11531.1

Linux build SHA-256 `1c0648c6ebae998b31b94e5ff9f5d6779332ec4cd6b61b0e68b273905bb7f8c8`.
Captured with private tmux sockets and fresh homes in a network-disabled container.
The fixture driver uses the echo provider and the loopback Responses stand-in from
`../muse-1.4.28/rig` with a dummy key. Panes are 120×36 except for the 72-column picker and
question. Trailing padding is stripped. No account, relay or live model was used.

Only `host-trust-synthetic.pane.txt` is synthetic. The 1.5.4 binary contains
“Enter to confirm · ” and “ to reject” next to the remote trust question.
A signed-in peer is needed to render it. The fixture places the known host
menu above the captured empty composer and leaves the key slot blank to
exercise a partial redraw. The key shown by a live relay is unverified.

## What changed

* The 1.5.1 fresh echo launch in `../muse-1.5.1/live/echo-idle.pane.txt` showed
  a theme tip and went straight to the composer. On 1.5.4 the picker blocks
  startup. It appeared at 120 and 72 columns, even with a pre-existing synthetic
  settings.json (schema version 1, empty mcpServers, with or without a model).
  Skipping with Escape and saving the default with Enter were tested in separate
  scratch homes. Both reached the composer and neither showed the picker on
  relaunch in the same home.
* Echo used a 3200 ms delay. The first busy frame has no timer. The reply
  appeared during Double checking, then Escape left a draft. The mock text
  turn completed. The untrusted shell approval was left untouched.
* The mock requested single, multiple and two-page input. The two-page case
  advanced to review without submitting. The mock then returned 401, 402 and
  429 separately. The last 429 frame is still retrying, not exhaustion.
