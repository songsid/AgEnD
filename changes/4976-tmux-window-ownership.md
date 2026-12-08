---
section: Fixed
---
- **Agents no longer close each other's windows when the Fleet restarts (#4976).** When the Fleet started on a new tmux server, an Agent could close another Agent's new window, so several Agents crashed and restarted. AgEnD now drops the old window numbers and checks that a window is the Agent's own before closing it.
