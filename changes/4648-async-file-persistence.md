---
section: Fixed
---
- Telegram's saved update position and parked-dialog notice records now wait for disk flushes off the Fleet's main thread. Writes keep their order, and shutdown waits for persistence or reports a failure. Authorization and recovery stores keep their existing commit rules.
