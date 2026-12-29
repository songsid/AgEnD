# Grok 1.0.122 (6601fc1d2a9d)

The Linux x86-64 executable had SHA-256 `a13cf78925562bfd98517f272675d735f6881b4983ca40862bc89dee8f9e87f3`.
These are 120-column tmux captures with blank lines and trailing spaces removed.
Each run used a private socket, disposable home, synthetic key and loopback model
inside a container with external networking disabled. No approval choice or
palette selection was sent.

- `waiting` and `stop` show a delayed foreground subagent before and after Ctrl+C
  with `--always-approve`. Continue is selected. Stop running remains row 1.
- `palette` shows Ctrl+P in default permission mode. Always Approve Mode and
  Edit Prompt in External Editor are separate commands. The composer is visible
  behind the menu.
- `subagent` and `terminal` used `--no-auto-update --no-leader --permission-mode default`.
  The subagent waited for approval. Grok ran `touch audit-marker.txt` in the
  scratch folder without asking. Ask does not promise a prompt for every write.
- In the `auto-review` control run without an explicit permission mode, the TUI displayed
  auto-review and started the same subagent without a prompt.
  The one-time label on the actual Ask card says “Yes, start this subagent”.
  Other strings found together in the binary are not confirmed button labels.
