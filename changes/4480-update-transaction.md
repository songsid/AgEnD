---
section: Changed
---
- **Safer updates.** With trial updates enabled, `agend update` and Update now first start the new version in a trial with no agents running, and keep it only once it proves healthy. If it doesn't, AgEnD puts the previous version and its data back and restarts it. Messages that arrive during the update wait and are delivered afterwards. A Fleet started by hand, a macOS service install, and a Fleet with request-based contact approvals on keep the previous way of updating. If an update is interrupted, `agend update --resolve` shows what happened and what to do next.
