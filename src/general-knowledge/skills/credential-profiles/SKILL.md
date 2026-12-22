---
name: credential-profiles
description: Run agents on more than one subscription or login of the same backend (credential profiles). Use when someone asks for a worker on a different account; to switch, change or move an agent's profile, credential profile, account or login (codex, claude-code, kiro-cli); whether its session or conversation continues after the switch; or which subscription an agent is using; a Claude login that expired or reached its time limit, reconnecting a Claude account, or a setup-token. Also 登入過期、重新連接、換帳號、換 profile、切換 codex/claude/kiro 登入、換訂閱、切換後接續 session. Currently kiro-cli, codex, claude-code and (dashboard only) antigravity.
roles: [general]
---

# Credential Profiles

One AgEnD fleet normally shares one login per backend. A **credential profile**
is a named, separate login for the same backend, so two agents can run on two
subscriptions at once.

Bare `/login` offers the AI tools by display name. Telegram shows two buttons
per row; Discord keeps at most five per row. Installed and next-step details
are in the message above the buttons. Choosing a display name still uses the
same backend identifier, such as `claude-code` or `kiro-cli`.

`kiro-cli`, `codex` and `claude-code` have profiles today, and `antigravity` has
named accounts (told its folder by an argument, `agy --app_data_dir <folder>`).
An Antigravity account is **made and connected from the dashboard only** (Settings
→ Accounts → **+ Add account** → Connect); it has no `/login agy <profile>` in chat
and no host command to hand over. For any other backend, say so rather than
setting an option that will be ignored.

**The backends behave differently when you switch, and it is not a setting.** Kiro
keeps its conversations inside the same database as its login, so a different
subscription is a different set of them: switching is a new conversation. Codex
keeps its login in one file beside conversation stores that carry no account, so
switching leaves the history where it is and both subscriptions see it. Claude
Code keeps each profile in its own config directory, and when switching a running
instance AgEnD copies the session transcript into the new profile and resumes it
(see "Switching an agent to another profile" below). Say which one you are talking
about.

With a file-based sign-in, Antigravity keeps each agent's conversations in
`<instanceDir>/agy-home/conversations/`. Only the sign-in token links to the selected account.
On the first start after the update, AgEnD brings over the current conversation when it can
identify it. An older agent using only the system keyring can still use its original account folder.

