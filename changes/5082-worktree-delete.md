---
section: Changed
---
- **Deleting an agent keeps its uncommitted work unless you choose to discard it (#5082).** When an agent's own worktree has uncommitted changes, the Delete dialogs in the chat and in Settings say how many, and deleting discards them. An agent's `delete_instance` is refused until it commits the work or passes `discard_changes: true`. AgEnD's own files in the worktree don't count, and the branch and its commits always stay. Files git ignores, such as `node_modules`, don't count and are removed with the worktree.
- **An agent may delete the agents it created (#5082).** `delete_instance` now allows the agent itself, General, or the agent that created the target. AgEnD records the creator as `created_by` when an agent calls `create_instance` or `deploy_template`.
