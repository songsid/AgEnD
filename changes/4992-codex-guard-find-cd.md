---
section: Added
---
- **Codex agents get the same `find … -delete` and `cd` check as Claude Code agents (#4992).** AgEnD denies `find` with `-delete` or `-exec rm`, and `cd` on a variable that may be empty, before a Codex agent's command runs, and tells the agent that AgEnD denied it, not you. The check is a hook in each agent's own Codex settings, which AgEnD marks as trusted for that one hook only, so your own `~/.codex` is unchanged. Codex agents on Windows, or whose settings turn hooks off or allow only managed hooks, don't have it yet.
