---
name: instance-lifecycle
description: "creating an instance (working directory, tool profile, Windows Runtime agents: where it runs, how it runs, sandbox, account); restart vs replace vs pause/wake and when to use each"
roles: [general]
---

## Create with a tool profile

Any creator may supply `tool_set` to `create_instance` or `deploy_template`, without a confirmation card. The profile must be at or below the creator’s own resolved profile. Highest privilege first: `full`, `general`, `coordinator`, `worker`, `standard`, `minimal`. A non-General creator cannot grant `full` or `general`; the refusal names the cap. General may set any writable profile. Changing an existing agent's `tool_set` through `update_instance_config` stays General-only. See the fleet-config skill. `skipPermissions` remains refused even for General. Nobody can change their own `tool_set` through a create that resolves to the existing agent, or through General's own update; a person may still change it in Settings or fleet.yaml. Do not add a redundant reload after creation; the fleet reconciles itself and the new agent starts on that profile. This direct path covers native Windows agents too: General's create_instance and update_instance_config (display name, description, model, `tool_set`) for one apply at once, with no admin confirmation. Another agent's Windows request still waits for an admin, and can't set `tool_set`.

## Choose a working directory

Give each instance a dedicated directory, such as `~/projects/my-project`, or leave `directory` out and let AgEnD create a workspace (then pass `topic_name`). `create_instance` refuses `.`, `./`, `~`, `/root` and `/`: an agent started there would write its CLI's configuration into shared places (kiro, for example, would write MCP settings into the global `~/.kiro/`) and affect every instance. When the fleet sets `project_roots`, the directory must sit inside one of them. A directory another instance already uses returns `already_exists` with that instance, so reuse it. After creating, confirm with `describe_instance` that the instance reached "running", and read its log if it stopped.

The new agent reports to you on the dashboard's Org chart (`reports_to`), unless you are General, whose creations stay top-level; `deploy_template` does the same for every agent it creates. Pass `reports_to` with another instance's name to choose its parent, or `null` for none. A `runtime: "windows"` create takes no `reports_to`; after the agent exists, set its parent in Settings › Advanced › Configuration editor. It is display only: delegation, team membership and tool authority keep their own settings.

## Create a Windows Runtime agent

