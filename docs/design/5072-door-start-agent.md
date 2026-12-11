# Start a new agent from an AI App over the Fleet door (#5072, M-4349)

Status: approved (leader, Fable), 2026-12-10; tool_set corrected at build time (section 3). Built in #5089. The direction is approved, with the leader's answers in section 10 and Fable's review in sections 5 and 7.

Decision (maintainer, 2026-12-10, on #5072): the handoff is one new tool on the Fleet MCP door from #5056. There is no separate
App integration. Selection, preview and confirmation happen in the App's own chat, and nothing reaches the Fleet before the
person confirms. The tool creates a **new** agent and delivers the confirmed content as its first task. It makes no
same-session claim. One operation creates at most one agent and delivers at most one first task, across retries and
crashes. An optional Hub room uses the existing share, request and accept steps. The first slice requires an installed and
connected Fleet. The new agent is top-level with no team unless asked, and it gets the Fleet's default tool_set (section 3).
Line: 2.4.x (`release/2.3.5-alpha`).

Facts about today's code come from `release/2.3.5-alpha` (December 10). Section 1 lists them with their files.

## 1. What exists today

- **The door.** `POST /mcp/fleet` (`src/web-api.ts`, route; `src/muse-door.ts`, protocol) serves plain MCP JSON-RPC to an
  App holding a per-Fleet bearer token. A token is bound to an owner account (`person:<adapter>:<user>`, still an
  administrator on every call) or to the web session that created it (still live on every call). `checkMuseDoorCall`
  re-checks the token, the named link and the binding before the body is read and again after. The door's tools are
  the owner-app tools (`src/connect/protocol.ts`): `list_agents`, `send_message`, `read_answer` and `task_board`.
- **Attribution.** Every door call carries a `DeliverVia`: `"<person> (via Muse)"`, user id `muse-door:<token id>`,
  source `muse-door`, and an `authorityCurrent()` that re-verifies the token and binding. The agent sees the message
  from `<person>@muse-door`. The door writes no audit entry of its own.
- **Creating an agent.** Settings' New agent (`/ui/instances`) and the MCP `create_instance` both call
  `InstanceLifecycle.handleCreate` (`src/instance-lifecycle.ts`). It creates a topic (unless the Fleet is web-only),
  picks a free name (it adds a suffix rather than refusing), writes fleet.yaml, starts the agent and connects IPC.
  On an error it undoes those steps. It is **not** crash-safe: a crash part-way leaves whatever was done, and
  nothing records that a create was under way.
- **Delivery that survives a restart.** `delivery-outbox.db` (`src/delivery-outbox.ts`) admits a delivery once per
  `source_key` (`INSERT OR IGNORE`) and its pump keeps trying until the agent takes it, or marks it failed or
  uncertain. Human control already admits rows as `sourceInstance: "agend-system"`.
- **A bug in today's door** (found while writing this note, fixed in M-4357). By design, `send_message` takes an
  `operation_id` only to read back a send it already returned. The Fleet built a new owner-app service for each door
  request, so over the door even that retry was refused. M-4357 keeps one service per token. Those ids are still kept in
  memory only, which is why `start_agent` needs the durable record in section 5.

## 2. The tool

One new door tool: **`start_agent`**. It is listed only on the door, not on the local owner-app control.

```
start_agent {
  operation_id: uuid            // required. The App makes one per confirmed handoff and reuses it on every retry.
  name: string                  // required, 1–40 characters: the agent's display name. Its id is derived from it.
                                //   Validated as a topic title: no control characters, line breaks or mentions
                                //   (@user, @everyone, <@id>), and not only spaces or punctuation.
  context: string               // required, 1–65,536 bytes of UTF-8: the confirmed content, as the person previewed it.
  description?: string          // ≤ 200 characters. Default: "Started from an AI App by <person>."
  backend?: string              // a backend this Fleet can run. Default: the Fleet default.
}
```

- **Why `operation_id` is required:** without it, a retry cannot be told from a second handoff.
- **Attachments:** the first slice takes text only. The App puts what it previewed into `context`.
- **Why `context` has a cap:** the door's body cap is 128 KiB, and a first task bigger than 64 KiB is a poor message anyway.

The result is one JSON object, the same shape for a first call and for a retry:

```
{ operation_id, state, agent?, task?, message }
  state: "started" | "in_progress" | "refused" | "uncertain"
  agent: the new agent's id (once it exists)
  task:  "queued" | "delivered" | "failed" | "uncertain" (the first task, from the outbox)
```

A retry with the same `operation_id` and the same arguments returns the operation's current state. It never starts a
second agent or sends a second task. The same `operation_id` with different arguments is refused:
`"This operation_id belongs to a different handoff."`

## 3. Authority

- **Who may call it:** whoever may `send_message` over the door may start an agent. That is a token whose binding
  passes the door's call-time gate: an administrator account, or the live web session that created the token. There
  is no new token tier (leader, 2026-12-10). Both kinds of binding can create agents in Settings today, so the tool
  adds no new right. It does let that right be used from outside the dashboard, which is why Fable reviews this design.
- **When authority is checked:** the binding and `authorityCurrent()` are checked again before each step that changes
  something: before the reserve, before the create, and before the settle that queues the first task. If authority has
  ended before the create, the operation is refused and its task is never queued. If it has ended after the create
  but before the settle, the agent stays (it was made with authority) and the task is not queued: state `started`, task
  `failed`, message `"The agent was started, but its first task wasn't sent because this connection is no longer allowed."`
- **No new capability: no `tool_set` argument** (corrected at build time, leader and Fable, 2026-12-10). The earlier
  drafts said a door `tool_set` would go through Settings' New agent grant check. There is none: the New agent form never
  sends `tool_set`, and a web create that carries one is held for confirmation (`settings-http-confirmation.ts`, the
  ordinary-create keys). A door argument would have let a token choose `full` or `coordinator` without that step. So
  the new agent gets what an ordinary web create gets, `defaults.tool_set`, else `worker`, with one cap (Fable): the
  default is the person's setting and may itself be broad, while the door is a token with no caller profile to cap
  against. A default of `full`, `coordinator` or `general` becomes `worker` for a door create. The threat this cap
  names: an App, possibly steered by its own prompt or by content it was given, creating a full-tool agent with no
  confirmation (leader, 2026-12-10). The person changes the tools in Settings. Exact parity with a web create can come
  later, through the held-change path. A `tool_set` argument can come later through
  the held-change path, on its own card.
- **No second General**, and `backend` must be one this Fleet can run.
- **Limits:** one handoff runs at a time per token. A second, different operation while one is `in_progress` is refused
  with `"Another handoff is still starting. Try again when it finishes."` A token keeps at most 1,000 operations, its
  lifetime handoff requests, refused ones included (section 5.1). Past that, a new one is refused, and the existing
  ones still answer their retries. There is no daily cap and no new Fleet-wide agent cap.

## 4. Defaults for the new agent

These are the same as Settings' New agent, except where noted:

- **Placement:** top-level (`reports_to` unset) and no team. The tool takes no team or parent argument.
- **Working folder:** `~/.agend/workspaces/<id>`, created as for any new agent.
- **Channel:** a topic named after `name` on the Fleet's chat connection. A web-only Fleet gets none.
- **`only_agend_connectors`:** the new-agent default.
- **Description:** `description`, else `"Started from an AI App by <person>."`.
- **The first task's text:** what the agent receives, attributed `<person>@muse-door` like a door message. Door sends
  don't use the outbox, so this is the door's first outbox row: a new kind, `fleet_door_task`, delivered through the
  pump's ordinary `fleet_inbound` path without a `from_instance`, so the agent sees the person, not `agend-system`. The
  pump accepts it only from `agend-system` with a `fleet-door:` source key. It is never a `human_control` row and
  carries no human receipt:

  ```
  [Handed over from an AI App by <person>. You are a new agent: this is not a continuation of that App's session.]

  <context>
  ```

## 5. One operation, at most one agent and one task

### 5.1 The operation record

A new table in `delivery-outbox.db` (leader, 2026-12-10), so that the operation and its first task's delivery are
written in the same SQLite transaction:

```
fleet_door_operations(
  token_id, operation_id,            -- primary key
  image,                             -- sha256 of the canonical arguments
  state,                             -- reserved | created | refused
  agent, workspace,                  -- fixed at "reserved", before anything is created
  create_json,                       -- the create's name, description, backend and tool_set (no context)
  task_json,                         -- the first task's outbox admission while "reserved"; cleared when the operation settles
  delivery_id,                       -- the first task's row in `deliveries`, inserted when the operation becomes "created"
  reason, person, created_at, updated_at)
```

**No held rows in `deliveries`** (changed after Fable's review). The first draft enqueued the task at the reserve, with
a hold flag on its `deliveries` row. A survey of `src/delivery-outbox.ts` found eleven groups of code that select, move
or end a `deliveries` row. These include the pump's lane heads (a held head would block its target's whole lane), the
thread supersede, the 24 h expiry and its timer, the boot and generation recovery, failing before begin, five system
cancels, the wake coordinator's stuck notices, the pending-work counts, and `delivery_status` and Fleet traffic. Each
would need the hold, now and in every later change.

Instead, the task waits in the operation row, and `deliveries` gets it only when the agent exists:

- **At the reserve:** the operation row keeps the task's payload (the attributed text, at most 64 KiB). No `deliveries`
  row exists yet, so no outbox path can pick, expire, cancel, count or show it.
- **At a successful settle:** one transaction moves the operation to `created`, inserts the `deliveries` row through the
  outbox's own admit (`source_key = fleet-door:<token id>:<operation_id>`, `sourceInstance: "agend-system"`), stores its
  `delivery_id`, and clears `task`. From then on it's an ordinary queued message, with every existing rule.
- **At a refused settle:** one transaction moves the operation to `refused` and clears `task`. Nothing was ever queued.

The leader's aim holds: the operation and its task are written in the same transaction, and no crash can leave an
agent whose task is lost or sent twice. `source_key` is unique, so a settle that runs twice can't admit twice.

- **What ends a stale `reserved` row:** the reconcile (section 5.3) settles every `reserved` row at startup, and a retry
  settles its own. A row whose token is gone or whose authority fails is refused there. A `reserved` row is never left
  waiting indefinitely: a startup with the reconcile done has none.
- **Kept: the record is the replay fence (#5089 review).** A final row (`created`, `refused`) stays as long as its token
  can call, so a late retry always finds it and never starts a second agent. Rows are removed only for a token that no
  longer exists or is revoked, because that token can never call again. Instead of pruning, a token holds at most 1,000
  operations, counted in the reserve's transaction. Past that, a new handoff is refused with `"This token has reached
  its limit of 1,000 handoff requests. Create a new token in Settings › Access & security › Personal assistant."`
  `reserved` rows are never removed, but the reconcile settles them.
- **Read:** a retry, and the reconcile after a restart, read the row. They never recompute it.
- **Which agent is the operation's (#5089 review).** The create writes `door_operation: <token id>:<operation_id>` on
  the new agent in fleet.yaml, in the same config write as the agent. Only this create writes it. A Settings instance
  write keeps the stored value whatever it sends. The fleet defaults never carry it, whether saved from Settings or
  written into fleet.yaml. `replace_instance` doesn't copy it to the replacement. The agent tools that change an
  agent (`update_instance_config`, `deploy_template`) accept only their listed fields. Working folder and description
  are editable, so they can't identify the agent: a same-name replacement could match both.
- **Context:** the task's text sits in the operation row only between the reserve and the settle. After that it lives
  only in its `deliveries` row, as any queued message's does, and the operation row keeps only the image hash.

### 5.2 The steps

1. **Check and reserve, in one transaction.** Take the per-token lock. If a row exists, compare the image: if it
   differs, refuse; if it matches, return the row's state (section 5.3). Otherwise choose the id: the slug of `name`,
   with a suffix if it is taken or reserved by another row. Then write the operation as `reserved`, with that id, its
   workspace path and the task's payload.
2. **Create.** Call `handleCreate` with the exact id. A new option makes it **refuse** rather than rename when the id is
   taken. It writes the operation's marker with the config, and it asks the call's authority before the topic is made
   and again synchronously right before the config write, so a revoke while the topic is being made creates nothing
   (`"authority_ended"`).
3. **Settle, in one transaction**, after a synchronous authority check (section 5.3). The agent under the id must carry
   this operation's marker; otherwise it is someone else's and the operation is refused (`"name_taken"`). On success:
   the operation becomes `created` and its task is admitted to the outbox, whose pump delivers it once the agent is up.
   The dispatch checks the marker again when it claims the task and up to input, so a replacement made while the task
   waits never receives it: the task fails instead. On a refusal (a bad
   backend, a grant, a second General, authority ended): the operation becomes `refused` with the reason. A refusal is
   final: the App starts a new operation.

### 5.3 Retries and crashes

With the task kept in the operation row until the settle, there are only two states to recover.

**Authority first (Fable, #5079 review).** A retry carries its own bearer, so the call-time gate has just run. The
startup reconcile has no caller, so it rebuilds authority from the row's `token_id` before it re-runs a create or
releases a task. The token must exist and not be revoked, and its binding must hold now: an owner binding still an
administrator, or a session binding whose session is still live. A session-bound row found after a restart usually
fails this, which is the intended result. Without authority:

- **Not yet created:** the operation becomes `refused` (`"authority_ended"`). Its task was never queued.
- **Already created:** it becomes `created` without admitting the task. The result reads `started`, task `failed`, as
  in section 3.

Then:

- **`reserved`, found by a retry or at startup:** look at fleet.yaml.
  - If the reserved id exists **and** carries this operation's marker, the create finished: run step 3 as a success.
  - If the id doesn't exist, nothing was persisted: run step 2 again. It is safe, because the id is still reserved and
    the task is still only in the operation row.
  - If the id exists without this operation's marker, someone else took it: run step 3 as a refusal, `"name_taken"`.
- **`created` or `refused`:** final. Report the state, and the task's outbox state as `task`.
- **A crash inside a transaction:** SQLite rolls it back. Before step 1 commits, the operation doesn't exist and a
  retry starts it afresh. A crash in step 3 leaves `reserved`, which the first case above handles.
- **A create that may still be running** (a retry arrives while step 2 is in progress in this process): compare the
  image first, so a retry with other content is refused, then answer `in_progress`. The per-token lock is in memory, and a restart ends it, which is why the row, not the lock, is the
  truth.
- **The settle's own check:** step 3 checks authority synchronously, right before its transaction, with no `await`
  between the check and the commit. A revoke can't land between them.
- **Not knowable:** a crash after the topic was created but before fleet.yaml was written leaves an empty topic, as any
  `handleCreate` crash does today. The rerun of step 2 makes its own topic. That is a stray topic, never a second
  agent. Answer `uncertain` only if the database can't be read or written: `"The Fleet couldn't confirm this handoff.
  Check the Fleet's agent list before trying again with a new operation."`

## 6. Hub room

The first slice doesn't join rooms. When the person asked for a room, the App says what comes next, and the tool's
`message` on `started` includes it: `"To add it to a Hub room, share the agent from Settings › Hub, then ask the
room's manager to request it. You'll be asked to accept."` That is the existing path: the owner shares
(`HubSharingService`), the room manager requests (`room-agent-requests.ts`), the owner accepts. A later slice may file
the owner's share as part of `start_agent` (an optional `hub_share`). It would still leave the request and the accept
to the room manager and the owner.

## 7. Audit

- **Event log:** each operation writes one entry when it reaches `created` or `refused`, and one for each reconcile outcome, refusals included:
  `logActivity("fleet_door_start_agent", "<person> (via Muse)", "token <token_id> op <operation_id> <state> <agent> <reason>", <agent>)`.
  The token id ties the entry to the token listed in Settings, without its secret.
- **On the agent:** the description says where it came from.
- **On the first task:** it carries the door's attribution, like any door message.

Once settled, the operation row holds no context, only the image hash.

## 8. Copy (user-visible)

The tool's description, which the App's model reads, in English:

> Start a new agent in this Fleet and give it the content the person confirmed as its first task. Use it only after the
> person has seen exactly what will be sent and agreed. It starts a new agent; it does not continue this chat's session.
> The new agent gets this Fleet's default tools (never more than worker): tell the person, and that they can change them in Settings.
> Reuse the same operation_id when you retry.

The result messages are the ones quoted above, plus:

- `started`: `"Started <name>. Its first task is <queued/delivered/failed/uncertain>."`, followed by the Hub room line in
  section 6.
- `refused`: `"That name is already used by an agent in this Fleet. Start a new handoff with another name."`,
  `"This connection is no longer allowed to start agents in this Fleet."`, or `"The Fleet couldn't start the agent:
  <reason>"` for any other create refusal. An unknown `backend` is refused by the argument check.
- `in_progress`: `"This handoff is still starting. Check again shortly."`
- A token at its cap: `"This token has reached its limit of 1,000 handoff requests. Create a new token in Settings ›
  Access & security › Personal assistant."`
- A call whose own authority has ended: `"This connection is no longer allowed. Create a new token in Settings › Access &
  security › Personal assistant."`

The agent's default description and the first task's header are in section 4. All of these are English, like every
door text. The leader passed them with the build (#5089).

## 9. Tests and acceptance

- **Unit tests (with mutants), on the operation record:**
  - A retry returns the record and creates nothing.
  - Different arguments under the same id are refused.
  - The id is reserved before the create.
  - `handleCreate` with the exact-id option refuses a taken name.
  - No `deliveries` row exists before the settle, and the settle's state change and admit commit together, or neither does.
  - A settle run twice admits once (unique `source_key`), and the task payload is cleared at either settle.
  - The reconcile handles the three `reserved` cases in 5.3.
  - Authority lost between the steps gives `started` with task `failed`.
  - The per-token lock answers `in_progress`, after the image comparison.
  - The per-token cap holds, counting refused requests, and existing rows still answer at the cap.
  - Only the exact create writes the marker. Settings, defaults and replace never write or carry it. A same-name
    replacement, however alike, gets no task, at the settle or at dispatch.
  - A revoke while the topic is being made creates nothing.
  - With `defaults.tool_set: full` (and `coordinator`), a door-started agent gets `worker`; with `standard`, it gets
    `standard`; with none, `worker`.
- **Crash tests:** kill the Fleet at each step boundary, using the test hooks the outbox tests already use, then call the
  tool again with the same `operation_id`. The result must always be exactly one agent and one outbox row.
  Repeat each with the authority gone before the restart: the session ended, the token revoked, the owner no longer an
  administrator. The reconcile must then refuse as in 5.3, and never create or queue.
- **Rule 3:** an isolated `--network none` container runs the real app. A real MCP client calls `start_agent` over
  `/mcp/fleet` with a door token. It must create one agent, and that agent's mock CLI must receive the first task with
  the header. Then repeat the call, restart the Fleet, and repeat it again: the agent list must still have one new agent
  and the mock must have received one task.

## 10. Decisions (leader, 2026-12-10)

1. **Store:** a table in `delivery-outbox.db`, so the reserve and the first task's enqueue commit in one transaction.
   Sections 5.1 to 5.3 use it.
2. **Authority:** the same as the door's existing write tool, `send_message`, with the per-call re-checks. There is no
   new token tier.
3. **The door's `operation_id` bug:** fixed first, in its own PR (M-4357). This build relies on it.
4. **`name`:** required.

Reviewers: Fable (an authority change: agents created from outside the dashboard) and Prism.

From Fable's review, answered by the leader (2026-12-10):

5. **`tool_set`:** no argument in the first slice (corrected at build time, section 3). The tool description says the
   new agent gets the Fleet's default tools, which the person can change in Settings.
6. **A daily cap:** none. The token is the owner's, and every new agent is visible in the Fleet: a cap would gate
   without a named threat.
