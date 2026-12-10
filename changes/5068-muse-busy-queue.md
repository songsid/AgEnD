---
section: Fixed
---
- **A message to a busy muse agent no longer waits for its whole run (#5068).** It goes into muse's own queue and is taken at the run's next step, within seconds. Before, it waited until the run ended, which on muse is often the whole task.
