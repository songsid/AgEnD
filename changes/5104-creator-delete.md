---
section: Added
---
- **An agent may delete the agents it created (#5104).** `delete_instance` now allows the agent itself, General, or the agent that created the target with `create_instance` or `deploy_template`. AgEnD writes this record in fleet.yaml itself, and Settings can't change it.
