# Start a new agent from an AI App over the Fleet door (#5072, M-4349)

Status: first draft, 2026-12-10. Nothing is built.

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
- **A bug in today's door** (found while writing this note). The Fleet builds a new owner-app service for each door
  request (`FleetManager.museDoorService`). `send_message` refuses any `operation_id` its own in-memory map does not
  hold. So over the door, every `send_message` with an `operation_id` is refused, including the first try. Without
  one, a retry sends twice. This is reported separately. The new tool must not reuse that in-memory pattern.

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

- **Who may call it:** a token whose binding passes the door's call-time gate. That is an administrator account, or the
  live web session that created the token. Both may create agents in Settings today, so the tool adds no new right.
- **When authority is checked:** the binding and `authorityCurrent()` are checked before each step that changes
  something. That is before the create, and again before the first task is admitted. If authority has ended between
  the two, the agent stays (it was made with authority) and the task is not sent: state `started`, task `failed`,
  message `"The agent was started, but its first task wasn't sent because this connection is no longer allowed."`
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

A new file, `~/.agend/fleet-door-operations.json` (mode 0600, atomic write, the pattern of `settings-apply-jobs.json`).
It holds one record per (token id, operation_id):

```
{ token_id, operation_id, image,        // sha256 of the canonical arguments
  state: "reserved" | "created" | "task_admitted" | "refused",
  agent, workspace,                     // fixed at "reserved", before anything is created
  delivery_id?, reason?, person, created_at, updated_at }
```

- **Kept:** non-final records are never removed. Final ones (`task_admitted`, `refused`) are kept for 30 days, up to 1,000
  records, oldest first.
- **Read:** a retry, and the reconcile after a restart, read the record. They never recompute it.

### 5.2 The steps

1. **Check and reserve.** Take the per-token lock. If a record exists, compare the image: if it differs, refuse; if it
   matches, return the record's state (section 5.3). Otherwise choose the id now: the slug of `name`, with a suffix if
   it is taken or reserved by another record. Write the record as `reserved` with that id and its workspace path,
   before anything else happens.
2. **Create.** Call `handleCreate` with the exact id. A new option makes it **refuse** rather than rename when the id is
   taken. On success, write `created`. On a refusal (a bad backend, a grant, a second General), write `refused` with the
   reason. That is final: the App starts a new operation.
3. **Admit the first task.** Admit it to the delivery outbox with `source_key = fleet-door:<token id>:<operation_id>`,
   `sourceInstance: "agend-system"` and the door's attribution. Write `task_admitted` with the `delivery_id`. The
   outbox's pump delivers it once the agent is up, as it does for any queued message.

### 5.3 Retries and crashes

- **`reserved`, found by a retry or at startup:** look at fleet.yaml.
  - If the reserved id exists **and** its working folder is the recorded workspace, the create finished: move to
    `created` and go on to step 3.
  - If the id doesn't exist, nothing was persisted: run step 2 again. It is safe, because the id is still reserved.
  - If the id exists with a different working folder, someone else took it: write `refused` with `"name_taken"`.
- **`created`:** run step 3. The outbox's unique `source_key` makes a second admit a no-op that returns the same row, so
  a crash between the admit and the record write never sends twice.
- **`task_admitted`:** report the outbox row's state as `task`.
- **A create that may still be running** (a retry arrives while step 2 is in progress in this process): answer
  `in_progress`. The per-token lock is in memory, and a restart ends it, which is why the record, not the lock, is the
  truth.
- **Not knowable:** a crash after the topic was created but before fleet.yaml was written leaves an empty topic, as any
  `handleCreate` crash does today. The rerun of step 2 makes its own topic. That is a stray topic, never a second
  agent. Answer `uncertain` only if the record can't be read or written: `"The Fleet couldn't confirm this handoff.
  Check the Fleet's agent list before trying again with a new operation."`

## 6. Hub room

The first slice doesn't join rooms. When the person asked for a room, the App says what comes next, and the tool's
`message` on `started` includes it: `"To add it to a Hub room, share the agent from Settings › Hub, then ask the
room's manager to request it. You'll be asked to accept."` That is the existing path: the owner shares
(`HubSharingService`), the room manager requests (`room-agent-requests.ts`), the owner accepts. A later slice may file
the owner's share as part of `start_agent` (an optional `hub_share`). It would still leave the request and the accept
to the room manager and the owner.

## 7. Audit

- **Event log:** each operation writes one entry when it reaches `created`, `refused` or `task_admitted`:
  `logActivity("fleet_door_start_agent", "<person> (via Muse)", "<operation_id> <state> <agent>", <agent>)`.
- **On the agent:** the description says where it came from.
- **On the first task:** it carries the door's attribution, like any door message.

The record file itself holds no context, only the image hash.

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
  - The reconcile handles each of `reserved`, `created` and `task_admitted`, including the three `reserved` cases in 5.3.
  - A second admit returns the same outbox row.
  - Authority lost between the steps gives `started` with task `failed`.
  - The per-token lock answers `in_progress`.
  - The caps hold.
- **Crash tests:** kill the Fleet at each step boundary, using the test hooks the outbox tests already use, then call the
  tool again with the same `operation_id`. The result must always be exactly one agent and one outbox row.
- **Rule 3:** an isolated `--network none` container runs the real app. A real MCP client calls `start_agent` over
  `/mcp/fleet` with a door token. It must create one agent, and that agent's mock CLI must receive the first task with
  the header. Then repeat the call, restart the Fleet, and repeat it again: the agent list must still have one new agent
  and the mock must have received one task.

## 10. Questions for the leader

1. **Store:** a JSON file (as above), or a table in `delivery-outbox.db` next to the first task's row? JSON keeps the
   outbox schema unchanged. The table would let one SQLite transaction cover step 3 and its record write.
2. **Session-bound tokens:** should a session-bound token be able to start agents, or only an owner-account token? A
   session can create agents in Settings today, which is why the draft allows it.
3. **The door bug** (section 1): is the per-token service fix its own small PR before this, or part of this build?
4. **`name`:** required (as drafted), or optional with a default from the first line of `context`?
