---
section: Fixed
---
- **A Muse agent no longer risks trusting another computer on its own (#5537).** Muse Code 1.5.1 can ask "Trust this host?" when a session on another computer sends it a message. AgEnD didn't recognise that question, so a message sent to the agent at that moment could have chosen its first option, "Allow once". AgEnD now shows it as a permission request and waits for you to answer it in the agent's terminal, holding messages to the agent until you do.
