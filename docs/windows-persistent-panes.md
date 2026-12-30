# Persistent Windows agents (alpha)

This adapter is opt-in and still marked alpha. The existing per-turn **exec** adapter remains the default. The coordinator still runs in WSL/Linux; Codex or Claude Code runs in a long-lived native Windows ConPTY on the AgEnD computer or a paired Windows PC. Each agent owns its own pane and exact saved conversation. No tmux server runs on Windows.

## Choose an adapter

Enable the appropriate switch in **Settings → Runtime**: **Use the AgEnD computer's Windows CLIs** for that computer, or **Allow other Windows PCs to pair** for a paired runtime. Explicitly detect the CLIs on that machine. In **New agent → Native Windows**, choose **Persistent terminal (alpha)** for Codex or Claude Code. Review the workspace, file-access policy and destination shown in the administrator's confirmation. Creation reserves the profile, instance and topic together; an unconfirmed cleanup keeps them held together.

**CLI versions.** AgEnD keeps a list of the Codex and Claude Code releases it has audited; the [README](../README.md) names the newest. Other versions also run, the same way CLIs on Linux do. Settings → Runtime, the CLI diagnostics and the agent's chat header label them **Not yet verified**. A newer version gets no relaxed checks. The pane still waits for a screen AgEnD recognises before it types anything, and delivery still needs a readable input box. A screen AgEnD does not recognise stops the agent and waits for you in **Needs you**. On an unverified version, "this conversation was never saved" is not taken as proof on its own: an administrator decides whether to start a new conversation. A version known not to work in panes is refused with its reason, and so is a version line AgEnD cannot read. Immediately before starting a pane, its owned helper runs a bounded version-only check with self-update disabled. This is separate from administrator-triggered inventory detection: no sign-in check, model discovery or account synchronization runs at launch. Update the inventory after an intentional CLI update.

The config representation is:

```yaml
runtimes:
  windows_cli: true
  remote_runtime: false
  max_agents_per_machine: 4
instances:
  example:
    runtime: windows
    native_agent_id: "<existing native profile UUID>"
    native_adapter: pane
    native_sandbox: read-only
```

Create the profile through the approved New agent flow rather than inventing a profile UUID. Omitting `native_adapter`, or setting it to `exec`, selects the existing per-turn adapter. Imported/YAML profiles do not automatically create external topics. Persistent-pane creation binds the destination in its administrator approval; it never silently chooses another General connection after approval.

**Concurrent Windows agents per machine** is an integer from 1 to 16, default **4**. It applies separately to the AgEnD computer and each paired PC, including their active exec work and persistent panes. Lowering it blocks new starts until the count falls; it does not stop existing agents. Unknown process outcomes count against admission. Persistent agents do not share a fleet-wide single slot. The exec adapter retains its existing per-turn scheduling and five-minute limit.

## Messages and permissions

Persistent agents use the ordinary instance daemon, topic/chat, delivery outbox, reply guard, progress and Needs-you paths. Captures come from a headless terminal; tool/turn evidence comes from the exact owned native provider session. AgEnD does not choose the newest conversation in a folder. Resume retains the pinned session ID and never uses `--last` or silently starts fresh after a failure. If Windows Claude or Codex never saved the pinned session, the runner must positively prove its transcript is absent before one automatic fresh start, with a notice and the old ID kept in its receipt.

Normal permission dialogs retain the provider's policy and require the existing administrator/human-control authority. The audited Windows Claude captures can retain older command characters beside a menu label during repainting. Labels are shown as captured; when the card changes during navigation, the answer stops and needs a fresh choice instead of automatically continuing. A button is bound to the current instance, pane, launch and interaction; it cannot authorize a replacement pane. Codex uses its native sandbox and on-request approvals. Claude read-only exposes Read/Glob/Grep and scoped AgEnD query tools; **it is a tool policy, not an operating-system sandbox**. Claude workspace access uses `acceptEdits` and a launch-local `blockWritesOutsideWorkingDirectories` write check, without `--add-dir` or a permission bypass. Both adapters pass `--setting-sources ""`: user, project and local settings (including additional directories and allow rules) are excluded for these launches; their files are never rewritten. Managed organization policy still applies. Reads outside the working directory follow the provider's policy. Shell and MCP tools have separate policies; this is not an OS sandbox. A Windows Job Object and private filesystem ACL establish process ownership and private state; they are not a filesystem or network sandbox.

