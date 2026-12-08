---
section: Fixed
---
- **Codex agents no longer stop on "Hooks need review" at every start for hooks you already trusted (#4994).** Codex keeps hook trust per settings folder, and each agent has its own, so a hook you trusted in your own Codex read as untrusted there. AgEnD now carries your trust into each agent's settings without changing your own `~/.codex`. A hook that is new, or changed since you trusted it, still asks. The notice then says to run `/hooks` in your own Codex and restart the agent.
