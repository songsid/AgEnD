---
section: Fixed
---
- **A Claude Code agent's suggested next prompt is no longer read as typed text (#5728).** After a turn, Claude Code can show a suggested next prompt, dimmed, in its message box. AgEnD read it as text someone had typed into the box. AgEnD now ignores that dimmed text and turns those suggestions off for the agents it runs.
