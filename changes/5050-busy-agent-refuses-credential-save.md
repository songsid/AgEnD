---
section: Fixed
---
- **Saving a new Claude sign-in no longer restarts agents when one is busy (#5050).** If an agent that uses the account is busy, the save is refused and nothing changes, so you can try again later. Before, the agents already stopped for the save were restarted. A paused agent no longer blocks the save: it stays paused and uses the new sign-in when it next wakes.
