---
name: session-management
description: Session stores, forking, cross-backend session recovery, and auth-pause recovery
roles: [general]
---

## Auth failure (auto-pause)

When AgEnD sees `auth_error` and its token-free auth check does not vouch for the login, it **pauses** that instance (`pausePending` sticky). Auth text on the pane alone (an agent quoting a login message) changes nothing:
- One notification **per login** (a backend, or one of its credential profiles), not per instance — sign in once, and the instances on that login recover.
- Each credential profile is its own login: signing a profile in restores only the instances on it, and an instance without one uses the backend's default login.
- Re-login: `/login <backend>` for claude-code, codex, kiro-cli and grok; `/login <backend> <profile>` for a claude-code, codex or kiro-cli profile. Then wake the affected instance if it is still paused.
- `/login` does not sign in antigravity (Settings → AI accounts & keys → the account → **Connect**), opencode (`opencode auth login` in a terminal) or muse (its own sign-in on the host).
- A Claude profile that runs on a saved token or API key: `/login` is refused; replace the credential in Settings → AI accounts & keys.
- Messages while paused stay in the **queue** — do not re-send.
- After the user re-auths: `wake` / normal wake clears `pausePending`.

## Session recovery: what each backend can do

Verified by running each one, not read from docs.

| Backend | List all sessions | Restore a *specific* session | Read summary only |
|---|---|---|---|
| **kiro-cli** (classic) | ✅ `conversations_v2` | ✅ export → `/chat load` | ✅ `latest_summary` |
| **grok** | ✅ `session_search.sqlite` (FTS5) | ✅ `grok --resume <id>` | ✅ `summary.json` |
| **claude-code** | ✅ list `*.jsonl` in project dir | ✅ `claude -r <id>` | ✅ `custom-title` / `ai-title` line |
| **codex** | ⚠️ no index — parse rollout files | ✅ `codex exec resume <id>` | ❌ must parse the rollout |
| **antigravity** | ❌ index covers ~23%, 2 months stale | ✅ `agy --conversation <id>`, pointed at the right store | ⚠️ `title` empty, use `preview` |

**Restoring a specific session is a manual operator action, not an AgEnD feature.** AgEnD launches each backend on the instance's own session: codex `resume <id>` (the thread for this exact directory; `--last` only as a fallback when the session DB is unreadable and no other codex instance shares the repository), grok `--resume <id>`, kiro its own conversation id, claude-code `--continue` (or `--resume <id> --name <name>` on Claude Code 2.1.76+ when updating an AgEnD/default title while preserving any `/rename` title; only when the instance has a `session-id` marker and the directory has a Claude transcript). To reach any other session someone must drive the pane or the CLI by hand.

**Classic kiro is the exception worth knowing:** its export → `/chat load` works on a **live, idle instance** with no restart. Every other backend needs the instance stopped (or the CLI run manually) because the session is chosen by a launch flag.

## Safety — applies to every backend below

1. **Reads are read-only.** Open SQLite with `readonly` and never write to these databases; they belong to a running CLI, and the `-wal`/`-shm` files are live.
2. **Restore through the CLI's own mechanism** — a resume flag, or kiro's `/chat load`. Never edit a session DB or JSONL to "fix" a conversation.
3. **Confirm the target instance is idle first** (tmux shows the ready prompt). Restoring into a working pane interrupts a turn.
4. Nothing here needs `sudo` or touches another user's files.

---

## kiro-cli

Switching an agent's profile or login and keeping its session → the `credential-profiles` skill (update_instance_config); never resume by hand.

- **Which engine:** `kiro_engine_status` shows it. An entry without `kiro_ui` takes the fleet default, or else classic (`legacy`). A new instance is written with `tui`, unless the fleet default names an engine.
- **An agent's own conversation is the one AgEnD recorded for it,** on either engine. Agents that share a folder each have their own, so the newest one is only a hint. Its record keeps one row per engine, folder and credential profile, and AgEnD resumes the row that matches all three. Match them before you take an id: the engine from `kiro_engine_status` (`legacy` = v1, `tui` = v2), the working directory (symlinks resolved), and the profile from `describe_instance`:
```python
import glob, json, os
for f in glob.glob(os.path.expanduser('~/.agend/kiro-identity/instances/*.json')):
    s = json.load(open(f))
    if s.get('instance') == '<instance-name>' and 'keys' in s:
        for k in s['keys'].values():
            print(k['engine'], k['workingDirectory'], k['credentialProfile'], k['id'])
# credentialProfile: None = the default login (`default` in describe_instance). id: None = a fresh start, not known yet.
```
- **TUI store:** one file per conversation, `<KIRO_HOME or ~/.kiro>/sessions/cli/<uuid>.json`, the same folder for every credential profile. Its `cwd` names the folder. Skip those with `session_created_reason: "subagent"`. The database steps below do not see these.
- **Classic store:** `~/.local/share/kiro-cli/data.sqlite3`, table `conversations_v2`; an agent on a credential profile has its own in that profile's store. Everything below is for these.
  - `key` — the instance's working directory
  - `conversation_id` — session ID
  - `value` — full session state JSON (**same format as `/chat save`**)
  - `created_at` / `updated_at` — epoch ms

