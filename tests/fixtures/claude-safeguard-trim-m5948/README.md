Synthetic recorded transcripts from offline loopback-API runs against Claude Code 2.1.358 (M-5948):

- `2.1.358-interactive-before-cut.jsonl`: interactive session (private tmux, `settings.json` model only, no `--model` flag): Turn 1 normal (`claude-sonnet-5-6`), Turn 2 refusal fallback (`model_refusal_fallback`, `scope: "session"`, `claude-sonnet-5`), Turn 3 follow-up on fallback, stopped via `SIGTERM` (flushing `cost-state`, `last-prompt`, `api-request-route`).
- `2.1.358-interactive-after-note.jsonl`: the same session after cutting at Turn 1's `turn_duration`, resumed interactively without `--model`, taking the one-shot `[system:safeguard-trim]` post-restart note turn on `claude-sonnet-5-6`, and stopped via `SIGTERM`.
- `2.1.358-print-pre-queue.jsonl`: `-p` mode recording where `turn_duration` is absent and Turn 2 begins with `queue-operation` (`enqueue`/`dequeue`) + `api-request-route` + `user`.

All prompts and replies are synthetic placeholders. Large prompt-cache `api-request-blob` / `attachment` rows were omitted and `cwd` normalized to `/workspace/synthetic`.
