# The AgEnD connector: one extension point for every agent and desktop app (M-3185)

Status: fourth draft (M-4230, 2026-12-07). The owner asked for the first use of the gateway to be **MCP servers an
administrator adds once in the web Settings**: each server and its secret are kept by AgEnD, an administrator picks
which agents see it, and each agent's CLI then gets only the AgEnD connector. Draft 4 refreshes the survey against
today's source and CLIs (sections 1, 1.2 and 5), adds that Settings design (section 4.1) and the smallest first slice
(section 10.1), and marks which of C1–C22 the slice needs decided (section 11). Nothing is built.

Earlier drafts: on 2026-11-15 the owner chose the direction after comparing OpenClaw and Manus: a module is its own
MCP server process behind the connector, skills stay as SKILL.md, listing is static, sources are ours first and
curated later, approvals and isolation are AgEnD's own. Draft 3 added the other ways in that exist today, after
a contributor's review on #4006.

Facts about today's server come from a source survey of `release/2.3.5-alpha` at `c383fa4ce` (draft 3 used
`616e8f75d`), Sentinel's narrow source checks for M-3184, and Cairn's M-3183 work. Facts about the CLIs come from
their documentation and from reading the installed binaries and packages; no CLI was run for this draft.

## 0. The idea in one paragraph

Every agent in a Fleet already talks to one AgEnD program, whatever its CLI: the AgEnD connector (our MCP server).
Today a new ability, such as reading SharePoint files or using a browser, is installed into each CLI separately, so
it works on some backends and not others, and nobody can see or control it from AgEnD. The design: a new ability
is a **module**, an ordinary MCP server that runs as its own process **behind** the connector. The connector
becomes a gateway: agents still see one connector, and it passes each call to the right module. A module is
installed once with AgEnD, switched on per agent in Settings, works the same on every backend, asks for approval
through AgEnD, and can also be reached by a person's desktop Claude or Codex app through the same connector.

Names used here: **AgEnD connector** / 「AgEnD 連接器」, **module** / 「模組」.

## 1. Today's connector (survey)

| Topic | Today |
|---|---|
| Shape | One small stdio program per CLI process (`src/channel/mcp-server.ts`). It holds no tool logic; it forwards each call over the agent's local socket to the Fleet process, which checks permission and runs the handler |
| Who is calling | Known from which agent's socket the call arrived on. The agent cannot claim to be another agent |
| Registration | AgEnD writes the connector into each CLI's own configuration at launch: seven backends, seven different files and wrappers (Claude Code, Codex, Grok, Muse, Kiro, OpenCode, Antigravity) |
| Tools | 92, in one registry (`src/channel/mcp-tools.ts`). Two composites fold 15 of them into 2 listed tools (`web_appearance`, `emoji_sticker`), so `full` lists 79 |
| Tool sets | Tools in the set / listed after folding: `full` 92/79, `coordinator` 90/77, `general` 90/77, `worker` 69/56 (the default), `standard` 61/48, `minimal` 10/7. Set per agent (`instances.<name>.tool_set`) or as the Fleet default |
| Feature switches | Five "dashboard access" switches (appearance, task board, web settings, office, office packs) hide a group of tools and also refuse them. This is the nearest thing to a module today |
| Listing | **Fixed and fast** since M-3183: built at once from the tool registry, the agent's tool set, the Classic allowlist and its dashboard switches, with no Hub lookup (`mcp-server.ts:320`). Hub tools the agent is allowed stay listed; a call refuses clearly if the Fleet is not connected. Size of the listed definitions on 2026-12-07: `full` 84,046 bytes, `worker` 60,151, `standard` 55,265, `minimal` 12,216. The names alone are about 1.4 KB for `full`. Bytes, not tokens |
| List changes | Re-announced when the socket drops or returns and when a dashboard switch changes; with M-3183, no longer when the Hub state changes. Which CLIs pick up a change mid-session is not measured (Claude Code is known to need the announcement after a timeout) |
| On-demand loading | None of our own. The server advertises only `tools.listChanged`. AgEnD switches the CLI's own tool search *off* in four places (the Classic guard, the personal profile, the Hub sandbox and the Hub assistant); ordinary agents keep the CLI default |
| Approvals | No general flow. A few tools return "pending" and wait for an administrator's yes in General or in the web's Needs you list (Windows agent create and settings, Kiro migration). They do not hold the call open (Sentinel). The chat adapters have an unused approval method. Claude Code runs with its own permission prompts switched off |
| Other ways to extend | Bundled skills, published per backend into each agent's skills folder by role. A person's own skills and MCP servers reach an agent only through each CLI's own configuration; AgEnD has no setting for them (section 1.2) |
| For outside apps | **On the Hub:** an HTTP `/mcp` door with app OAuth and consent (`src/hub/mcp/http.ts`, card 4c). **On the Fleet:** `agend connect`, a local command for a person's app on the AgEnD computer (#4041, card 4a). The Fleet connector itself has no HTTP app door |
| Browser, computer use | Nothing in AgEnD. SharePoint exists only as a skill in one person's own Claude folder |

**Context cost per backend.** Draft 3 had one measurement, from 2026-10-31, in which only Muse sent every
description on every request. Since then most CLIs have shipped their own on-demand loading for MCP tools. Section 5
has the refreshed table with sources. In short: Claude Code, Grok and Antigravity load MCP tool descriptions on
demand by default; Codex does when the effective model's catalog entry says it supports tool search; Kiro does on
its V3 engine unless saved settings switch it off, while V2 needs it switched on and a threshold met. Muse, Codex with a model that lacks that entry, and Kiro where tool search
is not in effect may still send everything. Re-measuring bytes per request is still card 1e.

### 1.1 There are four ways in today, not one

