---
section: Fixed
---
- **A message sent while an agent is starting is no longer lost when AgEnD stops (#5184).** A message you sent while the agent was still starting, or waiting at a prompt, was dropped if AgEnD stopped, restarted or updated before delivering it. Now the agent gets it once after it starts again. If it can't be delivered, it's marked not delivered and you're told in the chat. An update also waits for such a message instead of treating the agent as idle.
