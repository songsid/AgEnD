---
section: Fixed
---
- **An agent paused for a signed-out account wakes on its new account (#5044).** An agent paused because its account was signed out stayed paused after it was moved to a connected account, and its Needs you item opened Connect for the account it had moved to. Now the pause clears, and the next message wakes the agent on its new account. The Connect Claude Code window also names the account it changes and says when that account is already connected. When Get a token for me signs in but the token can't be saved, it says so and names the agent that was in the way.
