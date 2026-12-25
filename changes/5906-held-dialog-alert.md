---
section: Fixed
---
- **A prompt Claude Code is waiting on now reaches you sooner (#5906).** If AgEnD won't answer a prompt and there are no buttons for it in the chat, you get an alert after about 10 seconds instead of a minute. The alert shows the question, and AgEnD reminds you after 15 minutes and then every hour until it's answered. The five-minute queue warning now names the prompt in plain words too.
- **AgEnD now declines a dangerous command that's too long for Claude Code to show in full (#5906).** AgEnD does this only when it can read Claude Code's own danger warning. It asks the agent to rewrite the command, and tells you what was declined and why.
