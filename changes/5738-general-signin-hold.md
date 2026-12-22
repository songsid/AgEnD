---
section: Fixed
---
- **General no longer repeats "login expired" and a false "recovered" for every message while its Claude sign-in has expired (#5737).** General can't pause, so each new message tripped the expired sign-in again and the next ready prompt was announced as a recovery. General now waits for the sign-in: you're told once and its messages are held. Once the sign-in works again, it restarts and says so once.
