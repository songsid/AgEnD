---
section: Fixed
---
- **Agents:** an agent that runs on a saved Claude setup-token or API key is no longer paused with a false "Claude login expired" alert when sign-in words show up on its screen. AgEnD now checks the saved credential the agent actually uses, not the account's own Claude login, which is often ended on such an account. A saved credential that was rejected the last time it was used still raises the alert.
