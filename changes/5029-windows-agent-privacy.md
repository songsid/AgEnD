---
section: Fixed
---
- **A Windows agent that can't start safely is now refused up front, with the reason (#5029).** If another Windows account can change the folder AgEnD keeps a Windows agent's files in, AgEnD refuses before creating its topic or folder and says to ask a Windows administrator to check the folder's permissions. It used to create the agent and remove it again seconds later with only "Change could not be applied."
