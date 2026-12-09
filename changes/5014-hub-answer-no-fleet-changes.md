---
section: Fixed
---
- **A shared agent answering a Hub question can't change your Fleet (#5014).** While it answers, it can't create or change agents, teams, schedules, shared rules, task cards or settings, read your Fleet's private details, post in your chats, pass on your approvals, or message every agent. Before, some Fleets only stopped its messages to other agents. `teardown_deployment` now works only for General or the agent that deployed it, and only General can tear down a deployment made before this update.
