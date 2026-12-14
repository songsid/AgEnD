---
section: Changed
---
- **If an agent's `cli_adapter` names a value this version doesn't have, only that agent stays stopped (#3731).** This can happen after going back to an older AgEnD. Every other agent starts as usual. That agent isn't retried, and its error names the setting and the value. `agend validate` still reports it.
