---
section: Fixed
---
- **A message to a busy Muse agent no longer waits for its whole run (#5068).** It goes into Muse's own queue and is taken at the run's next step, within seconds. Before, it waited until the run ended, which on Muse is often the whole task. A long message (over about 900 characters or 29 lines) still waits for the run to end.
