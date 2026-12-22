---
section: Fixed
---
- **Kiro 3.13.0 agents no longer show a session-id warning at every start (#5716).** Kiro CLI 3.13.0 answers `/session-id` on one line, which AgEnD didn't read, so each Kiro agent launch warned that no id was printed. AgEnD now reads it.