Each invocation receives its own role instructions and scoped AgEnD MCP connection. It does not rewrite shared project instructions, copy Windows credentials into WSL, change the user's account configuration, or use the coordinator's signed-in provider account. Codex runs with `--no-daemon`. Only its exact configured AgEnD helper is preapproved; other tool approvals keep the provider policy.

Alpha limitations: native attachment/file-transfer tools and reasoning-effort controls are unavailable and explicitly refused. Provider usage reporting is not supplied by this adapter. Agent-initiated creation from chat is a separate integration from the approved New agent flow. A delivery Enter is withheld for the backend's own recognised runtime dialogs, following the ordinary-pane policy. An unfamiliar layout is not a composer-based veto. Native delivery, composer-only operations and explicit human card answers have separate internal proofs; all remain bound to the current capture and received-output sequence. A repaint can positively refuse the command without sending input. Automatic Claude trust steps also require the displayed path to match the configured cwd exactly.

## Disconnect, stop and recovery

- A coordinator restart, WebSocket reconnect, or foreground runtime-client exit detaches the connection and preserves resident panes. Reattachment requires the same authenticated host/pane/launch/profile identities. Pending MCP authority is invalidated while disconnected. Reconnect does not repeat Enter, paste or an uncertain tool mutation.
- **Stop** closes the exact owned job and waits for its positive exit receipt. Crash recovery reconciles the previous delivery before releasing authority and resuming the same session with a bounded crash budget. Repeated crashes hold the agent; manual restart does not erase its conversation.
- Host death or an unconfirmed exit retains a durable reservation. A disconnected relay is discarded before the next independent request; uncertain input is never replayed. A positive exact exit, or a changed Windows OS boot identity recorded before launch, releases only that launch and resumes its pinned conversation. A missing PID/connection alone never proves exit. Older panes without an OS boot proof remain held.
- A missing or unreadable Claude or Codex session never causes a resume loop. A positively absent transcript permits one automatic fresh session; an unwritten replacement cannot start another automatic chain. Unknown evidence appears in **Needs you** and offers administrators **Start a new conversation** in Chat/Details. The confirmation is bound to the held launch and session; existing transcripts are not deleted and old input is never replayed. An older tab's recovery action refuses with refresh guidance. Temporary transport/host failures keep normal startup retries; they do not claim a missing conversation. Before an administrator's fresh decision is committed, the runner checks again: a saved conversation keeps its pin and offers Start instead. Unlaunched fresh intents use the current model, sandbox, role and tool menu while preserving their selected identity.
- For an uncertain old-host launch, administrators see **Recover stopped pane** in Chat and Details. First confirm that all Windows processes belonging to that agent have stopped, then confirm the named launch. Recovery records a positive administrator attestation without signalling processes, replaying tools/input or deleting its ledger. Press **Start** separately to resume the retained session. A missing session pin, a live/current-host pane or a changed launch refuses recovery; it never starts fresh. Other agents on the machine can still start within the machine limit.
- An older alpha host without open-disposition or the needed provider session-proof support is held once, before opening another pane. Stop its Windows agents and restart that Windows PC, then press **Start**. Existing panes remain preserved while the runtime switch is on; a coordinator/relay restart is not a host shutdown.
- Turning a runtime switch off fences new input/MCP immediately and drains its exact owned panes. An offline or unconfirmed pane remains held. Turning the switch back on cannot bypass an unfinished drain.
- Once every pane has a positive exit or no-launch receipt, explicit switch-off shuts down the empty pane host. Switch-on starts a new host when needed. Relay/coordinator restarts while enabled only detach; they do not shut the host down. A retained CLI exit is reconciled before releasing its slot, and a refused open stays refused even if capacity becomes available later. The host identifies reattachments, including a lost open ACK; an unpinned reattachment receives no startup keys.
- **Revoke machine** retires that enrollment's exact owned pane jobs and invalidates its credential. Ordinary disconnect and connection replacement only detach. If the runner is offline or cannot prove retirement, central reservations remain held; revocation is not a false stopped receipt.