**List sessions for an instance**
```python
import sqlite3, os
db = os.path.expanduser('~/.local/share/kiro-cli/data.sqlite3')
cur = sqlite3.connect(f'file:{db}?mode=ro', uri=True).cursor()
cur.execute(
    "SELECT conversation_id, updated_at FROM conversations_v2 WHERE key LIKE ? ORDER BY updated_at DESC LIMIT 5",
    ('%<instance-name>%',)
)
# Newest first: a hint, not proof of whose it is (see the record above). De-duplicate by conversation_id.
```

**Restore (works on a live idle instance — no restart)**
```python
cur.execute("SELECT value FROM conversations_v2 WHERE conversation_id = ?", (target_cid,))
open('<instance-workspace>/restore.json', 'w').write(cur.fetchone()[0])
```
```bash
agend tmux send-keys -t agend:<instance> '/chat load restore.json' Enter
# Success: "✔ Imported chat session state", context % jumps up
```

**Summary without restoring:** the session JSON has `latest_summary` (list; `[1]` is the text) and `history`.

---

## grok

The most capable backend here. It also ships its own manual at `~/.grok/docs/user-guide/17-sessions.md`.

- **Store:** `~/.grok/sessions/<URL-encoded cwd>/<session-id>/`
  - `summary.json` — index entry: summary, timestamps, model, message counts
  - `updates.jsonl` — the authoritative conversation log that drives resume
  - also `chat_history.jsonl`, `plan.json`, `rewind_points.jsonl`, `signals.json`
- **Index:** `~/.grok/sessions/session_search.sqlite` → `session_docs(session_id, cwd, updated_at, title, content)` plus a `session_docs_fts` FTS5 table, so you can full-text search past conversations.

**List / search**
```python
import sqlite3, os
db = os.path.expanduser('~/.grok/sessions/session_search.sqlite')
cur = sqlite3.connect(f'file:{db}?mode=ro', uri=True).cursor()
cur.execute("SELECT session_id, title, updated_at FROM session_docs ORDER BY updated_at DESC LIMIT 10")
# Full-text over conversation content:
cur.execute("SELECT session_id FROM session_docs_fts WHERE session_docs_fts MATCH ?", ('deploy',))
```

**Restore:** `grok --resume <session-id-or-title>` (a UUID is always treated as an ID; anything else matches a title in the current directory). Bare `grok --resume` takes the most recent for that cwd. In the TUI, `/resume` opens a picker that searches conversation content as you type.

**Summary without restoring:** read `summary.json` directly.

> ⚠️ **Titles can be ours, not the user's.** Grok auto-titles from the first prompt, and AgEnD sometimes injects a session snapshot as that first prompt — so a title may read `[system:session-snapshot] ## Previous session…`. Filter that prefix before showing titles to a user, and fall back to `updated_at` + message count.

---

## claude-code

Switching an agent's profile or login and keeping its session → the `credential-profiles` skill (update_instance_config); never resume by hand.

- **Store:** `~/.claude/projects/<path-encoded>/<session-uuid>.jsonl` — **the filename is the session ID**.
- `<path-encoded>` = the absolute cwd (symlinks resolved) with every character except a-z, A-Z and 0-9 replaced by `-`, so the dot in `~/.agend` is too. Over 200 characters, it is cut there and a hash is added; the command below does both.

**List sessions for an instance**
```bash
enc=$(node -e 'const f=require("fs"),p=require("path");let c=p.resolve(process.argv[1]);try{c=f.realpathSync(c)}catch{}let k=c.replace(/[^a-zA-Z0-9]/g,"-");if(k.length>200){let h=0;for(let i=0;i<c.length;i++)h=((h<<5)-h+c.charCodeAt(i))|0;k=k.slice(0,200)+"-"+Math.abs(h).toString(36)}console.log(k)' "<instance-working-dir>")
ls -t ~/.claude/projects/"$enc"/*.jsonl        # newest first; basename = session id
```

**Summary without restoring** — the transcript contains title lines (`custom-title` from `--name` or `/rename`, and auto-generated `ai-title`); take the last one:
```bash
grep -hE '"type":"(custom-title|ai-title)"' <file>.jsonl | tail -1
# {"type":"ai-title","aiTitle":"Review updated instructions","sessionId":"..."}
```
On Claude Code 2.1.76 and newer (host launches), AgEnD passes `--name <display name or instance name>` (capped at 60 columns) so the conversation title is not AgEnD's message headers; any title set with `/rename` is preserved across restarts. A session with neither line is simply untitled — say so rather than inventing a label.

