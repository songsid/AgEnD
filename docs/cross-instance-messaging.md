# Cross-Instance Messaging & Peer-to-Peer Collaboration

How instances talk to each other, and how an outside CLI session talks to the fleet's instances. Every instance is a peer: it can send messages to the others by name. What else it can do depends on its tool profile: the `minimal` profile can't list the others with `list_instances`, and only the larger profiles can wake, create or start an instance; see below. ([中文版](cross-instance-messaging.zh-TW.md))

## MCP tools

### `list_instances`

Lists the fleet's instances (with status and working directory) and the outside sessions connected to it (`external_sessions`). The output has three tiers and drops to the next when it is over budget: full → compact (no descriptions, working directories or topic IDs; use `describe_instance` for details) → counts only. Filter with `{tags, backend, status, name, credential_profile}`.

```
→ list_instances()
← { instances: [
    { name: "blog", status: "running", working_directory: "~/Documents/Hack/blog", backend: "claude-code", ... }
  ],
  external_sessions: [ { name: "external-myproject-1234", type: "session", host: "blog" } ] }
```

### `send_to_instance` — fire-and-queue

It returns as soon as the fleet has the message, without waiting for delivery. The answer is a **receipt of acceptance**, not proof of delivery:

```
→ send_to_instance({ instance_name: "blog", message: "please review this diff" })
← { sent: true, queued: true, delivery_id: "…", operation_id: "…" }
```

