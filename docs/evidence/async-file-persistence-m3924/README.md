# Offline flush-latency proof (M-3978 / M-3924)

This is an injected-latency experiment, not a live Fleet or production SSD measurement. No service, host disk setting, root operation or container was used. Source base: `5c28af0ca`. The timing was captured at `695542db`; Later revisions change shutdown/error handling, writer retirement and failed-create cleanup ownership; the successful write/sync sequence is unchanged.

Each write injected 300 ms into file fsync and directory fsync, and performed a real fsync on private scratch files. The async experiment performed that blocking injection in a test-only worker. Production uses Node's asynchronous filesystem API; it does not enable a delay or a worker-per-write mode.

| Measurement | Synchronous baseline | Async persistence |
| --- | ---: | ---: |
| Whole sample, including final heartbeat observation | 630 ms | 642 ms |
| Maximum main-thread heartbeat gap | 610 ms | 9 ms |
| Heartbeats observed | 4 | 118 |
| Gaps at least 150 ms | 1 | 0 |

The IO still costs about the same time. What changes is whether the main thread waits for it.

Reproduce from the repository root:

```sh
node --import tsx scripts/manual/fsync-m3924/reproduce.mts
python3 scripts/manual/fsync-m3924/mutate.py
```

The mutation harness uses one Vitest worker and named files/tests only. It restores exact source bytes after every mutation, requires a runtime test failure, and rejects syntax/transform failures as evidence. All seventeen controls were killed:

1. Required file sync removed.
2. Publication before file sync.
3. Directory completion removed.
4. FIFO serialization removed.
5. A failure poisons the queue.
6. Close returns without draining.
7. Ledger errors swallowed.
8. Dirty same-text retry removed.
9. Shutdown timeout removed.
10. Remaining synchronous-write attribution removed.
11. A rejected notice drain skips the rest of Fleet teardown.
12. A completed late drain cannot unblock Telegram adapter reuse.
13. Telegram adapter reuse drops the still-live drain fence.
14. Failed exclusive creation deletes an unowned pre-existing temp.
15. A notice writer claims retirement before its real drain.
16. A same-process start keeps a closed writer forever.
17. Shutdown suppresses the owned daemon's final notice resolution.

Focused regression runs cover the atomic sequence, mode/owner, failed-middle ordering, lower Telegram floor resets, dirty notice retries, timeout refusal of adapter reuse, shutdown ingress, restart behavior, attribution privacy and portable Runtime dependency closure. The original synchronous atomic-write tests remain in the focused set. Notice tests await the new persistence/disposal boundary rather than assuming one event-loop turn flushes a file.

Protected authorization/recovery writers and SQLite are unchanged. Residual main-thread IO and actual live-host improvement require separate authorized measurement. See the [design and rollback limits](../../design/async-file-persistence-m3924.md).
