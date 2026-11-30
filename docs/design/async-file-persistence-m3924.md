# Async file persistence: M-3924 / M-3978

Status: implementation slice for 2.4.1; HOLD until the release decision and Fable's durability review.

## Problem and scope

M-3916/M-3922 observed the Fleet main thread waiting in `jbd2_log_wait_commit` during host storage-latency spikes. The clean sample included a 1008 ms Fleet stall on a host write-latency spike. No individual AgEnD writer was established as the cause. Moving a callback to `setImmediate` still runs its synchronous filesystem calls on the main thread.

This slice moves two recurring writers with asynchronous completion boundaries:

| Writer | Before | After |
| --- | --- | --- |
| Telegram's saved update position | Immediate callback calls synchronous atomic writer | Same scheduling and in-memory dedup; owned FIFO asynchronous writer |
| Parked-dialog notice ledger | Async notice mutation calls synchronous atomic writer | Mutation awaits its ordered snapshot; errors propagate and leave a dirty snapshot for retry |

The new async API uses Node's promise filesystem operations, whose blocking filesystem work runs through libuv. It does not create a worker per file or change `atomicWriteFileSync` into a queue. Snapshot strings are captured at invocation. Each writer belongs to one file and one owner; it provides no cross-process locking.

Remaining synchronous atomic writes receive bounded labels in the existing sync-work attribution ring: at most 64 basenames, then `atomicWrite.other`. Paths and payloads are not labels. This includes only the shared atomic helper, not every inline filesystem operation or SQLite commit. The separately held SQLite attribution PR is not merged by this slice.

## Inventory and deliberate boundaries

- `usage-days.json` already uses promise-based write/rename and does not call fsync.
- The Claude model-observation checkpoint uses sync write/rename without fsync. It remains a separate checkpoint optimization.
- Claude's statusline producer is outside the Fleet process; a write count is not a Fleet main-thread fsync measurement.
- Hub contact windows, web-session revocation, config, credentials, incarnation records, Hub version floors, update/recovery journals and SQLite retain their current synchronous contracts. Many depend on synchronous currentness checks, revocation durability, floor-before-SQL ordering, or a no-await critical section. Fire-and-forget persistence there could revive authority or commit a stale image.

This is a reduction in actual recurring main-thread flushes, not proof that all Fleet I/O stalls are removed. No live fleet measurement, root access, host disk configuration, service restart or deployment is part of the proof.

## Ordering, durability and crash safety

Each operation exclusively creates a unique sibling temp file (`pid` plus random bytes), writes all UTF-8 bytes, syncs the file, closes it, renames it, then attempts to sync the directory. Modes match the sync caller (0600 for both migrated stores). The directory-sync policy remains best effort; this change does not strengthen that existing power-loss guarantee. File-sync failure rejects before publication, preserving the old complete target and cleaning only this operation's temp. A crash-left temp has a different name and cannot poison every subsequent write. Other processes' temp files are not swept.

The FIFO permits 128 outstanding writes and 16 MiB of queued payload bytes. Capacity refusal is an ordinary write error. A failed write rejects its own caller but does not poison the queue. Later snapshots are executed in invocation order, including a lower Telegram update sequence after a legitimate reset. There is no max-ID coalescing. Readers see an old or new complete file, never the temp or a partial snapshot. Live callers use the owning store's memory; startup reads happen before that owner's writes. Replacing a writer requires the previous owner to have drained or retired.

Telegram's saved position was already deferred before handler dispatch, so it is not exactly-once delivery evidence. A crash can leave the previous complete floor and allow Telegram to redeliver recent updates; in-memory dedup does not survive the crash. Normal queue ordering, bot identity, age checks and legitimate lower-ID rebasing remain unchanged.

Notice state has requested/durable revisions. A failed snapshot rejects the awaiting mutation and remains dirty; the next mutation, a same-text retry, or shutdown rewrites the latest full snapshot. Existing Fleet callers that intentionally do not await notice operations catch and log failures. Concurrent topic/General mutations share one persistence FIFO, so an earlier snapshot cannot overwrite a later one.

## Shutdown

Telegram fences receive admission synchronously. Its existing API transformer suppresses every `getUpdates` request after the fence, including grammY's final offset ACK. Polling is stopped immediately: waiting for disk before calling `bot.stop()` would let it spin on synthetic empty results and starve IO completion. Stop completion waits for polling and the final floor snapshot/queue drain. A reused adapter first awaits its previous stop, then creates a new writer.

Fleet shutdown fences new notices, lets owned daemons submit their final notice resolutions, then awaits notice disposal before closing the adapters. Disposal closes admission and retry timers, waits for accepted per-place operations and retirements, retries dirty state, and closes the writer. A later same-process start lazily replaces the store only after its real drain and writer close have completed. Teardown never constructs a replacement writer; a timeout is not sufficient to renew one.

Both shutdown waits have a five-second budget and a named failure log. A timeout rejects shutdown; it is **not** cancellation, successful flush, or evidence that a kernel operation retired. Filesystem operations already in progress are not forcibly terminated. Telegram retains the real drain separately: an in-process `start()` refuses while that drain is unsettled, and becomes usable again once it completes successfully. Notice disposal remains rejected and the disposed store accepts no new operations; Fleet shutdown logs that unconfirmed ledger result and continues the remaining teardown. Neither the timeout nor that log is evidence that the snapshot was saved. The ledger is notice metadata, never authorization or recovery evidence.

## Offline proof

Run focused tests with at most two workers:

```sh
npx vitest run --maxWorkers=2 tests/atomic-write-async-m3924.test.ts tests/atomic-write-attribution-m3924.test.ts tests/async-persistence-callers-m3924.test.ts tests/atomic-write-stall-m3924.test.ts tests/atomic-write-fsync-1490.test.ts tests/parked-notices-2897.test.ts tests/telegram-shutdown-ingress-2411.test.ts tests/telegram-pending-restart-2395.test.ts
node --import tsx scripts/manual/fsync-m3924/reproduce.mts
```

The reproduction injects 300 ms into each file/directory fsync on scratch files. The sync baseline waits on the main thread; the async case runs the same blocking delay and real scratch fsync in a test-only worker. A five-millisecond heartbeat records gaps and stall counts. Production uses `fs/promises`, not the test worker or any latency environment variable. This demonstrates event-loop isolation under injected latency, not production SSD improvement.

Regression tests cover pre-rename sync and directory completion, mode/owner, cleanup and crash-left temps, bounded queues, failed-middle FIFO, lower-floor reset, notice dirty retry, immediate poll fencing and draining, timeout refusal of adapter reuse, and attribution privacy. Mutations independently remove durability/order/drain/error/async boundaries; their results accompany the PR.

## Rollback

This slice changes no file formats, database schemas or compatibility floors. Reverting it restores the old synchronous writers and their latency. Do not launch an old owner concurrently with an undrained new owner. This is not an authorization rollback or permission to bypass any existing compatibility barrier. L's release guard is untouched.
