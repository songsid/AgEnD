---
section: Fixed
---
- An agent's broadcast no longer goes to every running agent by mistake. A misspelt argument is refused with the arguments the tool takes, and a broadcast with no team, targets or tags is refused unless it says `all: true`; nothing is sent either way. The reply says whom it went to and how many. On the agent command line, everyone is `broadcast "message" --all`. Deleting an agent with a misspelt option is refused too, instead of deleting its chat topic; on the agent command line, `delete NAME --keep-topic` keeps it. A schedule an agent creates or changes with a misspelt option (for example `silent`) is refused instead of posting to the chat.
