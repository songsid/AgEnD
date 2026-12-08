---
section: Fixed
---
- **An agent is now always told when AgEnD denies its dangerous command (#4986).** If you sent a message while the command was waiting, the agent got only Claude Code's "user doesn't want to proceed" and could tell you that you had stopped it. AgEnD's notice now reaches the agent once in every case. It suggests moving the files to the trash or recycle bin, or asking you to run the command.
