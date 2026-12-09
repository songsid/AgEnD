# Sub-topic chats: branch a conversation into a child chat (M-4284)

Status: design for review. Nothing here is built. The leader and the user review it before any build card starts.
Base read: `release/2.3.5-alpha` @ `ea527ca71`.

## 1. The need

From an agent's conversation, a person branches a sub-topic into its own chat and talks there, as Claude desktop
does with a new session. A CLI's own subagents don't fit, because a person can't talk to them: they report only to
the turn that started them, and the web shows them read-only (the Subagents row, `docs/design/subagent-row.md`).

The child is the same agent, cloned. It works in the same folder (or a worktree of it), with the same AI account and
tool set, and never more. It starts from a summary of the parent conversation plus the sub-topic's brief. It has its
own web sub-chat and its own Discord thread. When it's done, its conclusion goes back to the parent and its record is
kept, so it can be reopened.

Background: the 12/9 review of nested, disposable sessions (#4459), whose "temporary helper" had no chat surface.
This design is the other half the user asked for: a helper a person can step into.

## 2. Decisions in one place

| # | Decision | Proposed |
|---|---|---|
| D1 | What a child is | A normal AgEnD instance with `parent` set. Not a second conversation inside the parent's pane: one pane runs one CLI conversation, and the child must run while the parent works. |
| D2 | Who starts one | The person (web, Discord), or the agent proposes and the person confirms with one click. An agent never starts one alone. |
| D3 | Authority | Parent's backend, model, AI account, tool set and `project_roots`, never above. Depth 1: a child can't start sub-topics or create agents. Never shared on the Hub. |
| D4 | Context | The parent's summary plus the brief, written into the child's first message. No session fork in the first build (§6). |
| D5 | Surfaces | Web: nested under the parent. Discord: a thread under the parent's channel. Telegram: none, so sub-topics don't flood Telegram with topics (user decision 12/10). |
| D6 | End | The person closes it, which runs one conclusion turn that goes back to the parent. Or it archives after idle, with no conclusion turn. The record stays and can be reopened. |
| D7 | Folder | Same folder for a discussion; its own worktree when it will change files. Chosen at start (§8). |
| D8 | Caps | 3 open per agent, 10 open per Fleet, 20 archived per agent. Running children count under `warm_cap`. |
| D9 | Usage | Shown and capped under the parent: usage report and `cost_guard` roll up to the parent. |

## 3. Phase 0: gaps to close first (useful on their own)

From the 12/9 review, still open after #5014:

1. **No creator on an instance.** #5014 added `deployed_by`, written only by `deploy_template`. Generalise it to
   `created_by`, written by `create_instance` from the caller (`originCaller` in `handleCreate`, today used only for
   the tool-set cap and `inheritContactOrigin`) and never from tool arguments. `teardown_deployment` reads `created_by`
   (keeping `deployed_by` as an alias for existing entries).
2. **A creator can't delete what it made.** `delete_instance` allows only self or General. Add: the instance's
   `created_by`.
3. **Deletion force-removes the worktree.** `lifecycle.remove` runs `git worktree remove --force` with no dirty check,
   then `rm -rf` on failure. Change:
   - before removal, check `git status --porcelain` (tracked and untracked) in the worktree;
   - dirty on an automatic path (archive retention, orphan cleanup, a parent's deletion): keep the worktree, raise
     Needs you, and delete the rest;
   - dirty on an explicit `delete_instance`: refuse with the file count, unless the call says `discard_changes: true`.
     A person's dashboard delete asks first.
   - Commits on the worktree's branch are safe either way: `git worktree remove` keeps the branch.

Effort (agent wall-clock, one dev agent, including review): about half a day.

## 4. Starting a sub-topic

**From the web.** On any message in an agent's chat, a "Branch into a sub-topic" action, plus a "New sub-topic"
button in the chat header. A small form asks for a title, an optional brief, and "It will change files" (off by
default). The branch point is the chosen message.

**From Discord.** `/subtopic title:<…> [brief:<…>] [edits:<bool>]` in the agent's channel. A thread a person makes by
hand under the agent's channel (Discord's "Create Thread") also becomes a sub-topic: AgEnD answers the thread's
first message by starting a child bound to that thread, as if `/subtopic` had been used with the thread's name. Today
such a thread's messages are dropped without a word.

**Telegram.** No `/subtopic`: the feature is absent on Telegram (§7).

**Proposed by the agent.** A new tool, `propose_sub_topic { title, brief, summary, edits }`, posts a card in the
parent's chat with Start and Not now. Only a person's click starts the child; the click is the go-ahead, verified as
any button press is. The agent writes the summary itself, because it has the context.

**Who may start one:** anyone who may talk to the parent in that place (its channel's members, the parent's web
guests at `chat` level or above). Not Hub askers: a Hub answer turn can't propose one (the M-4283 floor already
refuses unknown tools in Hub turns, and `propose_sub_topic` is left out of the Hub rules on purpose).

