---
section: Fixed
---
- **Keep connection alive** in Settings → Accounts now refreshes a Codex account whose login was rejected or expired while the agents on it sit idle. Before, it skipped any account in use, so the login stayed broken until someone sent an agent a message. If the refresh is refused, **Needs you** asks you to sign in again. This needs Codex 0.169.0 or later (#4965).
