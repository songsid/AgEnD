---
section: Fixed
---
- **Keep connection alive refreshes an idle agent's rejected Codex sign-in, even when the agent has old unconfirmed deliveries (#5022).** Before, any delivery AgEnD could not confirm made the agent look busy for good, so the sign-in stayed rejected until someone messaged the agent. Switching an agent's account no longer waits on such an agent either.
