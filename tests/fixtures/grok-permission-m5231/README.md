# Grok's tool-approval card (M-5231)

Real panes of Grok 1.0.46 and 1.0.70 at 120 columns, started without `--always-approve` in a container with `--network none`, an empty HOME, a dummy key and the model mock of `../grok-1.0.77-audit/rig`.

- `*-card`: the card as it opens. 1.0.46 preselects "don't ask again for anything"; 1.0.70 preselects "Yes, proceed".
- `1.0.70-down-1`, `-down-2`: after one and two Down keys. Up and Down move one row; at the last row Down does nothing.
- `1.0.70-unfocused`: after Escape. The card stays, and arrow keys no longer move its choice until Tab.
- `1.0.70-after-once`, `1.0.70-after-reject`: after Enter on "Yes, proceed" (the command ran) and on "No, reject" (it did not).

A pasted text did not reach the card. Enter chose the marked row, so a delivered message (paste, then Enter) approved the command on both versions.
