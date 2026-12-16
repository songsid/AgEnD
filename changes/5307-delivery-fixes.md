---
section: Fixed
---
- **Cancelling while an agent runs its pre-task command no longer stops its later messages (#5307).** With `pre_task_command` set, a cancel at that moment left the agent's later messages waiting until a restart. An agent is also no longer reminded to answer a message that was marked not delivered.
