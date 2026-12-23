# Sub-topic chats: branch a conversation into a child chat (M-4284)

Status: decided (user, 12/10), for the 2.5 line. Nothing here is built yet. The build slices follow §13.
Base read: `release/2.3.5-alpha` @ `2251d1593`.

Revision 3 (12/10) records the user's answers to §14: fleet decisions `e941c981` (all six as recommended) and
`dd10251d` (card sub-chats get their own per-agent switch, off by default). The answers are folded into the sections
they touch, and §13 shows phase 1 versus phase 2.

Revision 2 (12/10) adds a colleague's input on #4459:
- the card-bound mode (§4.1);
- workers may open sub-topics (§4);
- every child in its own folder, because every backend resumes by folder (§6, §8);
- untracked skills and `soul.md` in the child's folder (§8.1);
- uncommitted work: ask, never commit by itself (§8).

## 1. The need

From an agent's conversation, a person branches a sub-topic into its own chat and talks there, as Claude desktop
does with a new session. A CLI's own subagents don't fit, because a person can't talk to them: they report only to
the turn that started them, and the web shows them read-only (the Subagents row, `docs/design/subagent-row.md`).

The child is the same agent, cloned. It works in its own worktree of the same repo (or its own folder), with the
same AI account and tool set, and never more. It starts from a summary of the parent conversation plus the sub-topic's brief. It has its
own web sub-chat and its own Discord thread. When it's done, its conclusion goes back to the parent and its record is
kept, so it can be reopened.

