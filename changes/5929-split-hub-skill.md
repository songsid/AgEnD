---
section: Changed
---
- **Agents read less to answer a question about the Hub (#5929).** The built-in `hub` skill is now three: `hub` for using a Hub, `hub-share-agents` for connecting a Fleet and sharing its agents, and `hub-admin` for running a Hub. An agent loads only the part it needs, which is less than half of what it read before.