Pane commands use a closed operation set, identity checks and durable operation/sequence records. The runtime channel has no arbitrary executable, argv, environment or shell-command RPC. Bounded transport/output queues apply backpressure; raw diagnostics rotate and transcript gaps are explicit rather than presented as complete history.

## Roll back to exec

1. Stop the persistent agent and wait for confirmed owned exit. If its outcome is unknown, inspect and resolve the held launch first; do not create another adapter for it.
2. Keep the native profile, exact conversation ID, journals and instance/topic. Change only that instance's `native_adapter` from `pane` to `exec` in `fleet.yaml`, then reload the config.
3. Send a small continuation through the existing exec path, which uses the same profile's saved conversation ID. The provider still has to support that conversation and its normal exec command. Reverting to pane follows the same stop-first rule.

There is no simultaneous-adapter takeover, automatic fresh conversation, profile deletion or account-store rewrite in this rollback.

## Packaging and acceptance limits

The runtime ships pinned node-pty ConPTY prebuilds for Windows x64 and ARM64 with a headless terminal. Release assembly checks hashes, native PE architecture and the module closure. Native Windows x64 is exercised; ARM64 packaging checks do not substitute for a real ARM64 run. Installation never builds a native module on the person's PC.

Private staging verifies an immutable bundle before launch and uses bounded retries for antivirus/file-lock interference. Slow startup has a deadline and a retained outcome, not a second untracked CLI. Measured scratch launches include normal antivirus behavior without changing Defender or flushing caches; they are not a guarantee for another machine.

See [local Windows setup](windows-cli-preview.md) and [paired runtimes](remote-runtime.md). Manual acceptance harnesses and their privacy constraints are documented in `scripts/manual/windows-pane-adapter/README.md`.

A busy repaint can positively refuse an Enter before any input was sent. Only that exact zero-input acknowledgement permits a fresh observation and another Enter: at most five attempts within two seconds after the first refusal, preserving the same owned launch. Each attempt checks recognised runtime dialogs and carries a fresh output-sequence proof. Composer-only callers and stepwise identity-bound human answers keep their separate checks. Enter retries do not paste text again; an unknown/lost acknowledgement is never retried. Exhaustion leaves the delivery uncertain in Needs-you.

Before constructing any unproved input mutation, a refused capture may be read again up to five times within two seconds. This repeats observations only: a lost or uncertain paste acknowledgement keeps its pending receipt without replay.

An initial Codex pane can report a session UUID before its first rollout is persisted. After a positive owned exit, the runner checks that exact ID in active and archived rollouts and its local index. Only a completed, stable absence proof permits one fresh launch. Pending scans, archived matches, stale metadata, uncheckpointed database WAL, unreadable or ambiguous data and timeouts hold in Needs-you. The database check uses a bounded immutable read-only worker; it creates no provider sidecars and changes no provider data. An admin decision re-proves before replacing a pin. The durable intent keeps the old session and chosen fresh launch; only that launch's observed `/status` UUID can replace the pin. A failed or interrupted fresh attempt cannot create an automatic chain. Existing live panes reattach without startup input.

A positive owned process exit frees its machine slot even if it never reported a session UUID. The old receipt remains; Needs-you keeps the conversation decision. With no UUID, the administrator action explicitly names that exited launch and a null session identity, and starts one fresh conversation. Unknown or missing exit evidence still occupies its slot.

A busy native renderer can also refuse the paste itself before sending any bytes. Only the exact zero-input acknowledgement, with no pending operation and the same owner/launch, permits a new paste attempt with a fresh capture. At most five attempts run within two seconds, preserving the dialog and output-sequence checks. The first successful paste ends the retry loop. Unknown/lost acknowledgements or partial writes are never retried; a refusal that exhausts the bound stays uncertain in Needs-you.