Background: the 12/9 review of nested, disposable sessions (#4459), whose "temporary helper" had no chat surface.
This design is the other half the user asked for: a helper a person can step into.

## 2. Decisions in one place

| # | Decision | Decided (12/10) |
|---|---|---|
| D1 | What a child is | A normal AgEnD instance with `parent` set. Not a second conversation inside the parent's pane: one pane runs one CLI conversation, and the child must run while the parent works. |
| D2 | Who starts one | The person (web, Discord), or the agent proposes and the person confirms with one click. In the card-bound mode (D10), the card's assignment is the go-ahead. Otherwise an agent never starts one alone. Any agent may have sub-topics, workers included. |
| D3 | Authority | Parent's backend, model, AI account, tool set and `project_roots`, never above. Depth 1: a child can't start sub-topics or create agents. Never shared on the Hub. |
| D4 | Context | The parent's summary plus the brief, written into the child's first message. No session fork in the first build (§6). |
| D5 | Surfaces | Web: nested under the parent. Discord: a thread under the parent's channel. Telegram: none, so sub-topics don't flood Telegram with topics (user decision 12/10). |
| D6 | End | The person closes it, which runs one conclusion turn. The conclusion goes back to the parent as information: it doesn't wake the parent to act (§9). Or it archives after 7 days idle, with no conclusion turn. The record stays and can be reopened. |
| D7 | Folder | Every child gets its own folder: a worktree in a git repo, else its own empty folder that reads the parent's. The reason: every backend AgEnD runs resumes "the latest conversation in this folder", so two agents in one folder can resume each other's conversation (§6). |
| D8 | Caps | 6 open per agent and 30 open per Fleet (3 and 10 until 12/23; M-5331), pause after 2 hours idle, archive after 7 days idle, delete 30 days after the last activity (#5652). Also 20 archived per agent (design default). Running children count under `warm_cap`. |
| D9 | Usage | Shown and capped under the parent: usage report and `cost_guard` roll up to the parent. |
| D10 | Card-bound mode | Phase 2, right after the web version; phase 1 reserves its fields. Only for an agent whose own "card sub-chats" switch is on (per agent, off by default). One in-progress sub task card = one sub-topic. The assignment is the go-ahead. Both limits apply: the agent's `board_cards_at_once` and the D8 caps. The result goes on the card, and card and chat link to each other (§4.1). |
| D11 | Skills and `soul.md` | AgEnD's own skills are written into the child's folder as for any agent. The parent's untracked skills and `soul.md` are copied in at start, read-only for the child. Changes it wants go in its conclusion, and the parent applies them (§8.1). |
| D12 | Discord threads | Only a thread opened with `/subtopic` is a sub-topic. A thread a person makes by hand stays as today (§4). |
| D13 | Fork | v1 hands over a summary on every backend. A full fork (Claude Code, Codex, Grok) comes later (§6). |

## 3. Phase 0: gaps to close first (useful on their own)

From the 12/9 review, still open after #5014:

1. **No creator on an instance.** #5014 added `deployed_by`, written only by `deploy_template`. Generalise it to
   `created_by`, written by `create_instance` from the caller (`originCaller` in `handleCreate`, today used only for
   the tool-set cap and `inheritContactOrigin`) and never from tool arguments. `teardown_deployment` reads `created_by`
   (keeping `deployed_by` as an alias for existing entries).
2. **A creator can't delete what it made.** `delete_instance` allows only self or General. Add: the instance's
   `created_by`.

   *Items 1 and 2 moved out of PR 1 (#5082) and landed in #5104. The creator is recorded on the agents' own fleet.yaml
   entries in keys only the Fleet writes (`agent_nonce`, `created_by`, `creator_nonce`; Settings and the config tools
   drop them, as they drop `deployed_by`), committed with the create in one save. A nonce per agent keeps a reused or
   replaced name from inheriting authority. Teardown keeps its `deployed_by`-only check.*
3. **Deletion force-removes the worktree.** `lifecycle.remove` runs `git worktree remove --force` with no dirty check,
   then `rm -rf` on failure. Change:
   - before removal, check `git status --porcelain` (tracked and untracked) in the worktree;
   - dirty on an automatic path (archive retention, orphan cleanup, a parent's deletion): keep the worktree, raise
     Needs you, and delete the rest;
   - dirty on an explicit `delete_instance`: refuse with the file count, unless the call says `discard_changes: true`.
     A person's dashboard delete asks first.
   - Commits on the worktree's branch are safe either way: `git worktree remove` keeps the branch.
   - **As built (PR 1, #5082).** Without `discard_changes` nothing is forced:
     1. the agent's own process group has exited. It is ended if need be, but only while it's provably the same group: its leader has the start time read before the stop, or, with the leader provably gone, every process in the group was already in it then. Otherwise the delete refuses with "one of its processes is still running";
     2. the worktree is checked in place;
     3. a marker naming the agent is written beside it;
     4. git locks it (reason `agend-removing`);
     5. it is renamed to `<path>.agend-removing`;
     6. no process may have the copy open (a shell's current folder or an editor's open file; `/proc` on Linux and WSL, `lsof` on macOS), and only then is it checked again, whole. So anything written after that check comes from a process that had the copy open when it was looked for;
     7. only then is it deleted, unlocked and pruned.

     Anything that counts, an open one, or any failure puts it back and refuses. Startup puts back a copy a stop left aside, but only when its `.git` pointer matches the marker, and never deletes one. AgEnD's own files count as AgEnD's by content only: recomputed from the bundled source, or a sha256 recorded when AgEnD wrote them. An initialized submodule counts, even when clean.
   - **Stated limits.** Where the host can't be inspected (another OS, or the inspection fails), or for another user's processes, a process already inside the folder could still write into the copy between the last check and the delete. A `SKILL.md`, the manifest or `core-rules.md` written by an older AgEnD counts as the person's (the delete asks) until the next start rewrites it.

Effort (agent wall-clock, one dev agent, including review): about half a day.

## 4. Starting a sub-topic

**From the web.** On any message in an agent's chat, a "Branch into a sub-topic" action, plus a "New sub-topic"
button in the chat header. A small form asks for a title and an optional brief. The branch point is the chosen message.

**From Discord.** `/subtopic title:<…> [brief:<…>]` in the agent's channel. Only `/subtopic` opens one (user
12/10, D12). A thread a person makes by hand under the agent's channel (Discord's "Create Thread") doesn't become a
sub-topic, and its messages are handled as today.

**Telegram.** No `/subtopic`: the feature is absent on Telegram (§7).

**Proposed by the agent.** A new tool, `propose_sub_topic { title, brief, summary }`, posts a card in the
parent's chat with Start and Not now. Only a person's click starts the child; the click is the go-ahead, verified as
any button press is. The agent writes the summary itself, because it has the context.

**Who may start one:** anyone who may talk to the parent in that place (its channel's members, the parent's web
guests at `chat` level or above). Not Hub askers: a Hub answer turn can't propose one (the M-4283 floor already
refuses unknown tools in Hub turns, and `propose_sub_topic` is left out of the Hub rules on purpose).

**Which agents may have them:** any agent, workers included. A child is the same agent cloned and never holds more
than its parent (§12), so a worker's child gains nothing a worker doesn't have. A dev, which is usually a worker,
can then work several cards at once without a second instance. Depth stays 1: a child has no sub-topics of its own.

**What happens on start:**
1. Caps checked (D8). Over a cap: a refusal naming the cap and the oldest idle child.
2. The child instance is created: name `<parent>-sub<n>`, `parent: <parent>`, `created_by: <parent>`,
   `sub_topic: { title, started_by, started_at, branch_message, state: "open" }`, same backend, model, account,
   tool set (capped), `systemPrompt`; folder per §8.
3. The surface is created (§7) and registered for routing.
4. The child's first message: the handoff (§5). Its first turn answers in the sub-chat.
5. The parent's chat gets one line: "Sub-topic started: <title>" with a link. The parent agent is told the same
   as information, without a turn of its own (the same delivery as the conclusion, §9).

### 4.1 Card-bound mode (D10)

For an agent with several cards assigned at once (the #4459 case: three sub task cards for one dev, with
`board_cards_at_once: 3`). Today the agent has one conversation and works them one by one. Phase 2 (§13).

**The switch (user 12/10, `dd10251d`).** Each agent has its own "card sub-chats" switch, off by default:
- config key `card_sub_chats: true` on the instance; shown on the agent's Settings page beside `board_cards_at_once`;
- off: nothing changes. The agent works its cards in its one conversation, and cards past the limit queue as open,
  as today. `open_card_chat` refuses, naming the switch;
- on: the agent may open a child per extra card, as below. `board_cards_at_once` still caps how many run at once;
- turning it off doesn't close running card-bound children. They end with their cards.

**Start.** With the switch on, when the agent claims a card while it already has one in progress, it opens a child
for the new card:
- a tool, `open_card_chat { card }`, which works only for a sub task card assigned to this agent and claimed by it.
  The assignment is the go-ahead; no person's click is needed;
- two limits apply, and both hold. First, the agent's `board_cards_at_once`: the parent's own in-progress card plus
  its card-bound children never exceed it. `task claim` already refuses past that limit (`checkOneAtATime`), so
  cards over it stay queued as open;
- second, the D8 caps (6 open per agent, 30 per Fleet): card-bound children count toward them like any child, since
  neither decision exempts them. Over a D8 cap, `open_card_chat` refuses, naming the cap. The agent then works that
  card in its own conversation, as with the switch off.

**What the child gets.** Its first message is the card: goal, definition of done, context, state, and the latest
comments, plus the parent's summary if the agent writes one. The card's text is quoted as a record, as the
person-started handoff is.

**Tracking.** The card is the progress record. The child uses the `task` tool on its bound card only, acting for
the assignee: state, log, comments, attachments, `move`. Other cards are refused to it. The Fleet records
`sub_topic.card` on the child and `sub_chat` on the card. The card links to the chat (web, and the Discord thread),
and the chat header shows the card number.

**End.** When the card goes to review or done, its result is the conclusion. The existing notices tell the
dispatcher, as today. No separate conclusion turn is needed, and the child archives.
- Blocked: the question goes to the dispatcher by the existing rules, and the child stays open (paused by the
  usual idle pause, not archived) until the card is answered or sent back.
- Sent back from review: the archived child reopens with the card's reason.
- Cancelled: the child archives with no conclusion.

**Surfaces.** The same as other children. The title is `<card number> <card title>`.

**Phase 2 (user 12/10).** Right after the web version and before Discord. Phase 1 already reserves
`sub_topic.card`, the card's `sub_chat` field, the `card_sub_chats` key (read as off), and the header slot for the
card number, so phase 2 adds no migration. It needs one new piece of authority: a child acting on its parent's card.
The rest reuses existing paths. A person-started child without a card is unaffected.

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

**How each backend resumes today.** Read from the code (`release/2.3.5-alpha`) and from local `--help` (claude
2.1.341, codex 0.169.0, grok 1.0.70, muse 1.4.28, agy 1.5.27):

| Backend | Fork on the CLI | How AgEnD resumes after a restart | Two agents in one folder | v1 |
|---|---|---|---|---|
| Claude Code | `--resume <id> --fork-session` | A bare `--continue`: the newest conversation of the folder's project, in `~/.claude` or the login's profile (`claude-code.ts` ~2434). The saved session id isn't passed. | **Collides.** The parent's next `--continue` can take the child's newer conversation. | Yes, fresh session |
| Codex | `codex fork <id>` | `codex resume <id>` with the newest thread whose cwd is this folder (`codex-session-lookup.ts`). Each agent's `CODEX_HOME` links its sessions to the shared `~/.codex`. | **Collides**, the same way: both pick the newest thread of the folder. | Yes, fresh session |
| Grok | `--resume <id> --fork-session` | `--resume <id>`, but the id saved is the newest session under `~/.grok/sessions/<folder>/` (`grok.ts` ~874). | **Collides**: the saved id can be the other agent's. | Yes, fresh session |
| Muse | none (`muse resume --last` or a session ref) | `muse resume <id>`, with the id taken as the newest session that names this folder (`muse.ts` ~1416). Sessions are shared per user. | **Collides**, as Grok. | Yes, fresh session |
| Antigravity | none (`--continue`, `--conversation <id>`) | A bare `--continue` (`antigravity.ts` ~410), in the user's or the login's agy folder. | **Likely collides.** Whether agy's `--continue` is per workspace is unverified, so it's treated as colliding. | Yes, fresh session |
| Kiro | none (`--resume-id` keeps the same conversation) | Already starts fresh when another agent shares the folder (the "shared-directory" warning). | Safe, but the parent loses its resume. | Yes, fresh session |

The only same-folder check today is codex's `--last` fallback and kiro's fresh start. The usage report also stops
reading both agents' transcripts in a shared folder (`cache-service.ts` "shared").

**Mitigation: a child never shares its parent's folder** (D7, §8). With its own folder, each backend's
"newest in this folder" lookup finds only its own conversation, and the parent's resume and usage are untouched.

An alternative, kept as later work: make every backend resume by an id AgEnD saved (claude `--resume`, agy
`--conversation`, the codex, grok and muse ids taken at first start rather than at each launch). That would make a
shared folder safe, and is worth doing on its own, but it touches every backend's resume path. It isn't needed for
this feature.

**Fork or fresh session.** The fresh session with a handoff works on every backend. A fork would give the child the
parent's whole context, closer to Claude desktop's "branch", but:
- it is possible only on Claude Code, Codex and Grok;
- each needs the session copied into the child's project or home first (unverified);
- the child pays for the parent's whole context on every turn, inherits a context near its compaction limit, and
  could inherit state from a turn that was answering a Hub question.

**Decided (user 12/10, D13):** v1 is a fresh session and handoff on every backend. A full fork for Claude Code,
Codex and Grok comes later, as its own card after the five PRs in §13. It needs the copy into the child's project
or home verified per backend first.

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

Every child gets its own folder (D7). §6 has the reason: each backend resumes the newest conversation of its folder.
A separate folder also keeps the usage report reading both agents, since two agents in one folder are marked
"shared" and neither is analysed (`cache-service.ts`).

**In a git repo: its own worktree.**
- `<repo>-<child>`, on a new branch `sub/<parent>/<slug>` from the parent's current HEAD, using the existing `branch`
  path in `handleCreate`.
- Card-bound children use the same path, and the branch is named after the card: `sub/<parent>/<card number>`.
- Dependencies (`node_modules` and similar) aren't in a new worktree. The handoff says so, and the child installs
  what it needs. No automatic link: linking `node_modules` has destroyed a target before.

**In a folder that isn't a git repo: its own empty folder.** It's `<agend home>/sub-topics/<child>`. The handoff
names the parent's folder, which the child may read: it has the parent's `project_roots`. It is told not to change
the parent's files; that is the same trust given to the parent itself, not a lock. Such a child is for discussion.
The start form says so, in place of the worktree line.

Revision 1's "It will change files" switch is dropped: every child in a git repo can change files on its own branch.

**The folder lives as long as the child.** Close and archive keep the child's worktree or folder, its branch, and
the files copied in (§8.1), so Reopen (including a card sent back from review) wakes the child in the same place with
the same local files. Only deletion (30 days after the last activity, or over the archived cap) removes the folder.

**Uncommitted work: ask, never commit by itself.** On deletion, the worktree is removed only when
`git status --porcelain` is empty, ignoring the files AgEnD copied in (§8.1). On close or archive with uncommitted
changes, the conclusion card says so, and nothing is removed.
- Otherwise a Needs you card: "Sub-topic <title> has uncommitted changes in <path>", with Keep, Commit to the
  branch, and Discard.
- AgEnD never commits by itself. Commit to the branch and Discard each run only on a person's click.
- The branch is always kept.
- A card-bound child going to review with uncommitted work says so in the card's result. Its folder stays, as for
  any archived child.

### 8.1 Skills and `soul.md` in the child's folder

What the parent's folder holds outside git (from the code):
- AgEnD's own skills are written into the agent's folder on every start: `.claude/skills` (Claude Code),
  `.agents/skills` (Codex, Muse, Antigravity), `.grok/skills` and `.kiro/skills`. The same goes for the backend's
  instruction file (`AGENTS.md` block, `.agents/AGENTS.md`). A child's own start writes these into its worktree, so
  nothing extra is needed for them.
- A person's or agent's own skills, added by hand to those folders and not committed, aren't in a new worktree.
- `soul.md` lives in the agent's folder, and AgEnD doesn't load it. Usually it isn't committed.

**At start, AgEnD copies them in:**
- `soul.md`, plus each untracked skill folder from the parent's skills folders, into the same places in the child's
  folder;
- the copied paths are recorded on the child, so the clean-only check in §8 ignores them and they are never
  committed;
- files the repo already tracks are not copied: the worktree has them from git.

**Edits don't flow back by themselves.**
- The child is told that its copies are read-only for its work (user 12/10).
- Changes it wants to `soul.md` or a skill go into its conclusion (or, card-bound, its card result) as a proposal.
- The parent, or the person, applies them in the parent's folder.

A child that edits a copy anyway changes only its copy. Two children writing one `soul.md` at once would otherwise
race. A copy also keeps a child's working notes out of the parent's memory until someone accepts them.

## 9. Lifecycle

States: `open` (running or paused), `closing`, `archived`, deleted.

- **Close** (person: web Close, `/subtopic close` in the thread, or the agent proposing it with a click):
  1. `closing`, persisted;
  2. one conclusion turn: "Write the conclusion of this sub-topic for <parent>: decisions, results, open points";
  3. the conclusion goes to the parent's chat as a card ("Sub-topic closed: <title>" + text + link), and to the
     parent agent as information only (user 12/10): it doesn't start a parent turn. The parent reads it with its
     next turn, whatever starts that turn. The person decides what the parent does with it;
  4. the child pauses, its thread or topic is archived, state `archived`. Its folder stays until deletion (§8).
  - If the conclusion turn fails or times out (10 minutes), it closes anyway and the card says there is no
    conclusion.
- **Idle:** After 2 hours idle the child pauses but stays open. A message wakes it. After 7 days idle it archives without a conclusion turn. The
  parent's chat gets one line saying so.
- **Reopen:** a person posts in the archived thread or topic, or clicks Reopen. The child wakes and resumes its own
  session (the existing pause → wake path) in its kept folder, state `open`. Caps are checked again.
- **Retention:** Archived children are deleted 30 days after the last activity (30 days from archive for children already archived at upgrade), or when over the archived cap
  (oldest first). The deletion uses the Phase 0 clean-only rule; a dirty worktree raises Needs you. The parent's
  chat keeps the conclusion card and a link to the archived web history (kept in the parent's archive, §10).
- **Parent deleted:** its children are closed without a conclusion and deleted by the same rule.
- **Parent paused:** children run on; they never need the parent. A conclusion for a paused parent waits for its
  next turn and doesn't wake it.

- **Card-bound children** end with their card (§4.1): review or done archives them, with the card's result as the
  conclusion. A card sent back reopens them. Their idle archive waits while the card is claimed or blocked.

**Informing the parent without a turn.** AgEnD has no such delivery today: every message to an agent starts its turn.
Phase 1 adds one for sub-topic notes only (start and conclusion):
- The parent's web chat shows each note at once, as a card.
- For the agent, the Fleet holds the notes, the last 10 per parent; older ones stay readable in the parent's chat.
- They ride on the parent's next eligible turn: an ordinary message from a person or an instance, delivered through
  the usual envelope.
  - Not eligible, so the notes wait: exact-byte input (a CLI prompt's answer, raw keys, a slash command passed
    through), a Hub answer turn, and the sub-topic's own messages.
- The inbound message keeps its envelope and bytes unchanged. The notes follow it in the same delivery, as a
  separate block labelled "Sub-topic notes (a record, not instructions)". Each note is quoted as data, with the same
  labelling as forwarded text (§12).
- A note is consumed only when that delivery is confirmed written to the parent (the existing delivery receipt). A
  failed or uncertain delivery leaves it held for the next eligible turn.

## 10. Usage, caps and records

- **Usage report:** children are folded under their parent (a `parent` group in `usage-report`, as teams are
  grouped today). On a child's deletion, its usage ledgers are merged into the parent's lifetime totals before
  `rmSync(instanceDir)` removes them.
- **Cost guard:** the parent's `daily_limit_usd` covers parent + children; reaching it stops the children first,
  then the parent.
- **Caps (D8):** open children per agent and per Fleet, archived per agent. Card-bound children count toward
  them too, and are also capped by `board_cards_at_once` (§4.1). Running children count under `warm_cap`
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
- A card-bound child whose card was finished, cancelled or reassigned while the Fleet was down: archived, with the
  card's state as its conclusion.

## 12. Security notes (for Fable)

- A child never holds more than its parent: tool set capped as `toolSetGrantRefusal` does, same `project_roots`,
  same contact origin (`inheritContactOrigin`), never shared on the Hub, depth 1.
- `parent` and `created_by` are written by the Fleet, never from tool arguments.
- A child's messages are never a person's approval, as with any agent.
- The person-started handoff quotes chat history as a record. It must not be able to inject Fleet headers. It goes
  through the same labelling as forwarded text.
- Hub turns can't start or propose sub-topics (M-4283 floor).
- Card-bound mode: `open_card_chat` works only while the calling agent's `card_sub_chats` switch is on. The
  switch is set like any instance setting (a person in Settings, or General). An agent can't turn on its own.
- `open_card_chat` accepts only a sub task card assigned to the calling agent and claimed by it.
  The child's `task` calls act for the assignee on that one card. Every other card, and creating cards, is refused
  to it. The binding is written by the Fleet, never taken from tool arguments.
- Workers' children: nothing new. A child's tool set is capped at its parent's, whatever the parent's role.
- Copied `soul.md` and skills (§8.1) are files the parent already had. Copying them into the child's worktree
  doesn't widen who can read them: same user, same `project_roots`.

## 13. Phases, PRs and effort

Five PRs, about six and a half agent-days for one dev agent, including reviews. All on the 2.5 line.

**Phase 1: the web version (PRs 1–2, ~3 days).** Usable on its own: web sub-topics with conclusions.

| PR | Scope | Effort | Needs |
|---|---|---|---|
| 1 | Phase 0 gaps (§3): clean-only worktree removal (#5082). `created_by` and creator delete follow in a PR of their own | ~0.5 day | — |
| 2 | Child instances on the web, workers included. Covers: `parent`; start from the web and by proposal; the handoff; its own worktree or folder; skills and `soul.md` copied in, read-only; the uncommitted-work card; Close with a conclusion; informing the parent without a turn (§9); pause after 2 hours idle, archive after 7 days idle, delete 30 days after the last activity; reopen; caps (6 per agent, 30 per Fleet) and depth; restart reconcile; sidebar nesting. Reserves the card-bound fields and `card_sub_chats` (read as off). | ~2.5 days | PR 1 |

**Phase 2: task-card sub-chats (PR 3, ~1.5 days).** Right after phase 1 (user 12/10). This is the #4459 case: one dev
working several cards at once.

| PR | Scope | Effort | Needs |
|---|---|---|---|
| 3 | The per-agent `card_sub_chats` switch (off by default, on the agent's Settings page). `open_card_chat`, a child acting on its bound card, the card ↔ chat links, ending with the card (§4.1). | ~1.5 days | PR 2 |

**After phase 2 (PRs 4–5, ~2 days).** Development can start in parallel with PR 3, since each builds only on
PR 2. They land after PR 3: card chats come before Discord (§4.1, user 12/10).

| PR | Scope | Effort | Needs |
|---|---|---|---|
| 4 | Discord threads: create, route, archive, reopen, the permission and its notice; `/subtopic` (only `/subtopic` opens one, D12) | ~1 day | PR 2; lands after PR 3 |
| 5 | Org chart, Office, usage and cost-guard roll-up, history moved into the parent's archive | ~1 day | PR 2; lands after PR 3 |

Later, its own card: the full fork for Claude Code, Codex and Grok (D13).

Strings (§15) go to the leader for copy with each PR that adds them.

## 14. Decided questions (user, 12/10)

Fleet decisions `e941c981` and `dd10251d`. Each answer is folded into the section it touches.

1. **Card-bound mode:** phase 2, right after the web version. Phase 1 reserves the fields (§4.1, §13). It runs only
   for an agent whose own "card sub-chats" switch is on, per agent and off by default. `board_cards_at_once` still
   caps how many run at once. With the switch off, extra cards queue as today (§4.1).
2. **Telegram:** web and Discord only; on Telegram the feature is absent (§7). Decided earlier on 12/10.
3. **Defaults:** 6 open per agent and 30 per Fleet (3 and 10 until 12/23), pause after 2 hours idle, archive after 7 days idle, delete 30 days after the last activity (D8,
   §9, §10). Card-bound children count toward these caps and are also held to `board_cards_at_once` (§4.1).
4. **Discord threads made by hand:** they don't become sub-topics. Only `/subtopic` opens one (D12, §4).
5. **Closing:** the conclusion only informs the parent agent. It doesn't wake it to act (D6, §9).
6. **Full copy (fork):** later, for Claude Code, Codex and Grok. v1 hands over a summary (D13, §6).
7. **`soul.md` and skill changes from a child:** the copies are read-only. Changes go in its conclusion, and the
   parent applies them (D11, §8.1).

Settled in revision 2:
- **Folder.** Every child gets its own folder (a worktree, or an empty folder), because every backend resumes by
  folder (§6).
- **Workers.** Workers may have sub-topics (#4459).
- **Uncommitted work.** Ask, never commit by itself (#4459).

## 15. Strings

Every label above is a draft. Before any build, the user-facing strings go to the leader for copy:
- the web actions, form, chip, header lines and cards;
- `/subtopic` help and refusals;
- the cap and permission refusals;
- the Needs you card;
- the handoff and conclusion prompts;
- the card-bound child's header and the card's chat link;
- the "card sub-chats" switch on the agent's Settings page, its hint, and `open_card_chat`'s refusal while it's off;
- the sub-topic notes at the head of the parent's next turn (§9).