The table above describes the stdio connector. Source at `8430ef136` shows three more ways an agent reaches the
same tools (a contributor raised the Windows ones on #4006):

| Way in | Who uses it | How the caller is known | Tool list |
|---|---|---|---|
| **Stdio connector** | Every agent on the AgEnD computer, all backends | The agent's own socket | Built locally by the connector (after M-3183) |
| **Host `/agent`, instance token** | Agents set to `agent_mode: cli` | A token per agent | No MCP list; the agent calls operations by name |
| **Windows one-shot** | Agents on a Windows computer in one-shot mode (Codex, Claude Code) | A grant per turn: 6 minutes, 64 calls | Built locally by the helper: 12 operations only |
| **Windows pane relay** | Agents in a long-lived pane on a Windows computer (Codex, Claude Code) | The paired computer's authenticated link plus the pane's owner, which must equal the host's own record. The token stays on the Windows computer | Asked from the host on every listing, through four hops, each with an 80 to 90 second limit, then cut to the list fixed at launch |

What they share: all four end in the same handler and the same permission checks in the Fleet process (tool set
and dashboard switches are enforced on each). What differs is everything before that.

Facts about the Windows pane relay that the design must fit:

- **The list is fixed at launch.** The pane's allowed tools are taken from the agent's menu when the pane starts
  and cannot grow until the next launch. The pane's connector does not announce list changes. A tool taken away
  meanwhile is refused at the call with a generic error. A changed tool set does not cause a relaunch.
- **Limits.** At most 128 tool names per launch, each matching `^[a-z][a-z0-9_]{0,63}$`. A request is at most
  64 KiB, a response 192 KiB, a tool result 128 KiB, and 32 calls can wait at once. (One-shot: 64 KiB each way.)
- **Hub state** no longer shapes these lists either (#4007). Before that, a pane started while the Hub was
  offline had no Hub tools for its whole life.

### 1.2 Which MCP servers and tokens each CLI gets today

Every agent's CLI gets one AgEnD-written server, the connector. The Fleet process builds it once per launch
(`src/daemon.ts:14348`) as a command with an environment: the agent's socket, name, tool set, Fleet paths, prompt
text, and one real secret, the launch token the connector presents when it says it is ready
(`AGEND_LAUNCH_TOKEN`, `daemon.ts:14271`). With `agent_mode: cli` there is no connector.

The person's own MCP servers are never chosen by AgEnD. Each backend either leaves the CLI's normal configuration
in place, so the CLI loads them itself, or copies the person's whole configuration into a private one:

| Backend | How the connector is registered | The person's own MCP servers | Where tokens end up |
|---|---|---|---|
| Claude Code | `<instance dir>/mcp-config.json`, passed with `--mcp-config` (`claude-code.ts:2190,2272`) | **Loaded by the CLI**: user, local and project scope, and plugins. `--strict-mcp-config` is added only for the Classic restricted guard (`:2197`). A named account moves `CLAUDE_CONFIG_DIR`; its `.claude.json` starts with no servers, can have servers of its own, and gets the previous account's user and local servers when `claude-mcp-carry.ts` runs on an account switch (a name the new account already has keeps the new account's entry) | The connector's environment, launch token included, in `mcp-config.json` inside the 0700 instance directory. The person's tokens stay in each account's `.claude.json`; the carry copies the definitions it carries whole, `env` and `headers` included |
| Codex | A private `CODEX_HOME` per agent; its `config.toml` gets `[mcp_servers.agend-<agent>]` (`codex.ts:862,2168`) | **Copied**: the shared `~/.codex/config.toml`, minus AgEnD's own tables, becomes the base of the private file at every launch (`:2160`) | The person's tokens **and** the connector's environment, in each agent's private `config.toml` (0600) |
| Grok | A workspace `.mcp.json` entry with no identity in it: a shim that runs `$AGEND_GROK_MCP_DIR/mcp-wrapper-<name>.sh` and refuses without the binding. The launch environment carries `AGEND_GROK_MCP_DIR` and the random `AGEND_GROK_MCP_BINDING` (`grok-mcp.ts:23-24,85-104`, `grok.ts:616`); the wrapper (0700) checks both | **Loaded by the CLI**: the person's entries in `.mcp.json` are kept byte for byte | The connector's environment in the 0700 wrapper; the binding in Grok's launch environment |
| Muse | A private `XDG_CONFIG_HOME`; its `muse/settings.json` gets the connector as a 0700 wrapper (`muse.ts:838,913`) | **Copied**: the shared `settings.json`, minus AgEnD's keys, becomes the private copy (`:898-947`) | The person's tokens in each agent's private `settings.json` (0600); the connector's environment in the wrapper |
| Kiro | A per-agent agent file in the workspace whose `mcpServers` names a 0700 wrapper, launched with `--agent` (`kiro-agent.ts:116-140`, `kiro.ts:1723`). Legacy and resume-transition launches write the entry into the shared `<workspace>/.kiro/settings/mcp.json` instead (`kiro.ts:1883-1899`) | **Loaded by the CLI, on purpose**: `includeMcpJson: true`, "the user's own MCP servers stay available" (`kiro-agent.ts:132`) | The connector's environment in the wrapper; the shared `mcp.json` holds only the wrapper's path |
| Antigravity | The global `~/.gemini/config/mcp_config.json` gets a launcher with no environment; agy itself starts through a 0700 script that exports the environment (`antigravity.ts:304-471`) | **Loaded by the CLI** from the same global file | The connector's environment, launch token included, is in **agy's own process environment**, so every child of agy sees it, the person's MCP servers and shell commands included |
| OpenCode | The workspace `opencode.json`, key `mcp["agend-<agent>"]` with an `environment` block (`opencode.ts:88-128`) | **Loaded by the CLI**; nothing is isolated | The connector's environment, launch token included, in plain JSON **in the workspace**, written with no file mode |
| Windows panes | Claude Code: a per-launch `mcp.json` with one server, under `--strict-mcp-config` and an allowlist (`runtime-pane-native.ts:107`). Codex: `-c mcp_servers.<name>.*` overrides | Claude Code: **none**. Codex: loaded by the CLI | A 0600 connection file on the Windows computer |

There is no per-agent choice of MCP servers anywhere in AgEnD: no `fleet.yaml` key, Settings control or API. The
one narrow exception is the Classic restricted room, whose `allowedMcpTools` list copies the named servers'
definitions, tokens included, from the owner's `.claude.json` into a guarded config (`classic-cli-guard.ts:52-191`).

On the AgEnD computer surveyed for this draft, one person-added server (a documentation wiki) was set up by hand
three times: in Claude Code (and present in four of the five named Claude accounts), in Codex, and in Kiro. Each
copy carries its own token. Codex then copies that token again into every Codex agent's private home at every
launch; Muse would do the same for a server in its settings, but none was set up there.

What this means for the design:

- **"Add once, secret once" is not true anywhere today.** A token lives in as many files as there are CLIs,
  accounts and Codex or Muse agents.
- **Every agent gets every server the person set up for that CLI.** Nothing narrows it per agent.
- **Two places leak the launch token beyond the agent's own files**: OpenCode's workspace `opencode.json` and
  Antigravity's process environment. They are worth fixing on their own, before any gateway work (card 0 in
  section 10.1).
- **The connector is already the one thing every backend registers.** Putting the person's servers behind it needs
  no new per-CLI registration, only a way to stop each CLI loading its own list (section 4.1).

## 2. Module model

**A module is an MCP server in its own process, plus a manifest.** MCP is the module interface (the Manus-style
standard), so a module can be one we write or an existing MCP server we wrap. Modules are not code loaded into the
Fleet process (the OpenClaw style): a module that crashes or hangs fails one call.

```
agent's CLI ── connector (stdio, per agent) ── Fleet process = gateway ──┬─ Core and Hub tools (inside the gateway)
                                                                        ├─ module process: SharePoint files
desktop app ── connector (section 7) ─────────┘                         ├─ module process: Browser
                                                                        └─ module process: …
```

### 2.1 The manifest

The manifest is a small file AgEnD reads **without starting the module**. It has two parts.

| Part | Fields | Where it comes from |
|---|---|---|
| **Recorded from the module** | Server name and version; each tool's name, description and input shape; a fingerprint of all of that | Captured by asking the module for its tool list **once**: when we build AgEnD (shipped modules) or when an administrator adds or updates it (later sources). Never at listing time |
| **Added by AgEnD** | Name and one-line description in EN and zh-TW; how to start it (program and version, fixed); which computer it runs on and on which platforms (section 2.3.1); what it needs (a Hub connection, an account of a named kind such as Microsoft, a desktop); risk of each tool (reads only / changes things / needs approval, section 6); which callers each tool serves (section 7); tools left out; default on or off; one process for the Fleet or one per agent; time limits; its skill | Written by us for shipped and catalog modules; chosen by the administrator for a server they add |

How a module's own tool list maps to what an agent sees:

- **Names.** A tool appears as `<module>_<tool>`, for example `browser_open`, so two modules cannot collide and
  logs show where a call went. Core and Hub tools keep today's names.
- **Descriptions and input shapes** are passed through as recorded. The gateway does not rewrite them; for a
  server someone else wrote, an administrator sees them before switching the module on.
- **Left out.** A manifest can leave tools out (a wrapped server often has more than we want). A tool that is not
  in the manifest does not exist for agents, whatever the module says.
- **Every tool must have a risk.** For a shipped module the build fails if one is missing. For a server an
  administrator adds, an unclassified tool is "needs approval each time" until they choose.

### 2.2 Core and Hub stay inside the gateway

Today's 83 tools, the four Hub tools among them, are Fleet functions: they act on the Fleet's own state and its Hub
link. They stay in the Fleet process, described by the same kind of manifest so that listing, Settings and
approvals treat everything alike. Moving them into separate processes would add risk and gain nothing. "A module
is a process" applies to everything new.

### 2.3 The gateway: routing

1. The agent calls a tool on its connector. The connector forwards it to the Fleet process, as today.
2. The gateway finds the tool in the manifests and checks, in this order: the caller is who its way in says
   (section 2.3.1); the module is on for this agent and not off for the Fleet; the agent's tool set and switches
   allow it; the module's needs are met; the tool's approval rule (section 6).
3. It passes the call to the module's process, starting it if needed, with the caller's identity attached by the
   gateway. The module never learns identity from the agent, and never sees another module.
4. The result goes back the same way. The log records the agent, the module, the real tool and the outcome.

These checks run in the gateway for every way in, including "find on demand" (section 5) and desktop apps
(section 7). A hidden tool is not a refused tool; the gateway refuses (Sentinel).

#### 2.3.1 One gateway behind every way in

A way in is only a transport. It delivers three things to the gateway: who is calling, which tool, with what
input. It does not build its own list, keep its own module rules or run its own approvals. The caller is
established once per way in, and everything after that is the same code:

| Way in | The caller is established by |
|---|---|
| Stdio connector | The agent's socket |
| Host `/agent` for `agent_mode: cli` | The agent's token |
| Windows one-shot | The per-turn grant |
| Windows pane relay | The paired computer's link and the pane's owner, checked against the host's record |
| A person's app (section 7) | The signed-in session |