**What happens on start:**
1. Caps checked (D8). Over a cap: a refusal naming the cap and the oldest idle child.
2. The child instance is created: name `<parent>-sub<n>`, `parent: <parent>`, `created_by: <parent>`,
   `sub_topic: { title, started_by, started_at, branch_message, state: "open" }`, same backend, model, account,
   tool set (capped), `systemPrompt`; folder per §8.
3. The surface is created (§7) and registered for routing.
4. The child's first message: the handoff (§5). Its first turn answers in the sub-chat.
5. The parent's chat gets one line: "Sub-topic started: <title>" with a link. The parent agent is told the same,
   as an ordinary message it may ignore.

## 5. Context handoff

The child starts a fresh CLI session. Its first message holds:

- **The summary.** Agent-proposed: the agent's own summary from `propose_sub_topic`. Person-started: the parent's
  web-chat history up to the branch point, the last 30 messages, capped at 16 KB, quoted as a record (not as
  instructions), with a line saying it is a record of the parent conversation.
- **The brief:** the title and the person's text.
- **The rules of a sub-topic:** this is a branch of `<parent>`; when the person closes it, write a conclusion for
  the parent; don't start agents or sub-topics.

A person-started child doesn't ask the parent agent for a summary. That would cost a parent turn and wait for a busy
parent. The person can ask the child to read more of the parent's history: the child may read its parent's web chat
history (a read granted by `parent`, the same data the person sees).

Why not fork the CLI session: §6.

## 6. Per-backend feasibility

The fresh session with a handoff works on every backend; nothing backend-specific is needed. A fork would give the
child the parent's whole context, which is closer to Claude desktop's "branch", but:

| Backend | Fork on the CLI (local `--help`) | What a fork would need in AgEnD |
|---|---|---|
| claude-code 2.1.340 | `--resume <id> --fork-session` | Sessions are stored per project folder; a child in a worktree has another folder, so the transcript must be copied into its project directory first. Unverified. |
| codex 0.169.0 | `codex fork <SESSION_ID>` | AgEnD gives each instance its own short codex home, so the session file must be copied into the child's. Unverified. |
| grok 1.0.70 | `--resume <id> --fork-session` | Whether sessions are folder-scoped: unverified. |
| kiro-cli 3.3.0 | none (`--resume-id` keeps the same conversation) | A copy of the session files under a new id. Classic → TUI → V3 moves are already one-way forks; a hand-made copy is fragile. Not recommended. |
| opencode, antigravity, muse | not checked | Fresh session only. |

Costs of a fork beyond feasibility: the child pays for the parent's whole context on every turn, inherits a context
near its compaction limit, and could inherit state from a turn that was answering a Hub question.

**Proposal:** fresh session and handoff for every backend in the first build. A "full copy" option for claude-code
(and codex if verified) only if people ask after using it.

## 7. Surfaces

### Web

- The child is an instance, so it already has `/ui/chat/<child>`, history, files and search.
- **Sidebar:** children are nested under their parent (indented, with a branch mark and the title instead of the
  instance name). Open children show; archived ones go under "Archived sub-topics" in the parent's chat menu.
