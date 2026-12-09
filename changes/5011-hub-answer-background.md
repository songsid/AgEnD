---
section: Fixed
---
- **A Hub question stays open while the agent's background work runs (#5011).** Before, an agent that handed a question to a background subagent and finished its turn had the question closed, and its later answer was refused. Now the question stays open until that work is done and the agent's next turn ends, for at most 15 minutes. A second Hub question to the same agent waits meanwhile. A question closed because a turn ended without an answer no longer appears in Needs you.
