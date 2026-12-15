---
section: Fixed
---
- **Linux Runtime accepts CLI profile folders with the usual 0755 permissions (#5285).** It checks the credential file instead. If other users can read or change it, the account stays unavailable and doctor explains why.
