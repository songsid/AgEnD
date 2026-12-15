---
section: Fixed
---
- **Company-account Fleet connections keep working when the Hub's request list is full (#5302).** Connection requests that were never finished could fill the list for weeks, and real invitations and join codes were refused. When the list is full, the Hub now makes room by removing expired requests that were never finished.
