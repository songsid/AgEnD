# Question-local admission and bounded clock skew

The Hub issued five-second leases, while a Fleet rejected an expiry beyond its own current time plus five seconds. A small Hub-ahead offset could therefore reject a fresh lease. A direct-question admission error then escaped into the link worker and closed the entire Fleet socket, replaying queued work after reconnect and making unrelated shares appear offline. No agent-busy check exists in the grant stage. The one generic grant-stage refusal in the incident is not attributed to a specific directory callee; the independent clock defect and whole-link amplification are reproduced.

## Compatibility and authority bounds

The Hub now mints and persists `HubNow + 4000`: a one-second issuance margin, for all lease phases. An unchanged Fleet passes its future-horizon check when Hub-ahead skew is no greater than the margin plus return transit. The Hub's nominal lifetime drops five to four seconds; ahead Fleet clocks or slow responses can reach true expiry sooner. Exact returned lease bytes, stored-expiry equality and strict Hub expiry/consumption are unchanged.

Updated Fleets tolerate only one second beyond the five-second future horizon. The maximum accepted expiry is `FleetNow_receive + 6000`; local use still requires `FleetNow < expiresAt`. Thus the maximum local validity is six seconds after receipt, at most one second above the old nominal bound. No expired-lease grace, identity/version/digest bypass, or wire rewrite is introduced. Old Hubs retain their five-second minting and unchanged wire format; the real-TLS fixture retains that original issuance shape to exercise updated Fleet handling.

## Question-local recovery

Only direct-question admission failures receive up to three attempts, one/five-second backoff, the same operation and binding, and fresh request IDs. Backoff retains the original count/byte reservation without blocking unrelated question work. Close, replacement, revocation/version movement or an obsolete view cancels it. Permanent refusals or exhaustion record an existing rejected/failed receipt stage without input/outbox insertion. The asker can see that receipt while the share stays online. Malformed frames, control/socket failures and queue overflow still close the link. Room-ask behavior is unchanged.

## Checks

All evidence is synthetic, in owned loopback TLS/WSS, HTTP and SQLite fixtures; no production input, clock resync or restart.

Initial clock/admission verification at the first PR head (`d5b3e8da`), carried outside the completion delta:

- Three suites, 50 tests: question recovery/limits, actual Hub expiry and lease spending, repeated admit, actual asker receipt/presence.
- Eight related suites, 139 tests: real TLS full flow at Hub skew -300/0/+300ms with 20ms delayed authorization return; admission/execution/journal/socket/composition/identity controls.
- Base reversal: the +300ms busy second ask, with a different agent already consumed and awaiting its answer, fails by the intended offline assertion. The -300ms control passes on the base. The new four-second issuance assertion observes 5000ms on the base and fails by assertion.
- Individually killed mutants: future allowance widened by 1ms; actual expiry removed; question admission failure escalated to whole-link close. Each fails its intended assertion; source bytes are restored and hash-checked after every run.
- Duplicate frames retain one input per question; transient timeout/unavailable retry locally; permanent refusal, retry exhaustion, expiry and out-of-allowance skew stay question-local; revocation/close/replacement cancel; incoming 32-item and 1MiB bounds remain enforced.
- Safety controls retain identity, epoch, revocation and digest checks; exact release bytes and exact stored expiry remain strict, including refusal at the stored expiry and unchanged answer idempotency.

Source and test typechecks both exit 0.

Commands: `GOMAXPROCS=2 npx --no-install vitest run <named files> --maxWorkers=2`; `npx --no-install tsc --noEmit`; `npx --no-install tsc --noEmit -p tsconfig.test.json`. Full file lists and digest bindings are in `bindings.json`.

## Limits and rollback

The Hub margin cannot fix old Fleet global-error handling or unbounded skew; upgrade Fleets for containment. A failure to persist a terminal receipt emits a fixed status-unconfirmed diagnostic rather than pretending it was durable; the disk-failure path cannot promise an asker-visible terminal state. No positive authorization cache, schema migration, protocol version change, native CLI, external directory or production traffic is involved. Revert this patch to roll back; the earlier skew/whole-link behavior returns.


## Completion delta

A current daemon's exact turn-end or confirmed-none signal now reaches the direct representative. An unfinished input with no saved answer becomes a durable `failed` receipt, then its local correlation is held against late output. A current CLI crash/stopped observation also reports failure. Restart recovery retains the no-repeat input rule and finishes when the current daemon proves no old turn remains. A current, timestamped transcript API error from this question, a newly detected CLI error, or explicit cancel supplies completion evidence even without assistant text; actual later input still requires the existing fresh idle proof. The existing idle settle is five seconds. No wire/schema/UI additions.

A definitively refused handoff before input also records `failed`, without creating an input intent. Normal first-error → idle releases a waiting second Hub input; the real daemon control pins the turn-end-before-next-input order. The actual Fleet signal path → representative → journal control pins the first failed receipt and rejects a late answer. Three new controls are assertion-red on the earlier PR head; the API-error progression control is retained green on both (the prior fresh-idle handoff already advances), not a claimed reversal.

Explicit Stop retains its existing Cancel-All semantics: an already pending second delivery is failed instead of silently replayed. A fresh later question may proceed once idle. Pure silence while the CLI still reports working is not proof of completion; this interim patch adds no new five-minute watchdog. General per-question timeout/retry and busy-follow-up semantics are the separate next design, not claims of this patch. No agent input is inserted merely because a failed receipt exists.

The working-start calculation uses the actual minted lease duration, so it no longer reports one second early.


Completion validation: 94 tests across four related files, 57 tests across three daemon/credential/context files, and the final own-turn file16 tests pass (overlap; these counts are not summed). Source and test typechecks both exit0. Initial completion fixture mistakes (empty reconcile-id list and bypassing the actual queued daemon entry) are excluded from reversal evidence. The three intended completion failures on the earlier PR source are assertions, never missing-method/import/setup failures. The fresh-idle API-error progression control already passes on the earlier source and is not counted as red. A timestamped transcript error older than the current question cannot finish that question.


Cancel-All pin: the actual owner Stop path now explicitly fails both a running input and an already accepted pending input. This also covers daemon cancellation paths that intentionally suppress ordinary delivery-failure notifications. The Cancel-All semantics are unchanged: no cancelled question is replayed; fresh later input still waits for idle. The additional control passes; removing just that cancellation notification fails by the intended queued-versus-failed receipt assertion. Source bytes are restored/hash-checked afterward. The initial fixture's attempt to assign FleetManager's getter was corrected and is excluded from reversal evidence. Cancellation publishes failure at the owner cancellation; it need not wait for the idle settle, which still gates later input.
