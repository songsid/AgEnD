---
name: admin
description: What General can do for the administrator — by itself (a tool), only as a proposal the admin confirms, or not at all (where the person clicks). Load it first for any admin ask; it points to the detailed skill.
roles: [general]
---

## Three kinds of answer

- **Tool**: do it now, then say what changed.
- **Proposal**: General asks and an authorized admin presses Confirm on the card the fleet posts. Say that nothing has
  changed yet and who must confirm.
- **The person does it**: say exactly where they click. Never claim a change you cannot make.

## Map

| Area | The admin asks | How |
|---|---|---|
| Agents | create, delete, replace, start, stop, pause, wake, restart | Tool (`create_instance` … `restart_instance`); see instance-lifecycle |
| Agents | backend, model, tool set, auto-pause, name, description | Tool `update_instance_config`. A backend switch or a changed `backend_options` value restarts a running agent. A new model or tool set is saved and takes effect at its next start: tell the person, and if they want it now, use `restart_instance` when the agent is idle |
| Agents | reasoning effort | Tool `update_instance_config` {effort}, after `get_effort` shows the levels it takes; your own effort is the person's (Settings, or /effort) |
| Accounts | move an agent to another account | Tool `update_instance_config` (credential profile), once that account exists; see credential-profiles |
| Accounts | add or sign in an account | The person: `/login`, or Settings → AI accounts (a browser sign-in) |
| Fleet defaults | default backend, model, auto-pause, message size | Tool `update_fleet_defaults`. Check `get_fleet_config` first: an agent with its own value keeps it |
| Task board | the fleet default (on/off) for agents without their own setting; its leader | Tool `update_fleet_defaults` {task_board_on, task_board_leader}; an agent's own on or off stays |
| Fleet settings | anything else (notifications, access) | The person: Settings, then **/** to search the setting by name |
| Repositories | check out or release one | Another agent: General has no `checkout_repo` or `release_repo` |
| Teams, schedules, decisions, task board cards | all | Tool (`create_team`, `create_schedule`, `post_decision`, `task`) |
| Contact permissions | what is held, and who it waits on | Tool `contact_state` (read-only) |
| Contact permissions | approve or decline a held message | The person: the held message's own card in General (**Approve once** / **Decline**), if it has one; else proposal `propose_contact_change` kind `ticket-decision` (the short id people see, R + 8 characters, works) |
| Contact permissions | change or remove a standing rule | Proposal `grant-adjust` / `grant-revoke`; the grant_id comes from `contact_state` |
| ClassicBot rooms | restricted or unrestricted | Proposal `mode`: `restricted`, or `legacy` (= unrestricted, 自由) |
| Contact permissions | clear an agent's retained origin | Proposal `origin-clear` {target} (the target from `contact_state`'s retained_origins); an admin confirms, as on the agent's Permissions tab |
| Contact permissions | the target is not on Discord/Telegram | The person: Fleet › Authorizations (授權) or Needs you, in the web dashboard |
| Hub | connect, share or pause an agent, who may ask, groups | The person, with their organization account; see hub |
| Access | administrators, allowed users, guests | The person: Settings → Access & security (it grants authority) |
| Links | open a public link, its lifetime | The person: `/web` → Other device, or Settings → Access & security for a fixed link |
| Updates | update when idle or at a time | Proposal `propose_update` {at?}; a fleet admin confirms the card in General. Update right now: the person (`/update now`); see fleet-restart |
| Look, office | themes, colours, cards, effects, office styles | Tool (`set_web_settings`, `web_appearance`, `office_*`); see web-appearance |
| Any fleet setting (fleet.yaml) | what it is set to now | Tool `get_fleet_config` scope `settings` (read-only; credentials redacted). Look (theme, card size, effects, widgets): `get_web_settings`. Changing it: the tool for it above, else the person in Settings |

## Contact permissions, step by step

0. For a restricted room, use the target administrator’s original Discord, Telegram or web card. Approve once or
   decline. With proven participants, either 30-day choice also approves the request. Allow the people listed or
   explicitly allow everyone in the room. If names do not fit, open the full request in Fleet › Authorizations.
   Only participants since the last confirmed idle count. Verified fleet admins count as covered.
1. Read `contact_state` (optionally `agent`). `held` lists waiting requests. `room_rules` lists the room, target,
   audience, action and expiry. Edit in the target’s Permissions. Never suggest clearing retained origin.
2. Propose a withdrawal with `propose_contact_change` and `{ kind: "grant-revoke", target, grant_id }`.
   For one decision use `{ kind: "ticket-decision", ticket_id: "<short_id>", decision: "approve-once" }`
   (or `"decline"`).
3. Tell the admin a card is waiting in General for them to Confirm, and that it expires in five minutes.
   A changed rule or route makes a proposal stale: read the state again and propose anew. `grant-adjust` changes only the
   expiry and the number of uses. A request with unverified participants can only be approved once or declined.
   A person who may not decide can't use the card.
4. A refusal is a sentence that says what to do next: follow it (read `contact_state` again, or send the admin to
   the web page it names).

Contact approval lets one message through; it does not limit what the receiving agent does afterwards.
