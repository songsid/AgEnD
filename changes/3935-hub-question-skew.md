---
section: Fixed
---
- Hub: tolerate small Fleet clock differences when issuing and checking leases, and keep a refused question from disconnecting the whole Fleet. Transient admission errors retry only that question, then show a failed status if they cannot recover.
