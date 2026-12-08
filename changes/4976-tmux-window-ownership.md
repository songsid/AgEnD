---
section: Fixed
---
- **Starting an Agent after a Fleet restart keeps other Agents running (#4976).** When the Fleet starts on a new tmux server, AgEnD clears old window IDs and checks which Agent a window belongs to before closing it.