What "the same" means for the Windows ways in:

- **Listing.** The launch carries the manifest-built list itself (names, descriptions, input shapes), not only
  names, and the helper on the Windows computer answers a listing from that. No round trip to the host, so
  section 3 holds there too.
- **Changes need a restart.** For an agent on a Windows computer, Settings always says "Applies when this agent
  restarts", and a change of modules or tool set marks the pane as needing one.
- **Names.** The build check that records a manifest refuses a `<module>_<tool>` name that does not match the
  pane rule above.
- **More than 128 tools.** `full` is 83 today, so a few modules pass the limit. On the Windows ways in, the list
  switches to "find on demand" (section 5) when it would pass 128 names or the launch size; raising the limit is
  the alternative (C19).
- **Long calls.** The 30-second answer and hand-off (section 2.5) apply on every way in, so no call holds a
  request on the Windows chain for minutes.
- **Large results.** A result bigger than the way in allows is handed off as a message or a file, with a short
  result saying so, not turned into an error.
- **One-shot agents** have 12 operations today. They get module tools through "find on demand" only, after panes
  are done; until then Settings shows the module as not available for that agent.

**Where a module runs.** The manifest also says on which computer: **the AgEnD computer** or **the agent's
computer**, and which platforms it supports. Everything runs on the AgEnD computer at first. The field exists
from the start because it changes what a module means for an agent on a Windows computer: a browser on the
AgEnD computer shares neither that agent's workspace nor its sign-ins, and computer use is expected on the
paired Windows computer (C12). When modules run there, the gateway's checks still run on the AgEnD computer,
and the paired computer's existing pinned, verified install path is the way to place them.

**One process or several.** The manifest says which: **one for the Fleet** when the module keeps nothing per
agent (SharePoint files), or **one per agent** when it does (a browser, with each agent's own profile and
sign-ins). Calls to one process run one at a time unless the manifest allows more.

### 2.4 Starting, stopping, restarting

| Rule | Proposed value |
|---|---|
| **Lazy start** | A module process starts on the first call that needs it, never at Fleet start and never for listing |
| Start limit | 20 seconds to start and answer the opening handshake; otherwise the call fails with "could not start" |
| **Idle stop** | Stopped after 10 minutes with no call; the next call starts it again |
| **Crash** | Calls in progress end with a clear failure. The next call starts a fresh process |
| Repeated failure | 3 failed starts or crashes within 5 minutes: the module shows **Not working** in Settings, calls are refused at once with that reason, and it is tried again after 5 minutes or when an administrator presses **Try again** |
| **Its own restart** | Restarting or stopping one module does not restart the Fleet, the agents or other modules |
| **Its own update** | A module's version can change while the Fleet runs: the gateway waits until the module is idle, swaps the process and the manifest together, and announces the new tool list. Shipped modules change version with an AgEnD release at first; the catalog (section 2.6) lets one module move between releases |
| Fleet stop or update | Module processes stop with the Fleet and are started again on demand |

### 2.5 Time limits

Two limits exist today that the gateway must stay inside: the connector gives up after 45 seconds, and Codex gives
a tool 90 seconds.

- **A call answers within 30 seconds.** If the module has finished, the agent gets the result.
- **If it has not**, the agent gets "Still working. The result will arrive as a message.", and the result is
  delivered to the agent when it is ready, the same route an approved action uses (section 6).
- **Hard limit** per call, from the manifest: 5 minutes by default, 30 at most. At the limit the gateway asks the
  module to cancel, waits 5 seconds, then stops the process.
- **What the agent is told** depends on the tool's risk. A read: "Timed out. Nothing was changed." A tool that
  changes things: "Timed out. It may have partly happened; check before trying again."

### 2.6 Catching drift between the manifest and the module

The manifest is a recording, so the module can come to differ from it: a wrong version on disk, a server that
changes its tools after an update, or a server that changes them on purpose. A changed description matters as
much as a changed tool, because the model reads it.

| When | Check | If it differs |
|---|---|---|
| **Building AgEnD** | A test starts every shipped module and compares its live tool list with the manifest | The build fails. A shipped module cannot reach users out of step |
| **Each process start** (not at listing) | After the handshake the gateway asks the module for its tool list and server version, and compares the fingerprint with the manifest | **Shipped or catalog module**: it does not run; it shows "Not working: does not match this AgEnD version", and the log has the difference. **Added by an administrator**: the module is paused and the administrator sees what changed (new, removed and changed tools, with the old and new descriptions) and chooses **Accept** or **Keep off**. Nothing is accepted on its own |
| **Each call** | The tool must be in the manifest | Refused by the gateway. The module is not asked |
| **While running** | The module announces that its tools changed, or answers "no such tool" for one the manifest has | Treated as a start check: compare, then the same outcomes |
| **Before starting** | The program on disk matches the fixed version and file hash in the manifest | It is not started |

Listing still never asks a module. If a start check fails after the list was shown, the agent has tools that now
answer "Not available: this module is not working"; the list does not change under it.

### 2.7 Where modules come from

