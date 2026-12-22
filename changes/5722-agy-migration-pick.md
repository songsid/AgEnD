---
section: Fixed
---
- **Antigravity agents keep their own conversation when they move to their own folder (#5722).** After the update, an Antigravity agent could come back in an old conversation instead of the one it was using, most often the second and later agents. AgEnD now takes the conversation Antigravity itself recorded for that folder, and its fallback search is no longer misled.