**Restore:** `claude -r <session-id>` (or `claude --resume` for a picker that accepts a search term). `-c` / `--continue` takes the most recent for the cwd — AgEnD launches with it (or `--resume <id> --name <name>` when updating an AgEnD/default title without touching a person's `/rename`) only when the instance has a `session-id` marker and the cwd has a Claude transcript.

> ⚠️ **Check the ID exists before using it.** AgEnD guards `--continue` precisely because resuming a session that isn't there sends claude into a restart loop. Confirm the `<id>.jsonl` file is present in the encoded project dir first.

---

## codex

Switching an agent's profile or login and keeping its session → the `credential-profiles` skill (update_instance_config); never resume by hand.

Restoring works well; **listing is the weak part — there is no index table.**

- **Store:** `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl`
- Line 0 of every rollout is the header:
  `{"type":"session_meta","payload":{"session_id":…,"cwd":…,"timestamp":…}}`

**List sessions for a working directory** — walk the tree and read only the first line of each file:
```python
import json, os, pathlib
root = pathlib.Path(os.path.expanduser('~/.codex/sessions'))
want = '<instance-working-dir>'
out = []
for p in root.rglob('*.jsonl'):
    try:
        head = json.loads(p.open(encoding='utf-8').readline())
    except Exception:
        continue
    if head.get('type') == 'session_meta' and head['payload'].get('cwd') == want:
        out.append((head['payload']['timestamp'], head['payload']['session_id']))
for ts, sid in sorted(out, reverse=True):
    print(ts, sid)
```
It opens many files, but only one line each, so it stays cheap.

**Restore:** `codex exec resume <session-id> "<prompt>"` non-interactively, or `codex resume <session-id>` for the TUI (bare `codex resume` opens a picker). AgEnD launches `codex resume <id>` with the thread recorded for this exact directory; `codex resume --last` is only its fallback (an unreadable session DB, no other codex instance in the repository). On a machine where Codex never ran, a missing session DB means a new conversation, with no warning (#2743). The ID argument also accepts a session *name*.

**Summary:** ❌ none available without parsing. `session_meta` carries only id/cwd/timestamp; to describe a session you must read further `event_msg` lines. Tell the user the timestamp and let them pick, rather than guessing at a topic.

---

## antigravity (agy)

Restore is reliable; **the session list is not — do not present it as complete.**

- **The agent's own store:** `<instanceDir>/agy-home/conversations/<uuid>.db`. It is used when the account's folder holds a sign-in token file, or the agent already has an active `agy-home`. On a resume, AgEnD passes `--conversation <id>` when it has a recorded or pinned id whose database is there.
- **The account's shared store:** used otherwise, by default `~/.gemini/antigravity-cli/conversations/<uuid>.db`. On a resume, AgEnD passes `--continue`.
- A fresh launch passes neither.
- One SQLite database per conversation, in both. The index below sits beside `conversations/`: for an agent with its own store, open `<instanceDir>/agy-home/conversation_summaries.db` instead.
- **Index:** `~/.gemini/antigravity-cli/conversation_summaries.db`, table `conversation_summaries`
  (`conversation_id`, `title`, `preview`, `step_count`, `last_modified_time`, `workspace_uris`, …)

**List (with the caveat below)**
```python
import sqlite3, os
db = os.path.expanduser('~/.gemini/antigravity-cli/conversation_summaries.db')
cur = sqlite3.connect(f'file:{db}?mode=ro', uri=True).cursor()
cur.execute("SELECT conversation_id, preview, step_count, last_modified_time "
            "FROM conversation_summaries ORDER BY last_modified_time DESC")
```

**Restore:** `agy --conversation <conversation-id>`. Verified: it loads the full prior conversation, not just a stub. `-c` / `--continue` takes the most recent. That looks only in the default shared store. For an agent's own store, name its folder too, relative to `~/.gemini` (agy refuses an absolute path), with the variable that makes agy use the sign-in file there:
```bash
home=$(node -p 'require("path").relative(require("os").homedir()+"/.gemini",process.argv[1])' "<instanceDir>/agy-home")
SSH_CONNECTION='127.0.0.1 0 127.0.0.1 0' agy --app_data_dir "$home" --conversation <conversation-id>
```

> ⚠️ **The index is badly incomplete.** Measured on a live machine: 31 conversation databases on disk but only 14 index rows, of which just **7** matched a real conversation — about 23% coverage — and the newest row was **two months old**. Whatever you list, say plainly that it is a partial view and that older or recent conversations may be missing entirely. If the user knows a conversation ID, `--conversation` still works even when the index does not show it.
>
> ⚠️ **`title` is empty in practice** — use `preview` (the first user message) as the label, plus `step_count` for size.
>
> ⚠️ **`agy -p` (print mode) records nothing.** A non-interactive run leaves no conversation behind, so don't expect one to show up afterwards.

---

## Fork (source must be idle)

- **kiro:** `/chat save name.json -f` → `create_instance` → copy workspace file → `/chat load name.json`
- **claude-code:** copy the newest `*.jsonl` into the target's encoded project dir → start (AgEnD adds `--continue` only if the target's instance dir also has its `session-id` marker)
- **grok:** `/fork` inside the TUI branches the conversation into a peer session
- Prefer `replace_instance` when the whole session is poisoned (see instance-lifecycle)
