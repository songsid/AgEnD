---
section: Changed
---
- **A failed usage read no longer changes the AI subscription usage panel (#5714).** When an account's usage can't be read, the panel keeps showing that account's last numbers as they were and tries again in the background. The error or "Couldn't read usage" mark appears only after the account has failed for 15 minutes in a row. If you press ↻ and the read fails, the numbers stay and a short note says the refresh failed. An Antigravity account also keeps its numbers when agy renews its own sign-in.
