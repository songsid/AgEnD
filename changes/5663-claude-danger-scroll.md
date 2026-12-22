---
section: Fixed
---
- **A dangerous command too long for Claude Code's card no longer leaves the agent waiting (#5663).** AgEnD didn't see Claude Code's confirmation when the command scrolled inside the card, so the agent sat at it. AgEnD now answers it No, as it does for other dangerous commands, or keeps it for you when it can't tell what the card is.
