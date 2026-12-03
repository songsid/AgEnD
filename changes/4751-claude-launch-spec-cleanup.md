---
section: Fixed
---
- **Old Claude launch files no longer pile up:** Each time a Claude agent started, woke up or restarted after a crash, it left a small launch file (`claude-credential-….json`) in its instance folder. AgEnD now removes the earlier launch's file once the new session is running, keeping only the current one, and clears any such files left from before.
