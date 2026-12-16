# Codex 0.178.0 terminal audit (M-4645)

The binary precheck lost both contiguous release-notes strings. The tagged
[update prompt](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/tui/src/update_prompt.rs)
builds the label and linked URL as separate spans. Its source is identical
to 0.177.4. The terminal row is what AgEnD reads.

## Reproduction

Use the [Codex audit rig](../../../scripts/manual/codex-version-audit/README.md)
in an offline Linux x64 container with scratch homes, private tmux sockets
and a loopback Responses mock. The npm Linux executable SHA-256 was
`fd1a66f8a2b9da897fab5da8918ed8fa34c821e16ab15c1ecf3dc82dce89d3f4`.

- For the installer only, set `CODEX_MANAGED_BY_NPM=1` and cache a synthetic
  newer version (9.9.9) in a scratch `version.json`. Capture at 80 and 150
  columns without sending keys. Production launches disable this check.
- Use `GEN_ASK=1` with the production command generator. The Configuration
  tab of `/status` shows “Workspace (Ask for approval)” on both fresh launch
  and exact-directory resume.
- Capture `busy` during a `wsspend` turn and `workspace-limit` at its prompt.
  The prompt blocks delivery and matches the Escape handler. Resume that
  thread after dismissing the prompt. The loading frame holds input even
  though a composer is visible. The resumed pane lacks a Context item and
  passes the stable idle check used by the exact-directory E2E.
- For `idle`, use a separate nudge-enabled launch with the mock's `near`
  mode. The mock model shows two remaining-quota warnings and no model switch
  picker. Session IDs are synthetic and trailing blank rows are trimmed.

Replay the captures from the repository root with
`npx tsx scripts/manual/codex-version-audit/classify.ts each tests/fixtures/codex-audit-0178/*.pane.txt`.