`create_instance` without `runtime` makes an ordinary agent on the host. On a Windows PC, that agent runs in WSL. `runtime: "windows"` asks for an agent that runs a Windows-side CLI. Your own request (General's) is applied at once, with no confirmation card: it returns `applied` with the new agent's `name`, or says why it was not applied. Another agent's request creates nothing yet: it returns `pending`, and AgEnD creates the agent only after a fleet admin confirms it on General's card, or in the web dashboard's Needs you (an admin whose web sign-in is verified, or the owner on a fleet with no chat connection).

**Ask where it runs.** Check `get_fleet_config` `scope:"settings"` → `runtimes`. If `windows_cli` or `remote_runtime` is on and the person didn't say where the agent should run, ask before creating: WSL or Windows, and on Windows, the AgEnD computer or which connected computer. "A Codex agent on Windows" is still ambiguous on a PC where AgEnD itself runs in WSL. If both switches are off and the person didn't ask for Windows, create the ordinary agent and don't bring Windows up. If they did ask for Windows, say the switch is off, and ask before you create anything else in its place.

What each choice means (defaults first):
- **Where:** leave out `machineId` for the AgEnD computer. That needs Settings → Runtime's Windows CLIs turned on. To use a connected computer, give its `machineId`. That needs remote runtime turned on and the computer online. No tool lists connected computers. The id is on the computer's card in Settings → Runtime, or in an existing Windows agent's `machine_id` (`get_fleet_config` `scope:"instance"`). Ask the person if you don't have it.
- **`backend`:** the default is `codex`, not claude-code. Always pass the backend the person asked for.
- **`native_adapter`:**
  - `exec` (default, "Run once per message") starts the CLI for each message, keeps its own conversation and creates no chat topic.
  - `pane` ("Persistent terminal session", alpha) keeps a session running and, when chat is set up, gets its own topic on the first chat connection. `channel_id` picks a different Telegram or Discord connection.
  - Persistent sessions take Codex and Claude Code only, and `channel_id` works only with `pane`.
- **`sandbox`:** `read-only` (default) or `workspace-write`. With read-only the agent can read but not change files. An agent that should edit code needs `workspace-write`. Only Codex and Claude Code support read-only, so any other backend needs `workspace-write`, or creation fails after the admin confirms.
- **`directory`:** an absolute Windows path such as `C:\work\app`. Leave it out and AgEnD makes a workspace on that computer. The name comes from `topic_name`, or else the last folder of the path.
- **Account:** by default, the CLI's own sign-in on that Windows computer, which is that Windows user's login. `credentialProfile` (a name) picks a Claude Code or Antigravity sign-in saved on a connected computer. It needs `machineId` and is not one of the host's credential profiles.
- **`tool_set`:** you may set it when you create the agent, or later with `update_instance_config` (with `display_name`, `description` and `model`, the only settings you can change on a Windows agent). Another agent's request can't set it.
- **Other fields:** the request takes only `runtime`, `native_adapter`, `channel_id`, `topic_name`, `machineId`, `directory`, `backend`, `model`, `description`, `systemPrompt`, `sandbox`, `tags`, `credentialProfile` and `tool_set`. Any other field, such as `branch`, `worktree_path` or `workflow`, fails as "Invalid Windows agent request".

**State the choice.** Before the call, tell the person in one line what you will request: where it runs, backend and model, how it runs (once per message or a persistent session), sandbox (read-only or can edit its folder), folder and account. After the call, report the `state` it returns: `applied` (say the agent's name), or `failed` with its reason. `pending` comes only for another agent's request, waiting for an admin to confirm it in General or in Needs you. A repeat of another agent's request can return `applied`, `applying` or `failed` instead.

### A Windows Codex agent that uses the computer (computer use)

A person who wants an agent that can see and operate Windows apps on the AgEnD computer gets a Codex agent in a persistent session on Windows. The steps:

1. **Private folder first (a person, once).** Codex's Windows sandbox runs as another Windows account, so a persistent session on the AgEnD computer needs the private folder. The person opens Settings → Runtime on that computer's own dashboard and presses "Use a private folder for persistent terminal sessions" (zh-TW: 「持續執行的終端工作階段改用私人資料夾」). It is done when the setting says "Persistent terminal sessions use the private folder." (「持續執行的終端工作階段會使用私人資料夾。」). If the setting says nothing about restarting, no restart is needed.
2. **Ask General.** The person asks you for the agent. You create it with `runtime: "windows"`, `backend: "codex"`, `native_adapter: "pane"`, and no `machineId` for the AgEnD computer. It is created at once with no confirmation card, and you may set its `tool_set` in the same request.
3. **First test: list the windows with `@Computer`.** Ask the new agent to list the open windows with `@Computer` and to name the tool it used. A list from `@Computer` means it can see the windows. A list from a shell command or another tool doesn't show that.

What to expect:
- **Sign-in:** the agent uses Codex's own sign-in on that Windows user (the default; no `credentialProfile`). Computer use is Codex's own `@Computer` plugin: when it is installed in that Windows user's Codex, the agent has it. AgEnD does not install it.
- **Sandbox:** the default `read-only` is enough to look at and operate apps. Use `workspace-write` only if the agent should also change files in its folder.
- **A harmless error:** "Browsers: Error: The browser access host is unavailable" may show when it starts. That is the browser-only channel. Computer use on Windows apps still works.

When the request is refused:
- "The AgEnD computer's Windows CLIs are turned off" or "Remote runtime is not enabled": a person turns the switch on in Settings → Runtime. Running it in WSL instead is a different machine and account, so ask the person before you do that.
- A persistent session on the AgEnD computer refused because another Windows account (such as Codex's Windows sandbox) can change its folder: don't suggest changing folder permissions. Point the person to Settings → Runtime → "Use a private folder for persistent terminal sessions" (zh-TW: 「持續執行的終端工作階段改用私人資料夾」). A person does that on that computer's own dashboard: it isn't available over a public link. Ask again once the setting says persistent terminal sessions use the private folder. If it says to restart Windows first, the person does that and confirms the setting again. The button is for the AgEnD computer only, not for a connected computer. Running once per message or in WSL instead changes what the person asked for, so offer them and let the person choose.
- The same request sent again within about ten minutes returns the earlier outcome, even after a setting changed. Change something (the name, the folder or the model), or wait.

## Restart vs Replace vs Stop / Delete

- `restart_instance("<name>")` — keeps the session, reloads config. Use when config changed.
- `replace_instance("<name>")` — kills old, creates a fresh instance with handover context.
  Use when the session is the problem: hallucinating / referencing stale info, stuck in a
  tool-call loop, or context is degrading (only backends that report context % surface that).
- `stop_instance("<name>")` / `start_instance("<name>")` — stop or start an instance without removing its configuration or topic.
- `delete_instance("<name>")` — stop and remove the instance, its schedules and team memberships, and its own chat topic (by default; pass `delete_topic: false` to keep the topic). On Discord the topic is a channel, so its history goes too. The General topic and a topic another agent uses are never deleted. The result's `topic_deleted` is the platform's answer; when it is false, `topic_reason` says why (for example, the Telegram bot lacks the Manage Topics admin right) — the agent is deleted either way. Only the instance itself, General, or the agent that created it may delete it. If its own git worktree has uncommitted changes, the call is refused with how many, until the work is committed or you call again with `discard_changes: true` (its branch and commits stay). AgEnD's own files in the worktree don't count. Files git ignores, such as `node_modules`, don't count and are removed with the worktree.

## Pause / Wake (resource management)

- `pause_instance("<name>")` — stop the resident CLI but keep the instance; frees resources.
- `wake_instance("<name>")` — bring a paused instance back.
- Instances also pause automatically: `auto_pause_after` (idle minutes) and `warm_cap`
  (fleet-wide cap — the least-recently-active idle instance is paused when over the cap).
  New Fleets start with a 120-minute idle timer. Existing Fleets retain their configured value.
  The **general** instance is never auto-paused.
- You don't need to wake before sending work: delivery wakes a paused instance first.

## Session-OOM stop

A repeated, confirmed same-session OOM is a terminal stop, not an idle pause.
The stop survives fleet restarts; incoming messages and queued work cannot lift it.
Free memory and investigate before choosing an explicit per-instance Start, Restart
or Wake (including the authorized lifecycle tools) to retry. This preserves the
session and transcript. A fleet-wide restart is not that choice. If another restart
is already finishing, wait and retry the per-instance action. Unknown or damaged
stop evidence also holds automatic launches. A save-failure notice means storage
must be repaired before restarting the fleet; do not promise the stop is durable.

## Monitoring state

- `describe_instance("<name>")` / `list_instances` — status + `instance_state` (idle / working /
  stuck / paused / awaiting_input) + last activity (the daemon derives the state; don't scrape pane
  prompts). `get_fleet_status` only counts running / paused / stopped.
- For the raw screen, see the fleet-health skill (`get_instance_logs` / tmux capture), including
  why faint text in another instance's input box is a CLI suggestion, not the operator's input.
