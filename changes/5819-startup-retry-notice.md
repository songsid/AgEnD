---
section: Fixed
---
- **The "failed to start" notice goes away once the agents have started (#5819).** When an automatic retry works, AgEnD deletes the notice. If only some agents have started, the notice names the ones still failing. Before, it stayed in General after everything was running again.