When Claude Code asks about a conversation started on another account after a
switch, AgEnD automatically copies the conversation to the new account and
continues, recording the confirmed copy in the agent's **Log** tab (and daemon
log) without posting a chat notice (#5263). Only when AgEnD cannot answer that
prompt automatically does it park with buttons in chat and **Needs you**. If you
switched accounts inside Claude’s terminal by hand, restart the agent before
resending.

## Is a profile already set up?

A profile exists once someone has logged into it on the host. AgEnD cannot log
in for them: the login is a browser device flow.

**A switch to a profile that has never been logged in is refused**, and the
error carries the exact command to run. This is deliberate: kiro-cli does not
start a signed-out session, it stops at "let's get you signed in!" and waits for
a keypress, so the agent would sit on a login screen instead of working. Relay
the command, do not try to work around the refusal.

Ask the operator to run this on the host once per subscription:

```
XDG_DATA_HOME="${AGEND_HOME:-$HOME/.agend}/credential-profiles/kiro-cli/<profile>" kiro-cli login
```

For codex the variable and the path are different:

```
CODEX_HOME="${AGEND_HOME:-$HOME/.agend}/credential-profiles/codex/<profile>" codex login
```

A fleet admin can do it **from chat**, no host access needed (claude-code,
codex and kiro-cli alike, #3212):

```
/login claude-code <profile>
/login codex <profile>
/login kiro-cli <profile>
```

It opens the same login as `/login <backend>`, for that profile only (codex: a
device code; kiro: its login picker), and the web dashboard's Settings →
Accounts offers **Connect account** for each account. Or on the host:

```
CLAUDE_CONFIG_DIR="${AGEND_HOME:-$HOME/.agend}/credential-profiles/claude-code/<profile>" claude auth login
```

A Claude Code profile keeps its own login, trust and conversations, and a
`settings.json` that starts as a copy of the user's; the user's `CLAUDE.md`,
agents, commands, skills, output styles and plugins are shared with it.
A switch also merges the agent's own MCP servers (user scope, and local scope
for its folder) into the new profile, never overwriting one it already has. If
an agent still starts without some it had, it is told which, and Needs you
lists them until they are back: re-add with `claude mcp add -s local …` in the
new profile. Acknowledge there only dismisses the item; it does not restore
anything.

**When a switch was refused, relay the command from the refusal, character for
character** — never one you assembled from the templates above. It carries the
exact absolute path AgEnD launches with. For claude-code this matters more than
anywhere: on macOS the login is stored under a Keychain item named after that
path string, so a login under a differently spelled path (a relative
`AGEND_HOME`, a trailing slash, a `~` that was never expanded) lands in another
item, and the agent still finds no login.
For `kiro-cli`, `codex` and `claude-code` the refusal also names `/login <backend> <profile>`: offer that first, since it works from chat.
**Antigravity is the exception: never tell the user to type `/login` for it.** An Antigravity account is connected only from the dashboard (Settings → Accounts → **+ Add account** → Connect), so for it send the user there; a chat `/login agy …` is refused.

## Create a worker on another subscription

```
create_instance(
  topic_name: "research-b",
  directory: "/home/you/projects/app",
  backend: "kiro-cli",
  backend_options: { "kiro-cli": { "credential_profile": "personal" } },
)
```

The profile name is yours to choose — `work`, `personal`, `team-b`. Reuse the
same name for every agent that should share that subscription.

## Move an existing agent to another subscription

```
update_instance_config(
  name: "research-a",
  config: { backend_options: { "kiro-cli": { "credential_profile": "personal" } } },
)
```

For codex (or claude-code) the call is the same with that backend's key:

```
update_instance_config(
  name: "research-a",
  config: { backend_options: { codex: { credential_profile: "personal" } } },
)
```

The credentials are read when the CLI starts, so a running instance **is
restarted for you** and the reply says `restarted: true`. A paused or stopped one
is not started: the reply says `restarted: false`, and the switch applies at its
next start.

Set `credential_profile` with `update_instance_config` or web Settings: the
agent's **Account** field, or **Settings → AI accounts & keys →
Accounts** (**Move agents here…**, and each CLI's **Fleet default**). Settings
refuses a signed-out profile and names its login command.
Never hand-edit `fleet.yaml`.

### A ClassicBot room (#3715)

A ClassicBot room is not in `fleet.yaml`, but its account is switched the same way:

```
update_instance_config(
  name: "classic-room-0001",
  config: { backend_options: { "claude-code": { credential_profile: "personal" } } },
)
```

For a room this is the **only** thing `update_instance_config` changes; any other
key is refused, as before. AgEnD writes only that room's lines in `classicBot.yaml`
(comments and other rooms stay), restarts the room as a Settings save does (Claude
Code's conversation goes along), and the reply's `launched_profile` is the account
the room actually restarted on. `null` goes back to the fleet default. An account
that does not exist on this host or is not signed in is refused, with nothing
written. Never hand-edit `classicBot.yaml` for this.

A fleet admin can also add a named account (**+ Add account**: creates its
folder, then signs it in) and remove one (**Remove…**: deletes its folder, its
sign-in and, for Claude Code, its own conversation copies) from that page.
Remove is refused while any agent, ClassicBot room or the fleet default uses it,
or while it is signing in; it never touches the CLI's default sign-in. **Sign
out…** runs the CLI's own logout for an account (Claude Code, Codex, Kiro), and
**Switch account…** signs the default sign-in out and opens Sign in. There is no
agent tool for any of these: tell the person where they are rather than deleting
a profile folder or logging a CLI out yourself.

**What to do / what not to do, per backend**

**Codex — copy nothing.** A profile swaps only `auth.json`. Changing the profile
does not relocate or copy conversation stores (`sessions/`, `archived_sessions/`,
`state_5.sqlite` and the other thread/state DBs). They stay in the instance's
private `CODEX_HOME` (`~/.agend/cx/<hash>/`); that home links `auth.json` to the
profile's copy. An instance that already has its own `state_5.sqlite` keeps using
that file — it is not always the shared one.

Procedure: (1) the target profile has a Codex login (`auth.json` with a token) —
if the switch is refused, relay that refusal's login command; (2) set the profile
through tooling, as above. A running instance is restarted for you
(`restarted: true`); do not restart it again. A paused or stopped one applies
the switch at its next start (`restarted: false`).

The switch keeps the existing home and history and uses the normal resume path.
Relay `conversation_carried_over` and `conversation_note` from the actual
response. For Codex that flag is true because AgEnD did not force a fresh start —
it is not a check that the new process opened the same thread. If there is no
suitable session (or the DB is unreadable), Codex starts fresh as it would on any
other launch. **Never** copy `state_5.sqlite`, the `cx/` hash dirs or rollout
JSONL by hand. That can fork or corrupt the thread index.
Do not run `codex resume <id>` by hand or look up session ids in `~/.codex/sessions`: the restart takes AgEnD's normal resume path itself.

**Claude Code — copy nothing yourself.** AgEnD copies the transcript and its
folder into the new profile and resumes it there with `--continue`. The
originals stay; the switch copies, never moves. Do not copy `.jsonl` by hand.

**Kiro — copy nothing.** Login and conversations share one database, so a
different subscription is a different set of them. Do not copy `data.sqlite3`.
A switch is always a new conversation (`conversation_carried_over: false`);
AgEnD hands the new session a summary of the work (`handover_chars`), not the
transcript.

**For kiro**, a switch is always a **new conversation**
(`conversation_carried_over: false`). Kiro keeps its conversations in the same
database as its login, so a different subscription has a different set of them
and there is nothing to resume — AgEnD does not even try. What it does instead
is hand the new session a summary of what the old one was doing
(`handover_chars` says how much), so the agent can pick the work up without the
transcript. Tell the user plainly: the agent restarted on the other
subscription, it knows what it was doing, it cannot quote what was said.

**For claude-code**, AgEnD copies the transcript and its folder into the new
profile's directory and resumes it there with `--continue`. The originals are
left untouched; the switch copies, never moves.

**Reply fields to relay:**

- `conversation_carried_over: true` — the copy succeeded and the agent resumed
  the same conversation on the new account. The reply also carries
  `conversation_note`: relay it. It says the old copy is still there and
  notes that the switch does not by itself make the prompt cache cold: within
  the same cache scope (organization, and workspace where the provider isolates
  them) an unchanged model and prompt prefix are usually reused. The next turn
  may rebuild it (one slower, full-price turn) when the scope, the model or the
  profile's settings differ, or the cache has expired. Don't promise either.

- `conversation_carried_over: false` + `carry_failed: "<reason>"` — the copy
  could not be made. Common reasons: no session id recorded, not enough free
  space, or the new profile already holds a *different* version of this
  conversation (an existing older copy of the same conversation is replaced
  safely; a different conversation is refused). The instance starts fresh and
  `handover_chars` says how much context the new session received. Relay
  `carry_failed` plainly to the user.

- `conversation_carried_over: true` with no `carry_failed` and no
  `conversation_note` — the backend shares its history across profiles (codex)
  or some other case where no copy was needed; relay the `conversation_note`
  regardless.

**Always read and relay `conversation_carried_over`, `conversation_note` and
`carry_failed` from the actual response.** Do not predict the outcome.

**For codex** the reply says `conversation_carried_over: true` and carries a
`conversation_note`. Relay both as they are. The accurate sentence is "codex
keeps its history outside the login, so both subscriptions still see it". That
flag is not a check that the new process opened the same thread. There is
nothing to copy.

`backend_options` merges per backend, so setting a kiro option leaves a codex
option on the same instance alone.

## Move an agent back to the default login

For an agent or ClassicBot room on the Fleet host, use `"default"` to select
the CLI's shared sign-in explicitly:

```
update_instance_config(
  name: "research-a",
  config: { backend_options: { "kiro-cli": { "credential_profile": "default" } } },
)
```

Use the same value under `backend_options.<backend>` with `create_instance`.
With `update_instance_config`, `null` removes the override and inherits the
fleet's choice, which can be a named account. The agent restarts when the
configuration changes.

## Answer "which subscription is this agent on?"

`list_instances` and `describe_instance` return `credential_profile` for every
agent and ClassicBot room: the profile's name, `"default"` for the shared login,
`"invalid"` for a configured name that isn't a valid profile name, or null for a
backend without profiles. `list_instances({ credential_profile: "work" })` lists
who uses one profile, and the admin `/status` shows the same in its Profile
column. The setting itself is `backend_options.<backend>.credential_profile`
(`get_fleet_config`). **`"default"` selects the shared login**, even when the
fleet has chosen a named profile. On the Fleet host, an instance with no
override inherits the fleet's choice. Say "the default login" for the shared
account.

## Answer "how much is left on each subscription?"

`get_usage` defaults to compact account rows: name/profile, plan, used percentages
and relative reset times; `binding` lists only vendor-reported binding windows
(absent means not reported), with short stale/cache hints and Codex reset tickets
and credits. `get_usage {detail:true}` returns the full JSON, including capacity
estimates and localization metadata. CLI: `agend-agent usage [--detail]`; `--force`
still uses the existing rate-limited refresh. Capacity estimates count only this
fleet, so the shared footnote appears once in the compact answer. The dashboard
and chat `/usage` keep their existing rich display.

`get_usage` returns one row per subscription: `Kiro (work)` and
`Kiro (personal)` rather than a single `Kiro`. Read them out separately — they
are two quotas, and adding them together would give a number that is true of
neither. An agent with no profile appears under the plain `Kiro` row (shown only
while some instance still uses the default login). Codex works the same way:
`Codex (<profile>)` rows next to `Codex (default)`.

Logged-in named profiles remain visible in `get_usage`, `/usage` and the web
usage panel even when no instance uses them. Such rows say "No agents on this
profile" and still show their own windows, reset vouchers and credits. This
applies to Claude Code, Codex, Kiro and Antigravity; moving agents away does not remove the
account's quota. An unused, signed-out profile directory is not a login row.

Claude Code also has a row per profile: `Claude (work)`, `Claude (personal)`,
next to the default Claude login when it is present on the host. A profile reads
quota from its own login; a profile that is configured
but has never been signed in shows **Not logged in — sign in with
`/login claude-code <profile>`** (in chat, it adds the host command too).

On the web dashboard's usage card (#2014) the title line says just the
provider — "Claude", "Codex", "Kiro" — with the plan badge, and the profile
name sits on its own line under it; the full `Claude (work)` is the tooltip.
`get_usage` and the chat's `/usage` still call the row `Claude (work)`, so name
the profile the way the user sees it on the screen they are looking at.

A kiro profile that is configured but has never been logged in still gets a row,
reading **Signed out — run `kiro-cli` to log in**. That is the reminder to go
and log it in, so report it as such rather than as a missing subscription.

## "Is the prompt cache costing us?"

`get_cache_report({ window?, instance?, top? })` is the dashboard's **Fleet → cache** report.
- **What a row has:** each instance's cache TTL as written and its 5m/1h write mix, the TTL it really behaves as (`effective_ttl`, with the gap-miss rate it is measured from), its expiry cost, and the keep-warm simulation and recommendation.
- **When to look:** when someone asks why costs rose, whether to keep caches warm, or whether to set `backend_options.claude-code.prompt_cache_ttl: "1h"`. A row recommending `switch_to_1h` is the answer to the last one.
- **What you can see:** as General you see every instance and the fleet summary.

## One Claude account on the subscription login: suggest a setup-token

If every Claude Code agent runs on one Claude account that uses the subscription login, one ended login stops them all at
once. A setup-token connection avoids that. Mention it once per occasion, never again in the same conversation:
- someone asks about Claude sign-in, a login that expired or "reached its time limit", reconnecting, or a Claude agent
  that failed to start;
- a Claude account's sign-in has just ended or needs reconnecting (Needs you, a failed start);
- you are reporting fleet health.

Only when exactly one Claude Code account is connected (the Default connection or one named account) and it uses the
subscription login. Say nothing when there are several Claude accounts, or the account already uses a setup-token or an
API key. On its Accounts card a saved setup-token shows the tag **Subscription token** (「訂閱權杖」), one set in the
environment the badge **Agents: setup-token** (「Agent：setup-token」), and an API key **API key · pay as you go**
(「API key · 按量付費」): any of these means it is not the subscription login. Their absence alone does not prove it is: ask,
or say it as a condition ("if it uses the subscription login…").

What to say, short, in the person's language:
- A subscription login can reach its time limit (Claude Code says "Login reached its time limit"); every agent on it then
  stops until someone signs in again. Team and Enterprise logins end on a set date, and Claude Code warns 10 days ahead.
- A setup-token is a long-lived token for agents that run unattended; the dashboard says it usually lasts one year from
  creation.
- Where: Settings → **AI accounts & keys** (「AI 帳號與金鑰」) → that Claude account → **Connect** or **Reconnect**
  (「連接」 or 「重新連接」) → in **Connect Claude Code** (「連接 Claude Code」) choose **Token from setup-token**
  (「貼上 setup-token」) → **Get a token for me** (「幫我取得權杖」). It works on the local dashboard, and on the fixed link for an administrator
  whose Discord or Telegram account owns that browser session; not on the temporary link.
- Usage stays visible: the account's **Usage sign-in** (「用量登入」) reads its usage while the agents keep using the
  setup-token.

Never ask for a token in chat, and never handle one yourself: the dashboard creates and stores it.

## What to tell the user

- Two agents with the same profile name share one login and one quota.
- An agent with no profile uses the fleet's default login, exactly as before.
- Quotas only add up if the profiles are genuinely different billing accounts.
  Two profiles logged into the same account do not double anything, and it is
  worth saying so before someone sets this up expecting more headroom.
- Claude Code profiles now each have their own usage row (`Claude (<profile>)`),
  reading quota from that profile's own login. Every Claude login on the host has a row, whether or not an
  instance runs on it (#2236): `Claude (default)` for the default login, plus every profile. A full subscription
  nothing runs on any more still shows, at 100% with its reset time. Asked "where is my other account?", it is one
  of these rows; it is not missing because no agent uses it.
- Switching a kiro profile does not carry the conversation across; the agent
  gets a summary of the work, not the transcript. Say anything that must survive
  verbatim in the channel before switching. For claude-code, AgEnD copies the
  conversation automatically; relay `conversation_carried_over` and, if it is
  false, the `carry_failed` reason and the cold-cache note from
  `conversation_note` when carry succeeds. For Codex, copy nothing: the history
  stays where it is and the normal resume path runs. Relay the actual
  `conversation_carried_over` and `conversation_note`.
- Moving an Antigravity agent to another account keeps its conversation. Usage still
  counts toward the account in use at the time.

## Do not

- Do not invent a profile that has never been logged in and report success —
  the switch is refused, and the refusal tells you what to relay.
- Do not set `credential_profile` for a backend other than `kiro-cli`, `codex`,
  `claude-code` or `antigravity`; it is ignored, and the config validator warns
  about it. An `antigravity` agent may be assigned an account that already exists
  (`backend_options: { "antigravity": { "credential_profile": "<account>" } }`),
  but connecting that account is dashboard-only: do not offer `/login` for it.
- Do not copy a Codex agent's `state_5.sqlite`, `cx/` hash dirs or rollout JSONL
  by hand. Set the profile through tooling; a running instance is restarted for
  you. Do not tell the user the agent has resumed the same thread just because
  `conversation_carried_over` is true — relay the actual reply.
- Do not use a profile name with slashes or spaces — it becomes a directory
  name and is rejected.

### Q Developer Pro usage

A Kiro IAM Identity Center (Q Developer Pro) seat is not unlimited. Usage shows
“Not measurable · monthly limit 10,000 requests”: its remaining monthly balance is
not available through the Builder-ID credit endpoint. Do not infer a remaining
percentage or available capacity from the seat login. AWS calls the quota
10,000 agentic inference requests per month (IDE and CLI combined); a chat may
make multiple requests. No local chat count is a vendor balance.
Source: https://docs.aws.amazon.com/general/latest/gr/amazonqdev.html

### Codex asks to sign in again after an account switch

A running Codex agent can keep the previous sign-in in memory even though the current login file is valid.
If **Needs you** says **Codex needs a restart**, open that agent and restart it to load the current sign-in.
Only sign in again if Codex asks after restarting. AgEnD blocks further delivery and reports the affected agent;
this warning does not mean every agent using that account is signed out. It is separate from **Keep sign-in alive**.
