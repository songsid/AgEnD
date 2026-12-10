---
section: Fixed
---
- **Signed-out Claude agents: messages wait instead of being lost (#5021).** When Claude Code ends an AI account's sign-in ("Login reached its time limit"), the agent now waits instead of looking ready, and Needs you shows "AI account needs connecting" with Connect account, General included. Messages to it wait and are delivered after the account is connected. The message that arrived as the sign-in ended is sent again then, marked as late. After 24 hours, waiting messages show as not delivered. Senders are told why their message waits.
