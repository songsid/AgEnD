---
section: Fixed
---
- **A usage reading never moves to a recreated account (#5399).** If a Claude account is removed and added again under the same name while its usage is being read, AI subscription usage drops that reading. It never shows the removed account's numbers for the new one. The next read shows the new account's.
