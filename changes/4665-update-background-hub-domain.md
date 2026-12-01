---
section: Fixed
---
- **Updates:** On macOS, a Hub running as a background service (one set up over SSH or without a desktop session) can update itself again. Before, the update check looked for the service in the wrong place and fell back to admin-only updates.
