---
section: Fixed
---
- **Keep connection alive notices when a Claude sign-in ends while its agents sit idle (#5028).** It used to stop checking a sign-in its agents use, so a login that ended overnight went unnoticed until a message reached the agent. Now it checks every hour without refreshing, asks you to connect the account in Needs you, and holds messages until you do. The Accounts card also says when Keep connection alive is on standby for the agents and when it takes over.
