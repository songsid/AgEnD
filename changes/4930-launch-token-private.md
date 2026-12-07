---
section: Security
---
- **The Fleet's connection key stays private for OpenCode and Antigravity agents (#4930).** The key no longer appears in the project's `opencode.json` or in the agent's environment, so the tools and commands the agent runs no longer inherit it. The next start cleans the key out of existing `opencode.json` files.
