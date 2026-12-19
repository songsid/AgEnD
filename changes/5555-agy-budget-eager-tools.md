---
section: Fixed
---
- **Antigravity agents warn before their instructions get cut off (#5555).** Antigravity reads only the first 24,000 bytes of each rules file. The agent's Details page and its startup now warn when its instructions go past that, or when several Antigravity agents share one working directory. Antigravity agents also load the reply and messaging tools from the start.