- **Parent chat:** a "Sub-topics" chip in the header with the count and the list. The start line and the conclusion
  card link to the child.
- **Child chat:** a header line "Sub-topic of <parent>" linking back, plus Close and (when archived) Reopen.
- **Org chart and Office:** the child is drawn next to its parent (a small figure at the parent's desk in the Office,
  a dashed node under the parent in the org chart), never as a team member. Hidden when archived.
- **Settings → Agents:** children appear under their parent, read-only except Close and Delete.

### Discord

- A public thread under the parent's text channel, named after the title (100 characters max).
- Needed in the adapter:
  - `createThread(parentChannelId, name, fromMessageId?)`;
  - thread archive and unarchive;
  - routing a thread id to the child (`topic_id` = thread id, `channel_id` unchanged);
  - delete refuses threads today, so it needs a thread branch.
- **Permission:** the bot is invited without "Create Public Threads" (`DISCORD_PERMISSION_BITS` has Send Messages in
  Threads only), and archiving needs "Manage Threads" or being the thread's creator (to verify). New invites add
  Create Public Threads. On an existing server without it, `/subtopic` says what to grant, and the child still runs
  on the web.
- Thread permissions follow the parent channel, so the same people can talk there.
- A member posting in an archived thread unarchives it (Discord does this). AgEnD then reopens the child (§9).

### Telegram

No sub-topics on Telegram (user decision 12/10): the user doesn't want Telegram flooded with topics.

- No `/subtopic` command. An agent's proposal card shows in its web chat only, not in its Telegram topic.
- A child opens no Telegram topic. Its messages are not mirrored to the parent's Telegram topic.
- A person who uses the agent on Telegram and also opens the web sees and uses the agent's sub-topics there, as on
  a web-only Fleet.

### Web-only Fleets

Web only; nothing else changes.

## 8. Folder and isolation

**Discussion child (default):** works in the parent's folder. Two problems must be solved first:

- Usage tracking: two instances with the same working directory are marked "shared" and neither is analysed
  (`cache-service.ts`). Attribution must move to the child's own session id, or the parent's usage disappears while
  a child is open. This is required work, not optional.
- Per-folder backend state: grok instances in the same folder share the project's MCP config (#1411), and other
  backends may keep per-folder state too (to verify per backend). Children on such a backend get their own worktree
  even for a discussion.

**Editing child ("It will change files"):**
- Its own worktree, `<repo>-<child>`, on a new branch `sub/<parent>/<slug>` from the parent's current HEAD, using
  the existing `branch` path in `handleCreate`.
- On close or deletion, the worktree is removed only when `git status --porcelain` is empty. Otherwise a Needs you
  card: "Sub-topic <title> has uncommitted changes in <path>", with Keep, Commit to the branch and Discard. Discard
  only on a person's click. The branch is always kept.
- Dependencies (`node_modules` and similar) aren't in a new worktree. The handoff says so, and the child installs
  what it needs. No automatic link: linking `node_modules` has destroyed a target before.

A non-git folder can't have a worktree: "It will change files" is refused there with a reason, and the person chooses
a discussion child or a copy.

## 9. Lifecycle

States: `open` (running or paused), `closing`, `archived`, deleted.

- **Close** (person: web Close, `/subtopic close` in the thread, or the agent proposing it with a click):
  1. `closing`, persisted;
  2. one conclusion turn: "Write the conclusion of this sub-topic for <parent>: decisions, results, open points";
  3. the conclusion goes to the parent's chat as a card ("Sub-topic closed: <title>" + text + link) and to the
     parent agent as an ordinary message;
  4. the child pauses, its thread or topic is archived, state `archived`, worktree check (§8).
  - If the conclusion turn fails or times out (10 minutes), it closes anyway and the card says there is no
    conclusion.
- **Idle:** after 24 hours with no message, archived without a conclusion turn (no model cost). The parent's chat
  gets one line saying so.
- **Reopen:** a person posts in the archived thread or topic, or clicks Reopen. The child wakes and resumes its own
  session (the existing pause → wake path), state `open`. Caps are checked again.
