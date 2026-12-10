# Start a new agent from an AI App over the Fleet door (#5072, M-4349)

Status: second draft, 2026-12-10. The direction is approved, with the leader's answers in section 10. Nothing is built.

Decision (maintainer, 2026-12-10, on #5072): the handoff is one new tool on the Fleet MCP door from #5056. There is no separate
App integration. Selection, preview and confirmation happen in the App's own chat, and nothing reaches the Fleet before the
person confirms. The tool creates a **new** agent and delivers the confirmed content as its first task. It makes no
same-session claim. One operation creates at most one agent and delivers at most one first task, across retries and
crashes. An optional Hub room uses the existing share, request and accept steps. The first slice requires an installed and
connected Fleet. The new agent is top-level with no team unless asked, and its tool_set follows create_instance's rules.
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
  context: string               // required, 1–65,536 bytes of UTF-8: the confirmed content, as the person previewed it.
  description?: string          // ≤ 200 characters. Default: "Started from an AI App by <person>."
  backend?: string              // a backend this Fleet can run. Default: the Fleet default.
  tool_set?: string             // a profile a person may choose in Settings (never `general`). Default: as Settings' New agent.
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
  something: before the reserve, before the create, and before the held first task is released. If authority has
  ended before the create, the operation is refused and its held task is cancelled. If it has ended after the create
  but before the release, the agent stays (it was made with authority) and the task is cancelled: state `started`, task
  `failed`, message `"The agent was started, but its first task wasn't sent because this connection is no longer allowed."`
- **No new capability:** `tool_set` goes through the same grant check as Settings' New agent. `general` is never accepted,
  and neither is a second General. `backend` must be one this Fleet can run.
- **Limits:** one handoff runs at a time per token. A second, different operation while one is `in_progress` is refused
  with `"Another handoff is still starting. Try again when it finishes."` There is no new Fleet-wide agent cap.

## 4. Defaults for the new agent

These are the same as Settings' New agent, except where noted:

- **Placement:** top-level (`reports_to` unset) and no team. The tool takes no team or parent argument.
- **Working folder:** `~/.agend/workspaces/<id>`, created as for any new agent.
- **Channel:** a topic named after `name` on the Fleet's chat connection. A web-only Fleet gets none.
- **`only_agend_connectors`:** the new-agent default.
- **Description:** `description`, else `"Started from an AI App by <person>."`.
- **The first task's text:** what the agent receives, attributed `<person>@muse-door` like a door message:

  ```
  [Handed over from an AI App by <person>. You are a new agent: this is not a continuation of that App's session.]

  <context>
  ```

## 5. One operation, at most one agent and one task

### 5.1 The operation record

A new table in `delivery-outbox.db` (leader, 2026-12-10), so that the operation and its first task are written in the
same SQLite transaction:

```
fleet_door_operations(
  token_id, operation_id,            -- primary key
  image,                             -- sha256 of the canonical arguments
  state,                             -- reserved | created | refused
  agent, workspace,                  -- fixed at "reserved", before anything is created
  delivery_id,                       -- the first task's row in `deliveries`, written in the same transaction
  reason, person, created_at, updated_at)
```

The first task's `deliveries` row gets a new column, `held_by_operation`. The pump skips a row while it is set. It is
cleared in the transaction that moves the operation to `created`. A refused operation cancels its row in the same
transaction.

- **Kept:** `reserved` rows are never removed. Final ones (`created` with a final delivery, `refused`) are kept for 30 days,
  up to 1,000 rows, oldest first.
- **Read:** a retry, and the reconcile after a restart, read the row. They never recompute it.
- **Context:** the first task's text lives only in its `deliveries` row, as any queued message's does. The operation
  row holds the image hash, not the content.

### 5.2 The steps

1. **Check, reserve and enqueue, in one transaction.** Take the per-token lock. If a row exists, compare the image: if
   it differs, refuse; if it matches, return the row's state (section 5.3). Otherwise choose the id: the slug of
   `name`, with a suffix if it is taken or reserved by another row. Then write the operation as `reserved`, with that id
   and its workspace path, and admit the first task to `deliveries` with `source_key = fleet-door:<token id>:<operation_id>`,
   `sourceInstance: "agend-system"`, the door's attribution, target = the reserved id, and `held_by_operation` set.
   Both rows commit together, or neither does.
2. **Create.** Call `handleCreate` with the exact id. A new option makes it **refuse** rather than rename when the id is
   taken.
3. **Settle, in one transaction.** On success: the operation becomes `created`, and its task's hold is cleared. The
   outbox's pump then delivers the task once the agent is up, as it does for any queued message. On a refusal (a bad
   backend, a grant, a second General): the operation becomes `refused` with the reason, and its task is cancelled.
   A refusal is final: the App starts a new operation.

### 5.3 Retries and crashes

With the task enqueued at the reserve, there are only two states to recover:

- **`reserved`, found by a retry or at startup:** look at fleet.yaml.
  - If the reserved id exists **and** its working folder is the recorded workspace, the create finished: run step 3 as
    a success.
  - If the id doesn't exist, nothing was persisted: run step 2 again. It is safe, because the id is still reserved and
    the task is still held.
  - If the id exists with a different working folder, someone else took it: run step 3 as a refusal, `"name_taken"`.
- **`created` or `refused`:** final. Report the state, and the task's outbox state as `task`.
- **A crash inside a transaction:** SQLite rolls it back. Before step 1 commits, the operation doesn't exist and a
  retry starts it afresh. A crash in step 3 leaves `reserved`, which the first case above handles.
- **A create that may still be running** (a retry arrives while step 2 is in progress in this process): answer
  `in_progress`. The per-token lock is in memory, and a restart ends it, which is why the row, not the lock, is the
  truth.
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

- **Event log:** each operation writes one entry when it reaches `created` or `refused`:
  `logActivity("fleet_door_start_agent", "<person> (via Muse)", "<operation_id> <state> <agent>", <agent>)`.
- **On the agent:** the description says where it came from.
- **On the first task:** it carries the door's attribution, like any door message.

The operation row holds no context, only the image hash.

## 8. Copy (user-visible)

The tool's description, which the App's model reads, in English:

> Start a new agent in this Fleet and give it the content the person confirmed as its first task. Use it only after the
> person has seen exactly what will be sent and agreed. It starts a new agent; it does not continue this chat's session.
> Reuse the same operation_id when you retry.

The result messages are the ones quoted above, plus:

- `started`: `"Started <name>. Its first task is <queued/delivered>."`
- `refused`: the reason in plain words, for example `"This Fleet can't run the backend you chose."`

The agent's default description and the first task's header are in section 4. All of these are English, like every
door text. They go to the leader for a copy PASS with the build.

## 9. Tests and acceptance

- **Unit tests (with mutants), on the operation record:**
  - A retry returns the record and creates nothing.
  - Different arguments under the same id are refused.
  - The id is reserved before the create.
  - `handleCreate` with the exact-id option refuses a taken name.
  - The reserve and the held enqueue commit together, or neither does.
  - The pump skips a held row, and the settle clears the hold or cancels the row in the same transaction.
  - The reconcile handles the three `reserved` cases in 5.3.
  - Authority lost between the steps gives `started` with task `failed`.
  - The per-token lock answers `in_progress`.
  - The caps hold.
- **Crash tests:** kill the Fleet at each step boundary, using the test hooks the outbox tests already use, then call the
  tool again with the same `operation_id`. The result must always be exactly one agent and one outbox row.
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
