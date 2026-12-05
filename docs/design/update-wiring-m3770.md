# Wiring the update transaction into `agend update` and the fleet (M-3770 slice 2.5, S-252)

Design note, for review before any code. The transaction's library is merged and Fable-reviewed:
- the journal, locks and kit;
- snapshot and restore;
- the forward driver (`runUpdate`), abandon, rollback and the recovery runner;
- the fleet's hand-back;
- Go back.

This note covers how the live `agend update` and the fleet use it. Design: `docs/design/update-transaction-m3770.md`. Product design: `docs/design/update-adoption-m3762.md` (#4480, approved).

**Freeze (leader 11-27):** nothing that changes live `agend update` behaviour merges until 2.4.0 is published. The parts below are written so that each lands with the transaction **off** (a selection that always answers Phase 1), and the switch to Phase 2 is its own, last change.

---

## 0. Where we start (today's code, verified)
- **`agend update`'s default path hands the whole job to the target release's own installer** (`launcher/agend-install.cjs`: admit → preimage → `npm install -g` → `agend install --no-activate` → `agend restart`, with its own rollback). A compatibility path (sudo, nvm, or a target without an installer) runs `runUpdateInstall` → `activateVerified` → `agend restart` in the CLI.
- **The fleet is stopped and started only through `agend restart`:** `systemctl restart` waiting for READY; `launchctl kickstart -k`; or, detached, kill `fleet.pid` and spawn `agend fleet start`.
- **Locks:**
  - the home lock is taken only on the compatibility path;
  - the service lock is only checked (`admitServiceCommand`), never held;
  - the EXCLUSIVE state lease has no caller;
  - nothing passes `AGEND_SERVICE_LOCK_TOKEN`.
- **Nothing selects Phase 2:** there is no V_tx for the running or target version, and no caller of `usesQuiescenceBarrier`.
- **The fleet:**
  - it has no trial mode (agents, adapters and the scheduler always start; `tmuxHold` is the only "no agents" switch);
  - nothing calls `attachQuiescence`;
  - there is no commit-hands implementation;
  - `cli.ts` refuses a `resumeCommitting` start.
- **Health:** `GET /health` (status, instances, adapters, `startupComplete`), `READY=1` after `finishStartup`, and `FleetStartup.snapshot()`. Nothing is tied to a generation or nonce.
- **No `agend update --resolve`,** though refusals already point at it.

## 1. Selection: Phase 2 only where both versions speak it
- **V_tx is declared, not inferred.** `package.json` gains `"agend": { "updateTx": 1 }`.
  - The running version reads its own.
  - The target's is read with the same `npm view` the CLI already runs for the target version.
  - An absent field is 0.
- **Phase 2 iff** all of these hold (otherwise **Phase 1 runs unchanged**):
  1. the readiness class is `self` (`preflightClass`, P1–P10);
  2. running ≥ 1 and target ≥ 1;
  3. the install is systemd or detached. launchd forward updates work in the transaction (the route supports it), but launchd waits for S-260's Go back plumbing so the two land together;
  4. **request-context is not On** (gate (b), §7);
  5. no attempt is open (`readCurrent` is `none`).
- `usesQuiescenceBarrier` is replaced by this one predicate, `selectUpdatePhase(…) → { phase: 1 | 2, why }`. The `why` is logged and shown in `agend update --dry-run`.

## 2. The driver: the OLD install's `agend update`, outside the fleet
- **The updater is the running (old) version's CLI**, launched as today: detached, and on systemd inside its own `systemd-run --scope`, so it survives the fleet's stop. It stamps `txProtocol`, takes the locks and drives `runUpdate`.
- **Locks, in the design's order:**
  1. home (`acquireHomeUpdateLock`);
  2. prefix (`acquireInstallLock`);
  3. service (`acquireServiceLock`, held now, its token in the lock record only).

  All three are held to the terminal write, then the EXCLUSIVE state lease is taken in `stopping`, as `runUpdate`'s `drain`.
- **Children** that act on the service (`agend install --no-activate` inside the install hand) get `AGEND_SERVICE_LOCK_TOKEN`, so the service commands admit them.

## 3. The install hand: the target's installer, in an install-only mode
- **Decision for review (D1).** Phase 2 still lets the target install itself (it knows its own runtime and bundled pieces) but forbids it from activating, restarting or rolling back: the transaction owns those. A target with `updateTx ≥ 1` must support `agend-install --upgrade --target v --install-only`, which runs admit, npm install, the version check and `agend install --no-activate`, then exits with its status. In this mode it takes no preimage, does no restart and has no rollback.
- **Alternative (D1b):** run npm in the updater (`runUpdateInstall` without `activateVerified`/restart). It's simpler, but it loses the target's own install knowledge.
- **I propose D1.** In both cases the transaction's own `takeAttemptPreimage` + intent precede it, and its result is verified by `readArtifactTuple` + the target version (already in `runUpdate`).

## 4. The old fleet: arming the barrier (2.2)
- **A local control endpoint** on the fleet's health server: `POST /api/update/barrier { attemptId }`. It is loopback only, and authenticated by a per-attempt token the updater writes, mode 0600, into the attempt's directory and the fleet reads from there; no token appears in a URL or a log.
- The fleet attaches a `QuiescenceBarrier`, `bind`s the attempt, runs `secondCheck(idle snapshot)` and answers `held` or `busy`/refused.
- `runUpdate`'s `barrier` hand calls it. `busy` → abandon (the fleet clears its flag, as §2.3 says).
- **Cancel** (the card's) and the old fleet's stop are unchanged. The stop is `ensureFence`'s `manager.stop()` on the recorded `old` generation.

## 5. The new fleet: trial mode, the proof, the commit hands
- **Trial mode is chosen by the journal, not a flag.**
  - A fleet start that took `fleet.lock` over with a handoff nonce that is the open attempt's **`trial`** generation starts in trial.
  - It opens the outbox, the scheduler (paused: occurrences are held as deferred), the health server and the web chat.
  - It starts **no agents** (the `tmuxHold` path, generalised to a `startHold` reason) and **no adapters' inbound delivery**: inbound is journaled (2.4: the trial fleet writes its inbound into the journal), the same `commitTurn` copies the barrier makes.
  - A `startHold` banner says "Updating: checking the new version".
- **The proof** (`runUpdate`'s `prove(trialPid)`): `GET /api/update/trial` (same loopback + token) answers `{ nonce, pid, healthy, problems }` from `getFleetHealth()`, with `startupComplete` meaning "trial startup complete" (outbox, scheduler, web, adapters connected). It never involves agents. The updater polls it up to a bound (90 s), and a mismatched nonce or pid is a failure.
- **The commit hands,** in the new fleet, driven by the updater over the same endpoint (`POST /api/update/commit/{step}`), each idempotent and journaled by `commitAttempt` after it returns:
  - `leaveTrial`: clear `startHold`, resume the scheduler;
  - `startAgents`: Phase 1/2 instance start as a normal boot does;
  - `deliverInbox`: the trial's journaled inbound and the old fleet's held items, admitted in order, as hand-back copies and references;
  - `runDeferred`: the held occurrences.
- **After a crash in committing,** `resumeCommitting` runs these same hands from the fleet start. That replaces `cli.ts`'s current refusal, which then goes, together with its source pin.
- **The update progress marker** gains `trial`, `proving` and `committing` stages, and `finishStartup` doesn't clear it in trial.

## 6. `agend update --resolve` and the recovery entry
- `agend update --resolve` shows the open, unknown or manual attempt and the person's choices: run the recovery (`recover.cjs --run`), or mark it resolved, recorded in `history`. It is the only thing that clears a `manual-recovery` `current`.
- `agend update --recover` runs the kit's runner for the open attempt (the operator command, without the long path).

## 7. Gates that must hold before Phase 2 is ever selected
- **(a) Go back's real guard (#4519).** Until #4519 merges, Go back is not reachable from any trigger: no Settings button, no CLI. The wiring ships the forward update only. Go back's trigger is its own later part, which wires `requestContextGoBackAllowed` in place of the injected guard.
- **(b) Replayed held turns under request-context On.** A held human turn is replayed receiptless (fail-closed), and under On S-230's reply-sink rule would refuse its reply. Until a re-issued receipt (with the origin evidence journaled) or request-context admission for replays exists, **selection refuses Phase 2 while request-context is On** (§1.4). Phase 1 has no barrier, so it holds no turns.
- **(c) The freeze.** Every part lands with selection answering Phase 1. The flip is the last part, after 2.4.0 is published, and is the leader's call.

## 8. Parts (each to Fable; none changes live behaviour until the flip)
1. **V_tx + selection** (`selectUpdatePhase`, always Phase 1 behind `AGEND_UPDATE_TX=0` by default), plus the lock and lease plumbing exercised by tests only.
2. **The fleet's control endpoint** (loopback + attempt token) + barrier attach (old side), with a scratch-home test using a stand-in updater.
3. **Trial mode** (`startHold`, inbound journaled, scheduler paused) + the trial proof endpoint.
4. **The commit hands** (and `resumeCommitting` from the fleet start replacing the cli.ts refusal) + the progress-marker stages.
5. **The updater's hands** (D1 install-only mode in `agend-install.cjs`, the manager, the waits) wired into `agend update` behind the selection.
6. **`--resolve` / `--recover`.**
7. **The scratch end-to-end rig** (success, failure → rollback, crash → recover, abandon) against a scratch home with real fleet processes in a scratch tmux socket, never a live fleet. It can start now on the merged drivers.
8. **The flip** (after 2.4.0; the leader decides).

## 9. Questions for review
1. D1 (the target's installer in an install-only mode) vs D1b (npm in the updater)?
2. The control channel: loopback HTTP with a per-attempt 0600 token file, or the existing IPC used between the fleet and its daemons?
3. Trial mode keyed on the journal (the handoff nonce is the `trial` generation) rather than an env flag: agreed?
4. Does adapters' inbound during the trial go through the same `commitTurn` copy path as the barrier (so `deliverInbox` reuses the hand-back admission), or need its own journal stream?
5. Gate (b) as "no Phase 2 while request-context is On": acceptable until replays get receipts?

---

## 10. Review answers (Fable, 11-27) — adopted
1. **D1, install-only, with a hard constraint.**
   - Install-only is npm, the version check and runtime files only (bundled tmux, native postinstall). It makes **no unit or plist writes and no service-manager calls** (no `enable`, no `daemon-reload`). The transaction already took the unit preimage and wrote its route, and a regenerated unit would bypass the preimage, or on launchd erase the route. A scratch test asserts the unit file and drop-in are byte-equal across the install hand.
   - **V_tx is bound to the exact artifact:** `npm view <name>@<exact version>`, never a dist-tag. Then the **installed** `package.json`'s `agend.updateTx` is re-read before trial; below 1 means roll back.
2. **The control channel is a Unix-domain socket** inside the attempt's 0700 directory. The path is the scope and the file mode is the authentication. The fleet serves it only while an attempt is open. **Never the shared health port:** the public link and tunnel forward to the local listener, so loopback proves nothing there. It isn't the per-instance daemon IPC either.
3. **Trial keyed on the journal:** agreed. A start whose nonce names a voided or dead generation, or a closed attempt, never silently becomes a normal fleet; the takeover's refusal of a revoked nonce stays, and is tested.
4. **The trial reuses the copy path, with three refinements:**
   - **non-durable ingress only:** durable outbox rows just stay queued, since the pump has no agents;
   - **one ordered stream:** the trial continues the SAME inbox sequence, the next seq after the barrier's last file on disk, so `deliverInbox` walks the old fleet's held items first, then the trial's;
   - **receipts and rollback:** the trial's copies keep their receipts when `deliverInbox` runs in the same fleet process, the normal commit. They are stripped (as #4541 does) only after a different boot (`resumeCommitting` after a crash) or on a rollback, where the trial's copies go to the old fleet through the existing hand-back. That narrows gate (b) for the forward path.
5. **Gate (b) holds for the whole attempt:** selection refuses while request-context is On; the barrier arm refuses `held` while On; and **S-230's On action refuses while `readCurrent` isn't `none`**, because a Settings write takes no service lock (Sentinel to add).
6. **The proof doesn't require adapters connected** (a Discord or Telegram outage mustn't roll back a healthy version). Adapter connection is informational. The proof is the outbox, the scheduler, the web listener and the fleet's own health, with nonce and pid matched.
7. **The rig** (part 7) uses a scratch tmux socket under a short `TMUX_TMPDIR`, an `env -i` scratch HOME and never the host's `AGEND_HOME`, and it includes a launchd-shaped case as S-260's baseline. **Its fleets are stand-in processes** that take `fleet.lock` over by the handoff nonce exactly as `claimFleetSingleton` does, not `agend fleet start`: a scratch-HOME fleet start has killed live tmux windows on this host before (a standing rule: never start a test fleet). The gap the stand-ins leave (a real fleet's trial start, the commit hands and the hand-back over the real socket, end to end) is closed **once, before the flip**: a real-process run inside a disposable container (`--network none`, its own tmux and HOME, nothing mounted from the host's `AGEND_HOME` or `/tmp/tmux-*`), isolated by construction. It's a heavy run, so it needs the leader's go-ahead, and it's a precondition on the flip card (S-261), not part 7.

## 11. The control channel is a file mailbox (part 2; Fable, 11-27)
§10.2's Unix socket became a **file mailbox**, `control/`, in the same 0700 attempt directory. The reasons: the driver (`runUpdate`, the recovery runner) is synchronous, and a socket path is capped near 108 bytes. The scope and the authentication are unchanged: a same-uid writer inside the 0700 directory. A request outlives its writer, so every request is bound by four rules, and the fleet enforces them before acting:
1. **Its attempt and stage.** `barrier.arm` is valid only in `opened` (`trial.prove` only in `proving`, the stage `runUpdate` writes before it asks; later `commit.*` in committing). The fleet re-reads the journal per request and refuses, with an answer, when they no longer match. A closed attempt's mailbox isn't even read.
2. **A live sender.** The request carries the driver's pid and service-lock token. It runs only while the lock's live holder is that token and pid, and is the attempt's updater or recorded runner (`serviceLockSenderLive`). Anything else is answered `stale` and never runs.
3. **The addressed fleet.** The request names its target generation by nonce, and another fleet ignores it. Each answer carries the responder's `{ nonce, pid }`, which the driver checks.
4. **Exactly once.** The answer is published under an O_EXCL name, and an existing one is the answer. A timed-out wait never means success: the driver reconciles from the journal and asks again with a new seq.

Bodies are capped at 4 KiB, and unknown ops are refused. The fleet polls every 250 ms, and only while an attempt is open. Requests and answers stay with the attempt for `--resolve`. Agents can't read them: the journal is outside every agent's own state directory, and dot-named parts are sensitive.

**The old fleet's side** (part 2): `barrier.arm` builds §2.2's idle snapshot from the state `hubUpdateIdle` reads. It attaches the barrier to every gate (pane writes, the outbox, the scheduler, the task board) and fences and checks again with no await:
- held: the barrier stays up until the attempt ends, when the next pass takes it down;
- busy or refused: it comes down at once;
- a repeat request for the same attempt is idempotent;
- while request-context is On, it never holds (gate (b); the hook answers off until #4519 brings request-context to this line).

An old fleet that an abandon never stopped walks its hand-back from the same pass, at most every 10 s.

## 12. The trial fleet (part 3)
**Chosen by the journal.** A fleet start is a trial when its handoff nonce (`AGEND_UPDATE_HANDOFF`) names the open attempt's `trial` generation, not voided (`dead`), and the attempt is in `trial` or `proving`. Every other start behaves as it did before:
- the `old` generation goes to the hand-back;
- an unknown or revoked nonce was already refused by the takeover (`claimHandoff`);
- a closed attempt, or one in another stage, starts normally. So an in-process restart after the commit doesn't come back as a trial.

**No agents, nothing in tmux.**
- The trial is the start's hold (`startHold()`, beside the M-2457 `tmuxHold`). No agent starts, and `startInstance` refuses with the hold's reason ("Updating: checking the new version").
- `TmuxManager.setHold` refuses sign-in windows and daemons.
- The trial leaves the tmux server, the session and every window alone: no reconcile, no `server.json` record, no window cleanup, no window-id move. Leaving the trial (part 4's `leaveTrial`) does those steps then.

**The hold** is armed at the start, right after the hand-back and the mailbox, before the web listener, the adapters or any agent. It's `QuiescenceBarrier.armTrial`: bound to the attempt, it continues the ONE inbox sequence after the old fleet's last file, with no second check.
- Adapter and web turns for an agent are journaled as copies (`commitTurn`).
- Occurrences are deferred, and task claims are held.
- Durable outbox rows from before the trial just stay queued (§10.4): the claim is held, and no reference is journaled.
- **Nothing durable is admitted during the trial** (Fable, part 3 (a)). A rollback restores the outbox from the snapshot, so a row taken in the trial would be lost after its sender was told "accepted". A reference to it would point at nothing, and a Hub ask is acked at admission. So:
  - The outbox itself refuses every admission while the trial's hold is up (`refusesAdmission`). It throws a retryable `update-trial` error, and the source answers in its own retryable way; HTTP answers 503 with `Retry-After: 10`.
  - Nothing of the Hub starts (`applyHubSwitches` returns in a trial). The Hub keeps its deliveries and retries after the commit.
  - Agents can't send (none run), and occurrences and board claims are already held.
  - The commit opens these sources in `leaveTrial` (part 4). It also lifts the hold before `deliverInbox` admits the held copies.
- **The internal callers that admit** (Fable, part 3 follow-up):
  - A contact approval pressed in the trial: the decision and its delivery are one SQLite transaction (`ContactAuthStore.decide` calls `admit` inside it). The refusal rolls both back: the ticket stays `pending` at its revision, and nothing is queued.
    - The web answers 503 `updating` with `Retry-After`, both the classic and the request-context card APIs. The page says "AgEnD is updating. Press it again shortly to record your choice."
    - The native Discord/Telegram card shows the same text (`contactHeld.updating`).
    - A decline admits nothing, so it is recorded. A rollback would return the ticket to pending, and it shows up again.
  - The outcome-notice sweep doesn't run in the trial: its state is durable, so the notices go after the commit.
  - A paired Windows runtime's finished result isn't reconciled in the trial (`reconcileRemoteDelivery` returns before it completes the row or remembers the task), so a rollback can't undo half of it. The runtime keeps the completion, and `leaveTrial` must run one reconcile pass (part 4).
  - An in-process native execution can't start in the trial, because outbox claims are held. Before the stop, the old fleet's idle snapshot counts an active durable target as busy (`outboxInFlight`).
- **A trial whose hold couldn't be armed** (its attempt closed first) starts no adapters, so it takes no inbound at all (Fable (b)). It logs once at error level and is never proven.
- **2.3's window ids are left alone** in a trial too (Fable (c)); `leaveTrial` moves them with the tmux reconcile.
- The hold comes down by the same rules as the old fleet's: the attempt ending, or (part 4) the commit.

**`trial.prove`** is valid only in `proving`. The fleet answers only as the attempt's trial: its nonce, and the pid the updater acknowledged. Its answer is `{ nonce, pid, healthy, problems, adapters }`, and healthy means all of these hold:
- the delivery outbox is open;
- the scheduler runs (on a topic-mode or web-only fleet, the ones that have one);
- the web listener listens;
- startup has completed;
- the trial's hold is up.

Adapters are informational, as counts only (§10.6). The updater's side is `proveTrial`: it asks with a new seq each time until the trial answers healthy or 90 s pass. It checks the answer's nonce and pid, and fails at once on a refusal or a stale answer.

## 13. The commit hands (part 4)
**Over the mailbox.** The updater's `commit` hands are `commitHandsOverMailbox`: `commit.leaveTrial`, `commit.startAgents`, `commit.deliverInbox` and `commit.runDeferred`.
- They are valid only in `committing`, and answered only by the attempt's trial generation: its nonce and its acknowledged pid.
- Each step runs once per process and is answered `done`, or `pending` while its async work runs. The updater asks again with a new seq each time, up to the step's bound: 2 min, 15 min for the agents, 1 min, 1 min.
- A failed async step runs again, whole, on the next ask. Out of order is refused: no agents before the trial is left, no occurrences before the inbox.
- False (refused, stale, mismatched or out of time) leaves the attempt in committing, and a fleet start resumes it.

**leaveTrial.**
- Admissions open again. `QuiescenceBarrier.endTrial` keeps the hold: turns are still copied, claims still held, occurrences still deferred.
- Then everything the trial skipped:
  - AgEnD's tmux server, the record and the session (`setUpFleetTmuxServer`, factored out of the start);
  - 2.3's window ids;
  - the control client;
  - the window cleanup;
  - the Hub (`observeHubSwitches`);
  - one reconcile of paired runtimes' finished results.

**startAgents** is what a normal start does: the General first, then the rest and the ClassicBot rooms with the same concurrency. It then posts the fleet's ready line.
- The trial itself posts no restart progress and no ready line.
- A fleet still held (its tmux server unproven, M-2457) starts no agent, as at any start. That isn't a commit failure.
- The update marker the trial's start adopted isn't cleared by `finishStartup` in a trial (or a resumed commit). `startAgents` clears it once the agents are up, because only then is this the post-update fleet.
- Adopting the update's own progress message (`pendingUpdateProgress`) is left to the updater's part (5), which writes the trial, proving and committing stages.

**deliverInbox** walks the attempt's ONE inbox in order: the old fleet's held items, then the trial's, then anything held since. It admits them as hand-back copies (claims for references).
- The hold comes down in the same turn, even when the walk throws (Fable #4554's rule), so nothing newer interleaves.
- Copies this process journaled keep their human receipts (§10.4). Every other copy is stripped (#4541): the old fleet's, and any from before a crash.

**runDeferred** runs the held occurrences once each, after the inbox (`runCommitDeferred`).

**Resume after a crash in committing (§7).** cli.ts no longer refuses: `fleetStartGate`'s `resumeCommitting` is handed to the FleetManager (`commitResumeAtStart`).
- The start holds as a trial would: no agents and nothing in tmux. Its hold is `armCommit`, which refuses no admission, because the commit is decided.
- Its control pass first does again, in order, the fleet steps the dead process had journaled (this process holds again from its start; each step is idempotent against the journal).
- Then `resumeCommitting` runs with the fleet's own hands for the rest.
- The route's removal reaches the attempt's service manager for a reload only; nothing stops or starts a fleet from inside one.

**A commit whose driver is gone (Fable, part 4 F1).** The live fleet finishes the commit itself, because the hold must never wait for a restart. Its control pass adopts the commit when all of these hold:
- the attempt is `committing`;
- this fleet is its trial generation, holding for it;
- the attempt's owner (its updater, or a recorded runner) is PROVEN gone. An unknown owner never adopts.

It takes the home update lock first, as the recovery runner would, then drives the remaining steps with its own hands as a resume does. It releases the lock when the commit ends.

**Stuck before the fleet's own steps.** The typical case is the route's removal on a system unit, whose reload this fleet's user can't do. The updater (run as root for a system unit) or the runner can do that reload; the fleet can't. So:
- the fleet's own steps still run (each is idempotent, and the commit journals them when it gets there), so the hold comes down;
- the error is logged once, naming `agend update --resolve`;
- the commit is retried every minute;
- the reload runs with a 30 s timeout (`realHands`).

**While the hold is up,** Needs you says why nothing answers: "Updating: checking the new version" (trial), then "Updating: starting agents". One agent's failed start never blocks the commit: it is logged and retried, and `startAgents` counts as attempted.

## 14. The updater's hands (part 5)
- **Install** (`installHand`): `npm exec --yes --package <name>@<exact> -- agend-install --install-only --target <V>`, run from the filesystem root with this update's prefix-lock token (AGEND_INSTALL_TOKEN).
  - The installed `package.json` is then read again. It must have the exact name and version, and its own `agend.updateTx` must be ≥ 1, else the update rolls back.
  - The installer's install-only mode is described with fcde77f9b: npm, the version proof and npm's postinstall only.
- **What `agend install --no-activate` does** (inventory, Fable): unit/plist writes, the launchd plan, the system unit's ExecStart/OOMPolicy, and linger on a user unit. Nothing else.
  - Bin links are npm's; the bundled tmux and the runtime receipt are npm's postinstall; the kit is the transaction's.
  - The trial runs correctly from the old unit: ExecStart is the in-place `<pkg>/dist/cli.js`, and the artifact tuple is checked first.
- **Template drift → `refreshServiceDefinition`**, after the commit.
  - It runs after the terminal write and before the home and prefix locks are released, and only when `<prefix>/bin/agend --version` is the committed version; otherwise it is skipped with a warning.
  - It runs the NEW install's `agend install --no-activate`. systemd gets a daemon-reload only when the unit changed and NeedDaemonReload says yes. launchd stays out until S-260.
  - A failure is a warning naming the command, never a rollback. It goes in the update's result and as a one-time notice, not only in the log.
  - The fleet isn't restarted: "the service definition was refreshed; it applies at the next restart".
- **Barrier** (`barrierHand`): `barrier.arm` to the old generation, by its nonce, while the attempt is still `opened`. `runUpdate` now asks before it advances to `barrier`.
  - Only `held` from that fleet's pid is ok. Busy, refused, stale or no answer (30 s) abandons.
  - With no old fleet there is nothing to fence.
- **Prove / commit** (`proveHand`, `commitHands`): addressed to the trial generation the journal acknowledged at that moment (nonce and pid).
- **`agend update` selects first** (cli.ts, before today's installer branch).
  - The journal refuses either updater on an open or unresolved attempt.
  - With the switch off (`AGEND_UPDATE_TX` isn't "1"), nothing more is asked: no readiness run, no registry read, and Phase 1 is unchanged.
  - Phase 2 (systemd or detached, not the nvm/sudo route) runs `runTransactionUpdate` (update-phase2.ts):
    - the three locks in order;
    - the install and its tuple proven, else nothing opens;
    - `openAttempt` with the running fleet as `old`;
    - `runUpdate` with the real hands;
    - when committed, the definition refresh under the locks still held;
    - the lease and the locks released in reverse.
  - The result is printed. A refresh warning travels with the completion (the update receipt's `warning` and `cleanupCommand`) and is never a failure.

## 15. `--resolve` and `--recover` (part 6)
**`agend update --resolve`** (read-only) reports the journal and the exact next step:
- **none**: nothing to resolve.
- **closing**: it finishes the close (under the home lock), as any opener would.
- **open**: the attempt (id, stage, last substep, from → to), its owner (updater or runner: live, gone or unknown), and what follows from that:
  - a live owner: wait, it's running;
  - a gone owner in a stage the kit resumes (everything before `committing`, plus `abandoning` and `rolling-back`): `agend update --recover`;
  - `committing`: the new fleet finishes it. When it is stuck on the route's removal (the fleet's user can't reload a system unit, §13), `agend update --recover` run with the unit's rights does that one step.
- **manual / unknown**: what is known (the record, or the read error and its path), then `agend update --resolve --clear` once the person has put things right.

**`agend update --resolve --clear`**, the only thing that clears a manual or unknown `current`. It runs under the home lock and refuses while any owner is live or unknown.
- manual: one more history entry on the terminal record (stage stays `manual-recovery`, note `resolved by a person at <time>`), then `current` is renamed into the attempt (`current.resolved`).
- unknown: `current` is moved aside, unparsed, to `.update-journal/current.unknown-<time>`. The record it named (if any) stays where it is, for inspection.

**`agend update --recover`**, for an open attempt whose owner is PROVEN gone:
- **before committing** (the kit's stages): verify the kit (`verifyRecoveryKit`), then run `<kit>/node <kit>/recover.cjs --run --home <home> --attempt <id>` with inherited stdio and its exit status. This is the same runner the pre-start step starts, from the person's terminal (outside the service's cgroup already).
- **committing, route not yet removed**: under the home lock, `removeRecoveryRoute` and the attempt's service manager reload (with the person's rights), then the `route-removed` substep is journaled. The fleet's next resume pass finishes the commit (its own steps already ran, §13).
  - For that, the fleet's adopted resume RELEASES the home lock while it is stuck on the route (after running its own steps), and re-adopts only after its 60 s back-off. Otherwise `--recover` could never take the lock.
- **committing, past the route**: nothing to do here; the fleet finishes it (and says so).

**As built, with Fable's conditions:**
- **Confirmation by value.** `--clear <attempt-id>` for a manual attempt, `--clear <the exact pointer path --resolve printed>` for an unknown journal. Anything else clears nothing. The value is recorded in the resolution note, with the caller's uid.
- **The route comes off on clear.** `removeRecoveryRoute`, then the service manager's reload with the caller's rights. Without them, the command and what's left are said.
- **What wasn't checked is said.** `--clear`'s output states that the home and the installed package weren't verified, with the attempt's directory (or the journal) for inspection.
- **Stuck on the route.** An ADOPTED commit drives its own four steps on every pass, then lets the home lock go once they are done. A person's `--recover` takes the lock, removes the route (with the unit's rights) and journals `route-removed`. The fleet adopts again after the 60 s back-off, only while the attempt is still `committing`, and finishes it. The handoff is tested end to end.
- **`--recover` guards.**
  - The caller's uid must be the attempt's recorded owner's (root for a system unit).
  - The kit is verified first.
  - The runner runs beside the service (`systemd-run --user? --unit=agend-update-recovery-<id> --wait --pipe --collect --property=KillMode=process …`): its output is shown here and its status is ours, but it is never a child of this terminal. Its own starts go through the service manager, and it doesn't depend on the caller's environment; `--home` is explicit.
  - A detached attempt has no service to recover beside: the runner refuses it, and `--recover` says what to do.
- From a fleet agent's session, `--clear` and `--recover` need `--yes` (the same gate as `agend update`).
- **This user's bus** (Fable). A user unit's runner starts with `systemd-run --user`, which needs the user bus. `--recover` looks for it at the user's own runtime directory (`XDG_RUNTIME_DIR=/run/user/<uid>`, named explicitly, never the caller's environment). When it can't be reached (`sudo -u`, some ssh sessions, no lingering), it refuses with the reason, `agend update --recover` to run from a login session, and the runner's own command.
- **No token is printed.** No `--resolve`, `--clear` or `--recover` output carries a lock's token; a test checks for any 32-hex string.

## 16. The scratch end-to-end rig (part 7)
`tests/update-rig-e2e-m3770.test.ts` runs `runTransactionUpdate` (the real journal, locks, mailbox and hands) against a scratch home and npm prefix, with STAND-IN fleets (`tests/support/update-rig-fleet.ts`). They are real processes that take fleet.lock exactly as `claimFleetSingleton` does: `fleetStartGate`, then the handoff claim. They answer the mailbox and walk an abandon's hand-back. Never `agend fleet start`, never the host's home, no tmux, no service manager (a detached fleet). npm is a stand-in too.
- **Cases:**
  - success: committed, and the trial started as the tuple proved it;
  - an unhealthy trial: rolled back, the previous package and home back, the old version restarted by its own nonce;
  - a busy fleet: abandoned, nothing installed;
  - launchd-shaped: S-260's baseline, selection keeps Phase 1.
- **What it found** (each fixed, with a unit test beside it):
  - a detached manager reported the fleet as its MainPID, which `stopTarget` refuses for a detached attempt;
  - a stopped child fleet stayed a zombie under the synchronous driver, so `exists` now reads `/proc/<pid>/stat`;
  - a fleet that releases fleet.lock as it stops left `ensureFence` nothing to re-take, so the fence is now made afresh (`createUpdateFence`, bundle-safe);
  - an empty install command made the journaled intent malformed.
- **What's left:** a real fleet's trial, commit hands and hand-back over the real mailbox, the service-manager path and a crash and recover. They need the S-261 container run.