- **Retention:** archived children are deleted after 30 days, or when over the archived cap (oldest first). The
  deletion uses the Phase 0 clean-only rule; a dirty worktree raises Needs you. The parent's chat keeps the
  conclusion card and a link to the archived web history (kept in the parent's archive, §10).
- **Parent deleted:** its children are closed without a conclusion and deleted by the same rule.
- **Parent paused:** children run on; they never need the parent.

## 10. Usage, caps and records

- **Usage report:** children are folded under their parent (a `parent` group in `usage-report`, as teams are
  grouped today). On a child's deletion, its usage ledgers are merged into the parent's lifetime totals before
  `rmSync(instanceDir)` removes them.
- **Cost guard:** the parent's `daily_limit_usd` covers parent + children; reaching it stops the children first,
  then the parent.
- **Caps (D8):** open children per agent and per Fleet, archived per agent. Running children count under `warm_cap`
  like any agent, so a wake may pause the least-recently-used.
- **Records:** the child's web history moves into the parent's archive folder on deletion, under the sub-topic's
  title, so the parent's search finds it. The Log records start, close, archive, reopen and delete.

## 11. Restart and orphans

At fleet start:

- An open child whose parent is gone: archived, and deleted by the retention rule. Needs you if its worktree is dirty.
- A child in `closing`: the close finishes (conclusion turn again, or no conclusion if it already failed once).
- A child whose thread or topic is gone (deleted by hand): archived as web-only. Its record stays.
- A child whose parent's channel is gone (threads go with it): the same.
- Paused and archived children stay paused (the existing start path already leaves paused instances out).

## 12. Security notes (for Fable)

- A child never holds more than its parent: tool set capped as `toolSetGrantRefusal` does, same `project_roots`,
  same contact origin (`inheritContactOrigin`), never shared on the Hub, depth 1.
- `parent` and `created_by` are written by the Fleet, never from tool arguments.
- A child's messages are never a person's approval, as with any agent.
- The person-started handoff quotes chat history as a record. It must not be able to inject Fleet headers. It goes
  through the same labelling as forwarded text.
- Hub turns can't start or propose sub-topics (M-4283 floor).

## 13. Phases and effort

Agent wall-clock for one dev agent, including reviews:

| Phase | Scope | Effort |
|---|---|---|
| 0 | `created_by`, creator may delete, clean-only worktree removal | ~0.5 day |
| 1 | Child instances on the web: `parent`, start from the web and by proposal, handoff, Close with conclusion, idle archive, reopen, caps, depth, restart reconcile, sidebar nesting, usage attribution by session id | ~2 days |
| 2 | Discord threads (create, route, archive, reopen, the permission and its notice); `/subtopic` | ~1 day |
| 3 | Editing children: worktree, the uncommitted-changes card | ~0.5 day |
| 4 | Org chart, Office, usage and cost-guard roll-up, history moved into the parent's archive | ~1 day |

About five agent-days over five PRs. Phase 1 alone is useful: web sub-chats with conclusions.

## 14. Open questions for the user

1. **Folder:** a discussion child in the parent's folder by default, with "It will change files" for a worktree. Or
   a worktree for every child in a git repo, which is safer but slower to start and without installed
   dependencies?
2. **Telegram:** decided 12/10: web and Discord only; on Telegram the feature is absent (§7).
3. **Defaults:** 3 open per agent, 10 per Fleet, archive after 24 hours idle, delete 30 days after archiving.
4. **Discord threads made by hand** in an agent's channel become sub-topics automatically (proposed), or only
   through `/subtopic`?
5. **Closing:** should the conclusion also wake the parent agent to act on it, or only inform it (proposed: only
   inform; the person decides what the parent does next)?
6. **Full copy (fork)** later for claude-code, or never?

## 15. Strings

Every label above is a draft. Before any build, the user-facing strings go to the leader for copy:
- the web actions, form, chip, header lines and cards;
- `/subtopic` help and refusals;
- the cap and permission refusals;
- the Needs you card;
- the handoff and conclusion prompts.
