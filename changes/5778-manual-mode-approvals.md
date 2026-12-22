---
section: Security
---
- **With `skipPermissions: false`, tool approvals wait for a person (#5778).** AgEnD now recognises Grok's approval card and offers its choices to a fleet admin. OpenCode 1's permission prompt and Muse's older "Allow this tool" prompt also wait. For OpenCode 1, answer in the agent's View.
- **A message no longer approves an open request (#5778).** `/steer`, or a repeated Enter after a message, could approve a command that Grok was asking about. AgEnD now holds the message while a dialog it knows is open.
- **AgEnD never picks "always" or "for this session" in these prompts (#5778).** When prompts are skipped and Grok, OpenCode 1 or Muse still asks, AgEnD allows only that one request.
- **Trusting the home folder waits for a person (#5778).** This covers Codex and Grok. AgEnD still trusts a single project folder or repository itself.
