---
section: Added
---
- **The Hub's audit log can be saved to a file (#6228).** "Export audit log" is a new permission that no role has at first, not even Administrator. Hub administrators can give it to a role, and each change is recorded. The file has codes instead of names and is deleted after 15 minutes. Before going back to an earlier version, remove this permission from every role. Otherwise the earlier version can't read the roles, and permission checks that use them fail.
