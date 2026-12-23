---
section: Fixed
---
- **Update and restart notices use the primary General's own thread (#5779).** After the 2.5.0-beta.7 fix, the "update committed" notice and the restart and startup fallbacks could still use another General's thread. They now take both the connection and the thread from the primary General.
