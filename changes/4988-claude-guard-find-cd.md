---
section: Added
---
- **Claude Code agents can't run `find … -delete` or `cd` on an empty variable (#4988).** Claude Code's own check catches only `rm`, so a command like `cd $DIR; find . -type f -delete` with `$DIR` empty could wipe a home folder. AgEnD now denies `find` with `-delete` or `-exec rm`, and `cd` on a variable that may be empty, before the command runs. It tells the agent that AgEnD denied it, not you. `cd "${DIR:?}"`, literal paths and an ordinary `find` still work. The check is in each agent's own settings, so your own Claude settings and hooks are unchanged.
