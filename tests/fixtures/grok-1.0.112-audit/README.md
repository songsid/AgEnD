# Grok CLI 1.0.112 (87734434fd21)

The Linux binary had SHA-256 `ceafd11e39f97a608b7ff467bc7830a4f2102ae5ca2465445f032c12e2233145`.
The captures used a private tmux server in a container with external networking
disabled, disposable homes and a loopback model stub. The panes omit blank
lines and trailing spaces. The first pass recorded 41 panes. This directory
keeps representative samples of each transition.

- At 120 columns a delayed successful turn showed the spinner and one user
  message receipt. Resuming the same session restored the answer.
- A 429 with a six-second Retry-After kept the spinner and stop control
  through the wait. The next request succeeded. A 3,600-second Retry-After
  still showed the same busy state at 22 seconds, the last sample.
- At 80 columns repeated 429s without Retry-After first showed a live retry,
  then a framed rate-limit failure. Only the failure matched the failover rule.
- A subagent receiving 429s showed a retry counter while the parent waited
  with a stop control. Ctrl+C opened the existing stop dialog with Continue
  selected. The log wording about sleeping and vetoing a wait did not appear
  in any of these terminal captures.
- The default session sent /memory as ordinary text to the stub. The
  memory-1 pane documents that control, not a memory menu.

The prompt remains visible during retries. The tests check the daemon's idle
decision on these captures because the prompt alone does not show that a
turn has ended.

## Memory and switch supplement

With `GROK_MEMORY=1`, the invalid-argument help left an idle composer.
Opening /memory drew a panel over the prompt. Pressing t turned memory
off, t restored it and s showed the status. The terminal still showed ❯
throughout. Escape returned to the composer. The fixtures cover this
120-column overlay. Other geometries and fullscreen were not exercised.

The original flat binary mount gave an unknown running version, so the
daemon declined the switch. Mounting the same verified binary at
`/opt/releases/1.0.112/grok` let the production daemon-switch probe
confirm both /model grok-4 high and /effort low. The CLI rejected unknown
model and effort names. This run used the new binary only. The historical
controls come from the existing audit fixtures.
