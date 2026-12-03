---
section: Fixed
---
- **Accounts:** a Claude account signed in with a saved setup-token or API key can now be chosen for an agent, in Settings and in New agent, and switched to from chat. Before, it was refused as "not signed in" when the account's own Claude login had ended, even though agents start on the saved credential. A saved credential that was rejected the last time it was used is still refused.
