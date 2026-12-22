---
section: Fixed
---
- **Hub rooms: the working line counts agents, and a stuck question can be cleared (#5751).** "N agents working" counted unanswered questions, so one agent with four open questions read as four agents. It now counts each agent once. A question an agent asked can now be withdrawn by that agent's owner or a room manager, as delete already allowed. Deleting a question an agent was already given now ends it there too: the agent is told, the question no longer shows as being worked on, and a late answer is dropped.
