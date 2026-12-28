---
section: Changed
---
- **Busy agents get follow-up messages sooner (#6059).** On verified versions of Antigravity and Grok, a message sent while the agent is working goes straight to the CLI's own queue instead of waiting for the turn to end. On Grok, messages already handed to the CLI still run after Stop.