- `operation_id` is created by the MCP server for each call; you can't pass your own. `correlation_id` comes back only when you gave one. A `warning` is added when there is something to know.
- With `detail: true` the receipt also carries `target`, `target_state`, `delivery_state`, `durable` and `duplicate`, the correlation ID (the one generated for you when you gave none), and, when they apply, `waking`, `forwards` and `delivery_mode`.
- `sent: true, queued: true` only means the fleet has the message. Check delivery with `delivery_status` (by `delivery_id` or `operation_id`).
- `queued ≠ delivered`: delivery happens in the background (see the durable outbox below). `uncertain` means the fleet can't confirm whether it arrived. **Don't resend blindly**: check `delivery_status` first.
- A stopped target returns an error that suggests `start_instance()` (if you have that tool; the worker profile doesn't). A crashed target's error says to restart it first.

### `delivery_status`

The delivery state of a cross-instance message: `queued`, `delivering`, `submission_started`, `reconciliation_pending`, `retry_wait`, `delivered`, `failed`, `uncertain` or `cancelled`. When a delivery is `uncertain`, this answer is the one to go by: don't resend.

- While a message is waiting (`queued` or `retry_wait`), `waiting_reason` says why the target hasn't taken it (for example "The CLI looks stuck.", #1641). When it is absent, the message is only behind others.
- With `detail: true` you also get `delivery_mode` (`steer` / `idle_queue`), `submission_mode`, and `consumed_at` / `consumed_via`: when and how the CLI's transcript shows it really took the message (`turn` / `mid_turn`, #1201). Taken into the input box is not the same as read.

A Grok idle delivery (`idle_submit`) is also checked in the background against the session started for it. Only structured user input in that exact session, after a checkpoint taken before delivery and starting with the message's leading marker, upgrades `uncertain` to `delivered`. A model reply, an unsent draft, another session or a plain paste isn't evidence. The check lasts at most 30 minutes and ends when the instance stops, pauses or respawns. It never resends: without evidence the delivery stays `uncertain`.

### `start_instance` / `create_instance` / `restart_instance` / `wake_instance`

Wake, create and restart instances. Only the larger tool profiles have these:

- `worker` has none of them (only `reply`, `send_to_instance`, `report_result` and the other collaboration tools).
- `general`, `coordinator` and `full` have all of them, along with the other orchestration tools.

A profile without the tool gets a refusal that says the tool belongs to a coordinator. So "every peer can wake or create the others" is wrong: check your own profile first.

## Message flow (fire-and-queue)

```
Sender CLI                        Fleet                        Receiver CLI
     │                              │                                │
     │  send_to_instance            │                                │
     │  (MCP tool call)             │                                │
     │ ───────────────────────────►│  accept → write durable outbox │
     │                              │                                │
     │  { sent: true, queued: true, │  deliver per target lane        │
     │    delivery_id, … }          │  (FIFO; reconciled on restart)  │
     │◄───────────────────────────│                                │
     │                              │  inject into the daemon pane    │
     │                              │ ──────────────────────────────►│
```

**Replies owed.** A message with `requires_reply` and a `correlation_id` opens a reply obligation for its receiver, whatever its `request_kind`. Any message the receiver sends back on the same `correlation_id` closes it, usually a `report_result`. A message without that `correlation_id` may be progress or other work, so it doesn't close the old request. The receiver gets one reminder per open request, once it is idle, after a 60-second grace. An obligation expires 24 hours after the last ask. Expiry doesn't cancel the work or resend the message: it is only logged. For a longer window, set `defaults.reply_obligation_ttl_hours` (see [Configuration](configuration.md)).

Messages with the same sender, receiver and `correlation_id` are one thread (for example one PR or one task). Every message in a thread is delivered, in the order sent: a newer message waits behind an older one that hasn't gone out yet, and never replaces it. If a new message should replace an old one, say so in its text. Keep the same `correlation_id` for updates on one thread. The only exception is a schedule's silent reminder: a newer run of the same schedule replaces an older run that hasn't started.

## Original messages and authorization

Use `forwards` to grant the next receiver read access to an original delivered message (up to 16 IDs). Every hop must grant it again. For a person's authorization, the header carries `[hid:hmsg-…]`: pass that unchanged `hmsg-…` value as `message_id` to `delivery_status` (`verification_id` is the older name for the same value). Keep the platform `message_id` for replies and reactions. See [Delivery verification](delivery-verification.md).

Full verification evidence must be fetched with `delivery_status {message_id: ID, detail: true}` (CLI: `agend-agent delivery-status --detail --message-id ID`). Compact excerpts and `content_includes` matches don't establish the complete original intent and can't replace full merge-gate evidence. The existing ACL, proof, actor and current-authority checks remain mandatory. Never log secret-bearing originals.

## Durable outbox

Cross-instance messages are written to a local outbox before delivery, so a daemon restart doesn't lose an accepted message:

- Each target gets messages in order (FIFO). After a restart, rows that were `delivering` or in `retry_wait` go back to `queued`. Rows whose submission had started become `reconciliation_pending` and are checked, **never blindly replayed**.
- Each message has an `operation_id`, created by the MCP server for that call, and a `delivery_id`, assigned by the fleet. If the same call reaches the fleet twice inside AgEnD (for example a retry after a reconnect), the fleet recognizes it by its `operation_id` (`duplicate: true` with `detail: true`) and doesn't deliver it twice. A new `send_to_instance` call is a new message, so calling again sends again. When you aren't sure a message went out, check `delivery_status` instead.
- `delivery_status` is the only authority on state. `uncertain` is an honest "don't know", not a failure.

## Topic notices

Each instance's `cross_instance_visibility` (`full`, `summary` or `hidden`; default `full`) decides what its topic shows about cross-instance messages. With `full` (built in `src/cross-instance-notice.ts`):

- **Target topic:** `task` and `query` messages are posted in full; `report` and `update` are **silent**; anything else gets a 100-character preview (or the `task_summary`). The General instance's topic is always skipped, to keep General clean, and so is an outside-session target.
- **Sender topic:** the full sent message is posted, so the person sees what the agent sent. It is skipped when the sender's visibility is `hidden` or the sender is General.
- Notices are labelled `sender → target`. The message itself is still delivered through the daemon pane: the notice is only for visibility.

The envelope the receiving agent sees in its pane: `chat_id` is an empty string, `message_id` looks like `xmsg-…`, `user`/`user_id` is `instance:<sender>`, and `from_instance` is the sender's name (reply to that). `from_display` is added when the sender has a display name.

## Session identity (env var layering)

The MCP server reports its session name when it connects, and the daemon routes by it. `AGEND_SOCKET_PATH` is required: without it the MCP server exits.

Identity, in order of priority:

```
AGEND_INSTANCE_NAME → AGEND_SESSION_NAME → external-<basename(cwd)>-<pid>
```

| Priority | Env var | Set by |
|---|---|---|
| 1 | `AGEND_INSTANCE_NAME` | The daemon, through the tmux environment (internal sessions) |
| 2 | `AGEND_SESSION_NAME` | The `env` in `.mcp.json` (optional, for an outside session) |
| 3 | (fallback) | Generated from the working directory + PID (several sessions in one folder don't collide) |

The fleet manager keeps a `sessionRegistry: Map<sessionName, instanceName>`. When the session name in `mcp_ready` isn't an instance name, it is recorded as an outside session and shows up in `list_instances` under `external_sessions`. The MCP server only provides tools: inbound delivery goes through the daemon pane, not MCP notifications.

## Wake coordinator and delivery workers

A message to a paused instance doesn't wake it directly. With `delivery_worker: wake_only`, the default, the message waits in the queue, the wake coordinator wakes the target when there is room, and the shared delivery pump delivers once it is awake. With `delivery_worker: on`, a per-target worker makes sure only one deliverer works on a target at a time. `delivery_worker` (`off`, `wake_only` or `on`) is set for the fleet in `defaults` or per instance; a single message can't choose it.

## Restarting

The binary is `agend` (not `ccd`). After changing daemon code: `npm run build`, then `agend restart` to load it. That restarts the service through systemd or launchd. `agend fleet restart --reload` is deprecated and runs `agend restart` instead (#2356).

In chat, `/restart` (whole fleet, without `full`) restarts the instances inside the running fleet process. It waits until each instance has been quiet for 10 seconds, at most **5 minutes** overall, then restarts anyway instead of waiting forever. The start and done notices go to the General topic.
