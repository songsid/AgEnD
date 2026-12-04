---
section: Fixed
---
- **Claude Code, agents that ask before acting:** if your own Claude settings choose `acceptEdits` or `plan` as `permissions.defaultMode`, the agent now starts in that mode instead of manual mode. With no mode set, or with `auto`, it still starts in manual mode.
- **Claude's "Make auto mode your default permission mode?" question:** when your Claude user settings choose plan or accept-edits mode, AgEnD now answers "No, keep plan mode" or "No, keep accept edits" for you, as it already did for "No, keep manual mode". Before, the agent waited at the question until someone answered it.