1. **Shipped with AgEnD** (now). We write or wrap them, test them, and record their manifests at build time.
2. **A curated catalog** (later, like Manus's): a list we maintain and ship, each entry an exact version with its
   hash and a manifest we recorded and classified. An administrator picks from it; installing fetches that one
   published version.
3. **A server an administrator adds** (later still): any MCP server, by exact version. Fleet administrators only.
   Its manifest is recorded when it is added, and every tool starts as "needs approval each time".

**One ledger for versions.** AgEnD already keeps a ledger of audited CLI versions that the Update buttons read.
Module versions and hashes should live in the same ledger and be verified by the same path, so "audited" means
one thing in Settings.

No open marketplace, and no module or manifest sent from the Hub. A wrapped server someone else wrote runs their
code under the Fleet's OS account in all three cases; the catalog only means we looked at that version.

### 2.8 First modules

| Module | What it gives an agent | Runs as | Default | Notes |
|---|---|---|---|---|
| **Core** | Today's AgEnD tools: reply, messaging, tasks, schedules, decisions | Inside the gateway | Always on | Still shaped by the agent's tool set |
| **Hub** | The four Hub room tools that exist (M-3118) | Inside the gateway | On when the Fleet is connected to a Hub | Listing already fixed by M-3183 |
| **SharePoint files** | List, read (including protected Excel), download, see who a file is shared with | One process for the Fleet | Off | Today a skill for one CLI. Needs a Microsoft sign-in, approved through AgEnD |
| **Browser** | Open a page, read it, click, fill in, take a picture | One process per agent | Off | A wrapped existing browser server is the likely start; own profile per agent |
| **Computer use** | See and operate the desktop of the AgEnD computer, or of a paired Windows computer | One process per agent | Off | The riskiest. Needs its own short design first |

Today's five dashboard switches are modules in all but name. They move into the same list later, so there is one
place to look.

### 2.9 Skills

Skills stay as they are: a `SKILL.md`, published into each agent's skills folder, which the CLI brings into
context only when it is relevant (as OpenClaw and Claude do). A skill is text that teaches; the module is the
ability. A module's manifest can name one skill, and AgEnD's existing publisher gives it only to agents that have
the module on. For a backend with no skills folder, the same short text is what `agend_find_tool` returns with the
module's tools (section 5).

### 2.10 What process isolation is, and is not

- It **is** protection against a crash, a hang or a memory leak in one module, and it lets one module restart or
  update alone.
- It is **not** a sandbox. A module process runs under the Fleet's OS account and can read what that account can
  read. The gateway starts it with a minimal environment (no Fleet secrets, its own data folder), which limits
  accidents, not intent. An operating-system sandbox for modules belongs on the pre-launch list.

## 3. The tool list: fixed and fast

The M-3183 lesson, as a rule: **listing tools never waits on anything.**

- The list is built from two things only: the module manifests on disk, and the agent's saved settings. Both are
  there when the connector starts.
- Listing does not ask the Fleet process, the Hub, a module process or the network, and does not start a module.
- A module that is switched on but cannot work right now **stays listed**. Calling its tool returns "not
  available" with the reason, for example: "Not available: this Fleet is not connected to a Hub." The agent can
  say so in its answer. This is what M-3183 already does for the Hub tools; the module model makes it the rule
  for every module.
- The list changes only when a person changes the agent's modules in Settings. The connector announces the change;
  a CLI that does not pick it up mid-session gets it at the agent's next restart, and Settings says so.
- A manifest that cannot be read leaves the rest of the list untouched, and Settings shows that module as "Not
  working".

What this costs: an agent sometimes sees a tool it cannot use at that moment, and spends one call to find out.
That is cheaper than a list that can hang or change under the model.

## 4. Choosing modules per agent

Where: Settings → an agent → Workspace → the existing **Tools & modes** card gets a **Modules** list. The Fleet
default sits beside the default tool set in Settings.

| | EN | zh-TW |
|---|---|---|
| Heading | Modules | 模組 |
| Hint | Extra abilities for this agent. They work the same on every AI backend. | 這個 Agent 的額外能力。不論使用哪一種 AI，用法都一樣。 |
| Row | **SharePoint files**: read files on the company SharePoint. | **SharePoint 檔案**：讀取公司 SharePoint 上的檔案。 |
| Row state, working | On | 已開啟 |
| Row state, something missing | On · Needs a Microsoft sign-in | 已開啟 · 需要登入 Microsoft |
| Row state, off by the Fleet | Off for this Fleet | 這個 Fleet 已關閉 |
| Row state, failing (section 2.4) | Not working · Try again | 無法運作 · 再試一次 |
| Row state, changed (section 2.6) | Changed since it was added · Review | 加入後內容有變動 · 檢視 |
| After a change, when a restart is needed | Applies when this agent restarts. | 這個 Agent 重新啟動後生效。 |
| Fleet default hint | New agents start with these modules. | 新的 Agent 會從這些模組開始。 |

- **Basics on by default**: Core always; Hub when the Fleet is connected to one. Everything that reaches outside
  the Fleet (SharePoint, Browser, Computer use, anything from the catalog) is off until someone switches it on.
- A module with a missing need shows what is missing, with the one action that fixes it.
- A Fleet administrator can switch a module off for the whole Fleet; agents then cannot turn it on.
- Agents shared on a Hub: modules that reach outside are **off while the agent answers a Hub question**, unless
  its owner ticks otherwise. Same reasoning as the contact limit (`hub-agent-contact-limits.md`): a Hub asker
  should not be able to drive the owner's browser or SharePoint through a shared agent.

### 4.1 MCP servers added once in Settings (the first use of the gateway)

The owner's first ask (2026-12-07): an administrator sets up an MCP server once, at the AgEnD gateway, and chooses
which agents see it. Each agent's CLI then gets only the AgEnD connector, and no CLI file holds the server's token.

This is draft 3's card 5b, "a server an administrator adds", moved to the front and cut down to what the ask
needs. It uses the module model unchanged: the server runs as its own process behind the gateway, its tool list is
recorded once and listed from disk (section 3), and a change in that list stops it until someone reviews it
(section 2.6).

**Where.** Settings gets an **MCP servers** tab for the Fleet. Each agent's existing **Tools & modes** card gets one
row that shows its servers and links to the tab.

| | EN | zh-TW |
|---|---|---|
| Tab | MCP servers | MCP 伺服器 |
| Tab hint | Set up a server once. The agents you choose use it through AgEnD, which keeps its keys out of their AI tools' settings. | 伺服器只要設定一次。你選的 Agent 會透過 AgEnD 使用它，AgEnD 不會把金鑰寫進各 AI 工具的設定。 |
| Add | Add a server | 新增伺服器 |
| Kind | Runs a command · Web address | 執行指令 · 網址 |
| Secret field, saved | Saved · Replace | 已儲存 · 更換 |
| Test | Test and read its tools | 測試並讀取工具 |
| Result | Found 12 tools. | 找到 12 個工具。 |
| Agents | Agents that use it: All agents · Chosen agents | 使用的 Agent：全部 · 指定的 Agent |
| Fleet default | New agents get this server | 新的 Agent 也會使用 |
| Changed (section 2.6) | Its tools changed · Review | 工具有變動 · 檢視 |
| Failing | Not working · Try again | 無法運作 · 再試一次 |
| Import | Bring in from an AI tool's settings | 從 AI 工具的設定匯入 |
| Agent row | MCP servers: Wiki, Issue tracker · Change | MCP 伺服器：Wiki、Issue tracker · 變更 |
| Agent switch | Only AgEnD's MCP servers | 只用 AgEnD 的 MCP 伺服器 |
| Switch hint, when the CLI cannot do it | This AI tool still loads its own MCP servers too. | 這個 AI 工具仍會載入它自己的 MCP 伺服器。 |
| After a change | Applies when this agent restarts. | 這個 Agent 重新啟動後生效。 |

The owner named the tab **AgEnD connectors** / 「AgEnD 連接器」 and the switch **Only AgEnD connectors** (C11, 2026-12-08).
The other words in this table are draft 4's. Card S3 settles them.

**Adding a server.** The administrator gives a name, then either a command with arguments (stdio) or a web address
(Streamable HTTP). Settings that are not secret are plain environment variables or headers. Secrets are separate
write-only fields: an environment variable or a header, and a value that is sent once and never shown again.
A secret in a command argument or a query parameter is not offered in the first slice (see "Secret handling
rules"). A web address that carries any secret must be `https://`. **Test and read its tools**
starts the server once, reads its tool list, and records the names, descriptions, input schemas and
a hash. The administrator sees the tools found, then chooses agents.

**Bringing in what exists.** **Bring in from an AI tool's settings** lists, by name and kind only, the servers
found in the CLI files AgEnD already knows: Claude Code's user and local scope, Codex's `config.toml`, Kiro's
`mcp.json` and Muse's `settings.json`. A server the administrator picks is copied into AgEnD, with credentials
handled by where they sit:

| Where the value sits in the CLI's definition | On import |
|---|---|
| Every environment value, header, command argument and query value | **Opaque by default.** Read on the Fleet computer and kept there; the import preview shows only names and positions ("argument 3", "header Authorization"), never values, and nothing is written to `fleet.yaml` yet. The administrator marks a value **Plain** only when they know it is not secret; only then is it shown and saved as a plain setting |
| An opaque environment value or header | Saved as a secret field |
| An opaque query value | **Not supported in the first slice.** The import stops with "This address carries a value in its query. Mark it Plain if it is not secret, or use a header for the key." |
| An opaque command argument | **Not supported in the first slice.** The import stops with "This server takes a value in its command line. Mark it Plain if it is not secret, or set the server up to read the key from an environment variable." |
| User and password in a web address (`https://user:pass@…`) | **Refused.** The administrator re-enters the address and puts the credential in a header field |
| A web address that is not `https://` and carries any opaque value | **Refused**, except a loopback address (below) |

AgEnD does not edit or delete the CLI's own files, so **an imported credential stays wherever the person had
put it**, and the person's own use of that CLI outside AgEnD keeps working. Settings says so after an import:
"The key is still in Claude Code's own settings. Remove it there when nothing else needs it." The promise below
is about the paths AgEnD controls: AgEnD writes a gateway credential into no CLI file and no CLI environment.

**Where things are kept.**

| What | Where | Never in |
|---|---|---|
| The server's definition (command, plain arguments or address, plain settings, the names of its secrets) | `fleet.yaml`, `mcp_servers.<id>` | |
| Secret values | A **gateway secret file of its own** under the Fleet's home, written with the secret store's atomic, owner-only writer (`secret-store.ts`). **Not** the Fleet's `.env`: the Fleet loads that file into its own `process.env` at startup (`fleet-manager.ts:14749-14756`), and every launch path that inherits the Fleet's environment, a new tmux server included, would carry it to the CLIs. The general loader never reads the gateway file | `fleet.yaml`, the Fleet's `.env` and `process.env`, the recorded tool list, logs, Settings responses, the browser after saving, and every CLI file and CLI environment AgEnD writes |
| Which agents use it | `instances.<name>.mcp_servers` and `defaults.mcp_servers`, the same place as `tool_set` | |
| The recorded tool list and its hash | A file per server under the Fleet's home | |

**Secret handling rules.**

- **Resolved at the last step, for one server only.** A secret is read from the gateway file when its own server is
  started (into that child's environment only) or when a request to its own address is sent (into that request's
  headers only). It is never put into the Fleet process's environment, another server's
  start, a CLI or helper launch, or a tmux server.
- **Never on a command line or in a query.** A process's arguments can be read by other processes of the computer
  (a process listing), whatever AgEnD's own logs do, and a query string is often logged by the receiving side. The
  first slice therefore has no secret arguments and no secret query parameters; a server that only takes its key
  that way stays in the CLI's own configuration until a later card adds a safe way in.
- **Only over HTTPS.** A web-address server that has any secret must use `https://`. The one exception is a
  loopback address (`127.0.0.1`, `::1`, `localhost`) on the AgEnD computer itself, where `http://` is accepted and
  Settings says the key travels unencrypted on this computer.
- **Bound to its destination.** A web-address server's credentials are bound to the address's origin (scheme,
  host, port) saved with them. A redirect to another origin is not followed with the credential; the call fails
  with the reason. Changing the address clears the saved credentials, and the administrator enters them again.
- **What a server sends back.** The gateway removes every secret value of that server (as written, and
  URL-encoded) from what Test shows, including values typed or imported in the form and not yet saved, and from the recorded tool list, error messages, Settings responses and logs. A tool
  list that contained a secret value is recorded with the value removed and marked, and Settings says the server
  echoed one of its keys. Tool call results to the agent get the same removal.
- **What this does not protect.** Section 2.10 still holds: the gateway file, like every file of the Fleet, is
  readable by anything running as the Fleet's OS account, agents' shell commands included. The design keeps the
  credential out of every place AgEnD hands to a CLI; it does not hide it from the account itself.
- **Proof the builder owes (card S1).** Tests with synthetic secret values, through a real restart: the values are
  absent from every unassigned CLI and helper environment, the tmux server's environment, the Fleet's
  `process.env`, other servers' processes, logs and Settings responses; a redirect to another origin carries no
  credential; an address change clears them; an echoed value is removed from Test, the recorded list and errors.
  Import and test-before-save cases too: an import preview's response holds no imported value, an unmarked value
  never reaches `fleet.yaml`, an opaque argument or query value stops the import, a plain `http://` address with a secret is
  refused (loopback aside), and a server that echoes a typed-but-unsaved value during Test has it removed.

**How a call runs.**

1. The connector lists the agent's core tools plus the recorded tools of the agent's servers. Listing reads the
   recorded files and the agent's saved selection only, exactly as the dashboard switches are read today
   (`mcp-server.ts:313-320`). It never starts a server.
2. A server's tools are listed as `<id>_<tool>`, with the server's name at the start of the description. The name
   must match the rule the Windows panes need, `^[a-z][a-z0-9_]{0,63}$`, and must not contain `__`, because Grok
   keys catalog tools as `server__tool` with exactly one `__`. A name that would clash with a core tool or another
   server's tool is refused when the server is saved, not at listing.
3. A call goes over the agent's socket like any core tool. The Fleet process checks that this agent still has
   this server, starts the server if it is not running (one process per Fleet, idle stop after 10 minutes), passes
   the call with the server's own tool name, and returns the result.
4. A server that cannot start, or whose tools changed since they were recorded, stays listed and answers "Not
   available" with the reason (C3, C15).
5. Time limit: 60 seconds in the first slice, below the 90 seconds AgEnD gives Codex (`codex.ts:874`). The 30-second
   hand-off of draft 3 (C16) comes later.

**Only AgEnD's MCP servers, per CLI.** For a CLI to get only the gateway, AgEnD must stop it loading every other
MCP server, not just the person's tables that AgEnD copies. One switch per agent. **The switch shows as active
only when AgEnD has checked the effective server set at that launch**; where it cannot, Settings shows what still
loads. How each backend does it:

| Backend | How | What still loads, or stops the launch | First slice |
|---|---|---|---|
| Claude Code | `--strict-mcp-config`, already used by the Classic guard (`claude-code.ts:2197`). It leaves out user, local and project servers, plugin servers and claude.ai connectors | A readable enterprise `managed-mcp.json` makes Claude refuse to start with `--strict-mcp-config` ([managed MCP](https://code.claude.com/docs/en/managed-mcp#servers-passed-with-mcp-config-or-strict-mcp-config)). AgEnD checks for that file at launch and, if present, does not apply the switch and says why | Yes, except under a managed `managed-mcp.json` |
| Codex | The private `config.toml` keeps no `[mcp_servers.*]` table of the person's (today it keeps all but AgEnD's, `codex.ts:106-118`) | Codex merges several layers: system, user, profile, trusted project layers (`.codex/config.toml` in the workspace and its parents), cloud-managed requirements, and plugin-provided servers ([configuration precedence](https://developers.openai.com/codex/config-basic), [plugins](https://developers.openai.com/plugins/build/plugins)). A server in any one of them survives the private file. **Active** only when AgEnD has established the effective server set across every layer for that launch and it holds AgEnD's connector alone. **Partly**, naming what still loads, when a layer adds a server. **Not verified** when a layer cannot be read by AgEnD (cloud-managed config, for one) | Yes, with that check; otherwise "Partly" or "Not verified" |
| Muse | The private `settings.json` keeps no `mcpServers` entry of the person's (`muse.ts:898-911`) | Not checked: whether Muse reads project or plugin servers too. Card S4 starts by finding out | Yes, once that is known |
| Kiro | The agent file sets `includeMcpJson: false` (`kiro-agent.ts:133`) | Legacy and resume-transition launches write the shared `mcp.json` instead (`kiro.ts:1883-1899`), so the switch cannot apply there | Agent-file mode only |
| Grok | No per-agent switch verified for 1.0.70. The current guide documents managed MCP filtering ([Grok MCP](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/07-mcp-servers.md)); whether it can serve per agent is to be checked | Everything | No: Settings shows the hint |
| Antigravity | One global file for every agy, and `--app_data_dir` does not move it (`antigravity.ts:410`) | Everything | No: Settings shows the hint |
| OpenCode | `OPENCODE_CONFIG` could point at a private file; AgEnD does not set it today | Everything | No: Settings shows the hint |
| Windows panes | Claude Code already gets only AgEnD's server; Codex layers over the person's config | | Not offered on a Windows computer until card 1f |

Default: **on for agents created after this ships**; existing agents keep loading their CLI's own servers until
an administrator switches it on, so nothing disappears under a running agent. Bringing a server in offers to switch
it on for the agents chosen.

**Who can do this.** Fleet administrators. A stdio server is a command that runs as the Fleet's own account, so
adding one is the same power as editing `fleet.yaml`, and the Settings change follows the rules every other Fleet
setting follows.

**What the first slice does not add.** Approvals (2a): these are servers that every agent of that CLI already uses
today without one. The slice narrows who sees them; it does not widen anyone's reach. Per-agent accounts (C21):
every chosen agent uses the one token the administrator saved, which is the ask. OAuth sign-in for web-address
servers: only static tokens and headers at first. A catalog (5a).

**What this costs.**

- The Fleet process now starts and watches the administrator's servers. A server that hangs costs a call its time
  limit, not the connector its listing.
- Every chosen agent acts with the same token, so a server's own log no longer tells agents apart. AgEnD's log of
  the call does (the caller is known from the socket).
- A server whose behaviour depends on the agent's working directory (a filesystem or git server) sees the Fleet
  process's directory instead. Such servers stay in the CLI's own configuration for now; Settings says so when
  importing one whose command names a path.
- An agent on a Grok, Antigravity or OpenCode backend gets the gateway servers **and** its CLI's own until those
  backends gain a switch.

## 5. Context cost: load on demand where the CLI does not

Two ways to show tools to a model:

- **All listed**: every tool with its full description. Right for CLIs that defer on their own (Claude Code,
  Codex catalog models, Grok): they already load a description only when needed.
- **Find on demand**: the list holds the everyday tools in full, plus two small tools:
  - `agend_find_tool`: "what can I do about X?" returns matching tools with their descriptions.
  - `agend_use_tool`: runs one of them by name.

  A short index, one line per switched-on module, goes into the connector's opening instructions so the model
  knows what exists.

**What each CLI does on its own (refreshed 2026-12-07).** From each CLI's documentation and the installed
binaries; no CLI was run. "On demand" means the model first sees tool names (or nothing), and reads a tool's full
description only when it searches for or opens it.

| CLI (version read) | MCP tools on demand? | How it is switched, and limits | Sources |
|---|---|---|---|
| Claude Code (2.1.337) | **Yes, by default** with Anthropic's own API | `ENABLE_TOOL_SEARCH`: unset or `true` defers every MCP tool; `auto` defers once MCP descriptions pass 10% of the context window, `auto:N` at N%; `false` loads everything. Per server, `alwaysLoad: true` never defers. Older models (before Opus/Sonnet 4 and Haiku 4.5) load everything | [Tool search](https://code.claude.com/docs/en/agent-sdk/tool-search), [MCP](https://code.claude.com/docs/en/mcp), [changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) (2.1.7 `auto`, 2.1.9 `auto:N`, 2.1.121 `alwaysLoad`) |
| Codex (0.169.0) | **Yes, when the effective model's catalog entry allows it** | No setting. The 0.169.0 planner defers MCP tools behind a built-in `tool_search` when the effective model's metadata says `supports_search_tool` and the tools are exposed for search; on by default since 0.142.2. A model missing from the catalog falls back to `false`. The predicate is the model entry, not the provider: a custom provider can use a catalog model, and an explicit model catalog in the config replaces the bundled one | [0.142.2 release](https://github.com/openai/codex/releases/tag/rust-v0.142.2), [0.169.0 planner](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/tools/spec_plan.rs), [0.169.0 config](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/config/mod.rs), [tool search guide](https://developers.openai.com/api/docs/guides/tools-tool-search) |
| Grok (1.0.70) | **Yes, always** | Built-in `search_tool` and `use_tool`, keyed `server__tool` (one `__`, at most 256 characters). No switch or threshold; a server can only be `enabled` or not | [Grok user guide: MCP servers](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/07-mcp-servers.md); the binary's `search_tool` text |
| Muse (1.4.25) | **Unclear** | The binary carries a tool-search record and `defer_loading`, but no switch, threshold or documentation was found. Claude's `alwaysLoad` is dropped when Muse imports a Claude config. The 2026-10-31 capture sent everything | No public documentation; binary strings only |
| Kiro (binary 3.3.0) | **Depends on the engine and saved settings**: V3 on by default (2.31 and later) unless settings switch it off; V2 off unless switched on and a threshold is met | V2: `toolSearch.enabled` (default false), thresholds `toolSearch.minPct` (default 5) and `toolSearch.minTokens` (default 50,000). AgEnD pins the engine per launch (`kiro.ts:1104-1116`), so the binary version alone does not say which an agent gets: V3 agents defer, V2 agents defer only when `toolSearch.enabled` is saved **and** at least one threshold is met (both at 0 means whenever MCP tools exist). V3's default can be overridden by saved settings. Tools are keyed `server::tool` | [Kiro: tool search](https://kiro.dev/docs/mcp/tool-search/) |
| Antigravity (not determined) | **Yes, by default**, by files | Each tool's schema is written to a file the model reads before calling the built-in `call_mcp_tool`. `"eager": true` per tool loads it up front. Falls back to everything if the files cannot be written | [Antigravity: MCP](https://antigravity.google/docs/mcp); the binary's `call_mcp_tool` text |
| OpenCode | Not checked | Not installed on the surveyed computer | |

What changed since draft 3: on-demand loading is now the normal case, not the exception, wherever it is in
effect. **Where deferral is in effect**, a tool the gateway adds puts its name in the model's context rather than its
whole description, so an administrator's server with 30 tools adds 30 names, not 30 descriptions. That is what
makes section 4.1 affordable without "find on demand". Whether it is in effect depends on the agent, not the CLI
alone (Codex's effective model, Kiro's engine, Claude Code's API and model), and what a request actually costs is
left to card 1e to measure.

Proposed rule (unchanged in shape, narrower in reach):

| Backend | Default |
|---|---|
| Claude Code (Anthropic API, a supporting model), Codex whose effective model entry has `supports_search_tool`, Grok, Kiro where its engine and saved settings put tool search in effect (V3 not switched off; V2 enabled with a threshold met), Antigravity | All listed |
| Muse, Codex whose effective model lacks that entry, Kiro where tool search is not in effect, OpenCode, and any backend not yet measured | Find on demand |
| Any agent on a Windows computer whose list would pass the pane limits | Find on demand |

AgEnD must not switch the CLI's own on-demand loading off for ordinary agents. Today it does so only for the
Classic guard, the personal profile and two Hub sandboxes, which carry few tools.

Where this fact lives: as a capability in the existing CLI registry ("defers tool descriptions: yes / no / depends
/ not measured"), whose completeness test already forces every new CLI to answer. "Depends" names the condition
AgEnD resolves per launch: Codex's effective model entry, Kiro's pinned engine. Muse and OpenCode are "not measured"
until card 1e captures a request.

- "Everyday tools" are the ones an agent needs on almost every turn (reply, messaging, reporting a result, the
  task board). Starting point: today's `minimal` set plus reporting and tasks. Target for Muse: from about 84 KB
  per request to under 15 KB. To be measured, not assumed.
- Per agent, under Advanced: **How tools are shown** / 「工具的顯示方式」: Automatic / All listed / Find on demand
  (自動 / 全部列出 / 需要時再找). Automatic follows the table.
- Both ways use the same fixed manifests, so the listing rule in section 3 holds for both.

What this costs:

- One extra step the first time an agent uses a module tool, and a model can fail to look for a tool it would
  have used had it been listed. Core tools stay listed for that reason.
- The CLI no longer checks the input shape; the connector must, and must return a readable error.
- Any per-tool view in the CLI shows only "agend_use_tool". AgEnD's own log must name the real tool. The web
  chat's activity block reads tool names from the CLI's own transcript, so it would show the wrapper for every
  module call: the result carries the real tool's name for the block to show, and a call that was handed off
  shows as still working, then links to the delivered result, so it does not look finished.
- `agend_use_tool` must run the real tool's own caller and permission checks, not a check on the wrapper (Cairn).
  Cairn sees no blocker in our own path, but it is unproven, and Muse's and Kiro's limits are unknown: card 1e
  starts with a trial.

## 6. Approvals through AgEnD

Why AgEnD's own flow: agents run unattended, Claude Code runs with its own prompts off, and each CLI asks
differently. A module tool marked "needs approval" is approved in one place, the same way on every backend.

**How it works**

1. The agent calls the tool. It returns at once: "Waiting for approval. You will get the result as a message."
   The call is not held open (the existing pattern, per Sentinel).
2. A request appears in the web's **Needs you** list and as a message with buttons in the Fleet's Discord or
   Telegram General. It shows the agent, the module, and exactly what will happen, in plain words.
3. A Fleet administrator presses a button. The press must come from a verified person, as for other go-aheads.
4. On **Approve**, AgEnD runs exactly what was shown and sends the result to the agent as a message. The agent
   does not call again, so what was approved is what runs.
5. On **Don't allow**, or after 30 minutes with no answer, the agent is told so and can say so.

| | EN | zh-TW |
|---|---|---|
| Title | {agent} wants to use {module} | {agent} 想使用 {module} |
| Detail, example | Open `https://example.com/report` in the browser and read the page. | 用瀏覽器開啟 `https://example.com/report` 並讀取頁面。 |
| Buttons | Approve once · Always allow for this agent · Don't allow | 同意這一次 · 這個 Agent 一律同意 · 不同意 |
| Expired | Not approved in time. Nothing was done. | 沒有在時間內同意，沒有執行任何動作。 |

**Three approval shapes**, chosen by the module for each tool:

- **Each time**: one request per action. For rare, weighty actions (sending a file out, changing sharing).
- **Always allow, within a scope**: the administrator's "always" is remembered for that agent and that scope,
  such as one website or one SharePoint site. Listed in Settings, removable there.
- **A session**: for computer use and long browser tasks, where a request per click is unusable. "Let {agent}
  control the desktop for this task, up to 30 minutes", with a Stop button while it runs.

**Signing in is an approval too.** SharePoint needs a Microsoft sign-in code. Today the agent prints the code in
chat. As a module, the same Needs you request carries the code and the link, and the person signs in on their own
device.

What this costs, plainly:

- **Approval fatigue.** Too many requests train people to press Approve. Hence "always allow" scopes and sessions,
  and reads that need no approval at all.
- **"Always allow" is a standing permission.** Text an agent reads on a web page or in a file can then steer it
  within that scope without anyone being asked.
- **A session is trust for its whole length.** During a computer-use session the agent can do anything the
  desktop account can do.
- **One account for all, unless chosen otherwise.** By default a module signed in as the Fleet owner acts as the
  owner for every agent that has it: an agent with SharePoint reads what the owner can read. Because the manifest
  asks for "an account of kind Microsoft" and not "a sign-in", the account can be chosen per agent in the existing
  Accounts view, as CLI accounts are. That turns this from a given into a setting; the default stays the Fleet's.

## 7. Desktop Claude and Codex apps on the same connector

One connector. Agents reach it by the four ways in of section 1.1; a person's app adds two more. The module
manifest says which callers each tool serves, and the gateway behind them is the same (section 2.3.1).

| Way in | Who the caller is | What it reaches | Transport |
|---|---|---|---|
| A Fleet agent (today) | The agent, established by its way in (section 2.3.1) | Core and the agent's modules | The four ways in of section 1.1 |
| A person's app, to their own Fleet | The signed-in Fleet person | "Talk to my agents": list them, send a message, read the answer, see the task board. Modules marked for apps | On the AgEnD computer: a local command the app runs, no network. From another computer: the Fleet's web address, with the web sign-in |
| A person's app, to the Hub | The signed-in company person | The **Hub module** as a person: rooms, asking shared agents, people search | The Hub's address, with company sign-in |

**How `hub-mcp-agent.md` folds in.** Its step 1, the app as the person's hands on the Hub, is the third row: the
Hub module with a person as the caller. Everything in that spec about sign-in, consent, "Wang via Codex", the
administrator's and room's switches, limits and costs stands; only the framing changes from "an MCP service on the
Hub" to "the Hub door of the AgEnD connector". Its tools become the Hub module's person-facing tools, and the four
Fleet-agent room tools are the same module's agent-facing tools. Its step 2 (the inbox) stays on hold, as P6 in
`hub-personal-agent.md` recommends.

**The second row has two halves.** On the AgEnD computer it **exists**: a person's desktop app uses `agend
connect` (#4041, card 4a), a local command that needs no certificate and no network sign-in. It gives the owner's
stated goal for managers ("ask the agents they are authorized to ask") a desktop form without waiting for the
Hub's certificate. **From another computer it is proposed** (card 4b): the Fleet's web address with the web
sign-in.
Today the Fleet connector has no HTTP door: agents reach it over their own socket (Cairn), and a person's app
on the AgEnD computer reaches it through `agend connect` (#4041). The Hub's `/mcp` door, with app OAuth and
consent, is the Hub's, not the Fleet's. A door for a person from another computer needs its own binding: the signed-in session decides which agents the caller owns or may ask; a name sent by the
app is never trusted.

What an app caller must never get: the tools that let an agent act as the Fleet (create or delete agents, change
settings, approve requests). An app can ask an agent; it cannot be an administrator.

What this costs: the same as section 9 of `hub-mcp-agent.md`. What the app reads leaves to that app's AI
provider; a token on the person's computer acts as them; posts are written by an AI under a person's name.

## 8. What stays as it is

- **Tool sets.** They keep shaping Core. Replacing them with modules is a later clean-up, not a condition.
- **Skills.** Still `SKILL.md`, brought in only when relevant (section 2.9).
- **Each CLI's own MCP servers and tools.** AgEnD never edits or deletes the CLI's own files. An agent with
  **Only AgEnD's MCP servers** on (section 4.1) is launched so that its CLI does not load them; the person's own
  use of that CLI outside AgEnD is unchanged.
- **Personal agents** (`hub-personal-agent.md`): they run with no AgEnD tools, so no modules.

## 9. What the whole design costs

- **One place to fail.** If the connector or the Fleet process is down, every ability is down, on every agent.
  Separate module processes and per-call time limits keep one module from taking the rest with it.
- **Wider reach for every agent.** Today a browser exists only where someone installed it. With modules, any agent
  is one switch away from the browser, SharePoint or the desktop. Defaults are off, the switch is an
  administrator's, and risky tools need approval, but the reach is still wider than today.
- **AgEnD becomes the only gate** where the CLI's own prompts are off. A mistake in our approval flow has no
  second check behind it.
- **We own the modules.** Each module we write is ours to keep working as SharePoint, browsers and desktops
  change. A wrapped server shifts that work to its authors and adds outside code under the Fleet's OS account;
  process isolation does not contain it (section 2.10).
- **Descriptions are instructions to a model.** A wrapped server's tool descriptions reach the model as written.
  Recording them and stopping on any change (section 2.6) is the guard; it depends on someone reading them.
- **More moving parts.** Each module is a process to start, watch and stop. The first call after an idle period
  is slower, and a per-agent module costs memory for each agent that uses it.
- **Find on demand** trades context for an extra step and some missed tools (section 5).

## 10. Phases and cards

| Card | What | Size | Depends on |
|---|---|---|---|
| 1a | Manifest format and the gateway's registry. Core and Hub described by manifests. Listing reads manifests and saved settings only; every check runs in the gateway; a missing need answers "not available". The format includes where a module runs, accounts by kind, and the name rule the Windows panes need | M | M-3183 |
| 1f | One gateway behind every way in: the Windows pane relay and one-shot helper answer listings from a list carried at launch; module rules, hand-off for long calls and large results, and approvals apply there and on `agent_mode: cli`; "restart to apply" for agents on a Windows computer; the 128-name rule | L | 1a, 1b |
| 1b | Module processes: lazy start, routing with the caller attached, the 30-second answer and hand-off for long calls, hard limit and cancel, crash and repeated-failure rules, idle stop, per-Fleet and per-agent processes. Proven with a small test module | L | 1a |
| 1c | Drift: manifest recording at build time, the build test, the check at each process start, the version and hash check before starting | M | 1b |
| 1d | Settings: the Modules list per agent and the Fleet default, with the states in section 4 | M | 1a |
| 1e | Measure the catalog per backend (bytes per request, every backend we ship, Antigravity and OpenCode included) and record the answer in the CLI registry; trial "find on demand" on Muse, then build it with the Automatic rule; the real tool's name in the web chat's activity block | M | 1a, M-3184 |
| 2a | Approvals: a stored request, Needs you and chat buttons, run-on-approve, expiry, "always allow" scopes in Settings | L | 1a |
| 3a | SharePoint files module, with sign-in through an approval request. The first new ability on every backend | M | 1b, 1c, 2a |
| 3b | Browser module, wrapping an existing browser server at a fixed version | L | 3a |
| 3c | Computer use: its own design first (session approval, live view, Stop), then the module | L | 2a, 1b |
| 4a | A person's desktop app to their own Fleet, by a local command | M | 1a |
| 4b | The same from another computer, by the Fleet's web address and sign-in | M | 4a |
| 4c | The Hub door: `hub-mcp-agent.md` step 1 as the Hub module for a person | L | 1a, the Hub's trusted certificate |
| 5a | The curated catalog: entries with exact version, hash and our manifest; install, update when idle, remove | L | 1c |
| 5b | A server an administrator adds: record its manifest, classify tools, review on change | L | 5a |
| 6 | Clean-up: dashboard switches become modules; decide whether tool sets do too; an operating-system sandbox for module processes before launch | M | 1d |

Suggested order: 1a → 1b → 1c → 2a → 3a gives the owner one new ability working on every backend, in its own
process, with approvals, which proves the model end to end. 1d and 1e run alongside. 1f follows 1b and must land before any module is
offered to an agent on a Windows computer. 4a can go any time after 1a.

### 10.1 The smallest first slice (M-4230)

The owner's ask in section 4.1 comes before the SharePoint module. The slice takes from 1a, 1b, 1c, 1d and 5b only
what that ask needs:

| Card | What | Size | Depends on |
|---|---|---|---|
| 0 | Keep the launch token out of shared places: OpenCode writes it into the workspace `opencode.json`; Antigravity exports it into agy's whole process tree. Independent of the gateway; worth doing first | S | |
| S1 | Server registry: `mcp_servers.<id>` in `fleet.yaml`; secrets in the gateway's own secret file through the write-only path, never the Fleet's `.env`; the recorded tool list with its hash and echoed secrets removed; the name rule and clash check; `instances.<name>.mcp_servers` and `defaults.mcp_servers`. Includes the restart-path proof with synthetic values listed under "Secret handling rules" in section 4.1 | M | |
| S2 | Gateway calls: the connector lists recorded tools for the agent's servers from disk and announces changes; the Fleet process starts one process per server on first call, stops it after 10 idle minutes, applies the 60-second limit, refuses with the reason when it cannot start or its tools changed; secrets resolved only into that server's start or request, credentials bound to the saved origin with no cross-origin redirect | L | S1 |
| S3 | Settings: the MCP servers tab (add, secrets, test and read tools, choose agents, Fleet default, review a change), the row in Tools & modes, and bringing servers in from Claude Code, Codex, Kiro and Muse files with the credential rules of section 4.1 (every imported value opaque until marked Plain, no secret arguments or query values, HTTPS for any secret, userinfo refused) | M | S1, S2 |
| S4 | **Only AgEnD's MCP servers**: the per-agent switch for Claude Code (not under a managed `managed-mcp.json`), Codex (with the project-layer and plugin check), Muse (once its other sources are known) and Kiro (agent-file mode), shown as active only after the effective server set is checked at launch; the hint for the rest | M | S2 |

S1 to S4 replace, for every server an administrator moves into AgEnD:

- **Setting the server up by hand** in each CLI, and in each Claude account, with its token copied into each.
- **Codex and Muse copying the token** into every agent's private home at every launch.
- **`claude-mcp-carry.ts`** copying servers and tokens between Claude accounts, and its Needs you "missing server"
  check. Both stay for servers people keep in their CLI, and can go once no agent relies on that.
- **Later, not in the slice:** the Classic restricted room's copy of the owner's server definitions
  (`classic-cli-guard.ts`) can name AgEnD's servers instead.

Not in the slice: Grok, Antigravity and OpenCode isolation, which needs each CLI to offer a switch first; agents on
a Windows computer (1f); approvals (2a); hand-off for long calls; per-agent accounts; OAuth; "find on demand"
(1e). After the slice the order of section 10 resumes with 2a and 3a; SharePoint then arrives as one more server
behind the same gateway.

## 11. Open questions, with recommendations

**What the first slice needs decided.** Of C1–C22, the slice (section 10.1) needs only these. The rest keep their
draft 3 recommendation and wait for the card that needs them. The owner decided C7, C11, C17 and C23–C25 on
2026-12-08: C11 with the name below, the others as recommended.

| # | For the slice | Recommendation |
|---|---|---|
| C1 | Amend | Servers an administrator adds come **first** (owner, 2026-12-07), without a catalog. Shipped modules and the curated catalog follow |
| C2 | Amend | The first "module" is any server an administrator moves in, such as the documentation wiki server already set up by hand. SharePoint stays the first module AgEnD writes |
| C3 | Keep | Listed and refusing with the reason |
| C7 | **Decided** (owner, 2026-12-08) | Gateway servers while a shared agent answers a Hub question: **off by default**, the owner can allow it per agent. The administrator's token must not be usable by a Hub asker. The setting is `instances.<name>.mcp_servers_in_hub_answers: true`. It is off unless set to true and applies when the agent restarts (leader, 2026-12-08) |
| C8 | Narrowed | Not needed for the slice: most agents' CLIs now load on demand themselves, where the conditions in section 5 hold. Muse, Codex models without tool search and Kiro where tool search is not in effect stay on card 1e |
| C11 | **Decided** (owner, 2026-12-08) | Name in Settings: **"AgEnD connectors"** / 「AgEnD 連接器」 for this tab. Its help text says each one is an MCP server. The per-agent switch is **"Only AgEnD connectors"**. "Modules" stays the word for what AgEnD ships |
| C14 | Narrowed | One process per Fleet only. Per-agent processes wait for a module that keeps state per agent |
| C15 | Keep | A server whose tools changed is refused until an administrator reviews the change |
| C16 | Narrowed | A 60-second limit; the 30-second hand-off comes later |
| C17 | **Decided** (owner, 2026-12-08) | A server's version is whatever its command fetches (`npx some-server` follows the latest release). Recommendation: show the command, recommend a pinned version in the hint, and rely on C15 to catch a changed tool list; no enforcement in the slice |
| C18 | Keep | Idle stop after 10 minutes |
| C23 (new) | **Decided** (owner, 2026-12-08) | Default of **Only AgEnD connectors**: on for new agents, off for existing agents until an administrator switches it on |
| C24 (new) | **Decided** (owner, 2026-12-08) | Servers that depend on the agent's working directory (filesystem, git): stay in the CLI's own configuration for now, rather than starting one process per working directory |
| C25 (new) | **Decided** (owner, 2026-12-08) | Imported values (environment, headers, arguments, query): opaque by default, because AgEnD cannot tell which are secret; never shown or written to `fleet.yaml` until the administrator marks one Plain. An opaque argument or query value stops the import in the first slice |

**"Only AgEnD connectors" is all or nothing** (leader, 2026-12-08). While it is on, the CLI loads only AgEnD's
connector, so a working-directory server it keeps for itself (C24) is left out too, and the launch check names it. An
agent that needs one keeps the switch off.

**Which agents use a server applies when the agent restarts** (leader, 2026-12-08). Not every CLI picks up a changed
tool list, so a restart is the one promise that holds for all of them. The connector still announces the change
(section 3), and a CLI that takes it gets it sooner.

Not needed for the slice: C4–C6 (approvals), C9 (desktop apps), C10 (tool sets), C12 (computer use), C13 (decided),
C19 and C20 (Windows), C21 (per-agent accounts), C22 (catalog versions).


| # | Question | Recommendation |
|---|---|---|
| C1 | What a module is, and where modules come from | **Decided 2026-11-15**: an MCP server in its own process with a manifest. Shipped with AgEnD first; later a curated catalog; servers added by administrators only. No open marketplace. |
| C2 | Which module first? | **SharePoint files.** The skill exists, the need is real, and its sign-in exercises the approval flow. Whether we write it or wrap an existing server is the builder's call after looking at what exists for protected Excel. |
| C3 | A tool whose module cannot work right now: listed and refusing, or hidden? | **Listed and refusing with the reason.** It is what keeps listing fixed and fast. |
| C4 | Who approves? | **Fleet administrators**, on the web and in Discord or Telegram. Not the agent's team lead agent, not another agent. |
| C5 | On approval, does AgEnD run the action, or does the agent call again? | **AgEnD runs it** and sends the result. What was shown is what runs. |
| C6 | "Always allow" scopes? | **Yes**, per agent and per scope, visible and removable in Settings. Without them approvals become noise. |
| C7 | Modules while a shared agent answers a Hub question | **Outside-reaching modules off by default**, owner can allow per agent. |
| C8 | "Find on demand" default | **Automatic by backend**, from measurements; a per-agent override under Advanced. |
| C9 | Desktop apps: which door first? | **The person's own Fleet by local command (4a).** No certificate needed. The Hub door waits for the Hub's certificate. |
| C10 | Do tool sets become modules? | **Not now.** Decide after modules have shipped and the Settings card can be judged as a whole. |
| C11 | The words "connector" and "module" in the product | **Keep both** / 「連接器」「模組」. In Settings the row names carry the meaning ("SharePoint files"), so the words matter little. |
| C12 | Computer use on whose desktop? | **Its own design.** The AgEnD computer is usually a server with no desktop; a paired Windows computer (Runtime) is the likelier target. |
| C13 | Do Core and Hub become separate processes too? | **No.** They are Fleet functions and stay inside the gateway, described by the same manifests. |
| C14 | One process per module, or per agent? | **The manifest decides**: one for the Fleet when nothing is kept per agent, one per agent when it is (browser, computer use). |
| C15 | A server whose tools change after an administrator added it | **Pause it until the administrator reviews the change.** Never accept on its own. A shipped or catalog module that differs does not run at all. |
| C16 | A call that takes longer than a CLI waits | **Answer within 30 seconds; hand off the result as a message.** Hard limit 5 minutes by default, 30 at most. |
| C17 | When does a module update? | **With an AgEnD release at first.** Between releases only once the catalog exists, only to an exact version we listed, and only when the module is idle. |
| C18 | Idle stop | **10 minutes.** Saves memory on a busy host; costs a slower first call afterwards. |
| C19 | More than 128 tools for an agent on a Windows computer | **Find on demand there**, not a higher limit. The limit also bounds what a launch carries; the builders may still raise it if measurement says so. |
| C20 | Say in the manifest which computer a module runs on, from the first version? | **Yes.** Everything runs on the AgEnD computer at first, but the field avoids a format change when modules run on a paired Windows computer. |
| C21 | Module sign-ins | **An account of a named kind, chosen per agent in Accounts**, defaulting to the Fleet's. |
| C22 | Module versions and hashes | **In the same ledger as audited CLI versions**, one verification path. |
