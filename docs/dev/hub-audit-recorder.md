# The Hub's audit recorder

A second place for the Hub's audit events, made for searching and keeping: a process of its own with a database of its own.
It is **off**. `AGEND_HUB_AUDIT_RECORDER=1` in the fleet's environment turns it on, for measurements only; nothing reads
the record yet.

## How an event gets there

1. A change and its event are written in one transaction, as before: to `hub_audit` (the hash-chained audit) or, for a
   security event that has no record there, to `hub_audit_pending`.
2. At most a second later the Hub reads the committed rows by their number, in short queries of at most 128 rows. It never
   keeps a read transaction open.
3. `projection.ts` decides what of a row leaves. It is a closed list: a class per action, listed words as reasons, ids the
   Hub made itself. Request and message ids become keyed codes, people random codes. Whatever isn't listed stays behind and is
   counted.
4. One batch (at most 128 rows and 128 KiB) goes down the recorder's standard input. The next one waits for the answer.
5. The recorder checks the batch again and writes the events and the new position in one commit with `synchronous=FULL`.
   Only then it answers, and only then the Hub deletes the delivered rows of `hub_audit_pending`.

The recorder never opens the Hub's database, and the Hub never opens the recorder's.

| File | Whose | What |
|---|---|---|
| `hub/hub.sqlite` | the Hub | `hub_audit`, `hub_audit_pending` |
| `hub/audit/people.sqlite` | the Hub | which person a code stands for |
| `hub/audit/record.sqlite` | the recorder | events, positions, gaps |

All three are owner-only (0600, in 0700 folders). An AgEnD from before the recorder ignores the last two.

**Nothing is deleted from `record.sqlite` or `people.sqlite` yet.** The record grows for as long as the recorder is on (about
530 bytes an event), the Hub's retention setting doesn't shorten it, and the list of people keeps everybody who was ever in an
event, also after their account is gone. The clean-up after the retention time, for both files, is a change of its own
(M-5865). Until it is there, turn the recorder on only to measure it, and delete the `hub/audit` folder afterwards, with the
Hub stopped.

## When something goes wrong

| What | What happens |
|---|---|
| The recorder stops, is killed or hangs | The next one starts after a pause (1 s, up to 5 min) and says how far it came. Events wait in the Hub's database. |
| The Hub stops after the commit, before the answer | The position is ahead of the Hub's; the Hub goes on from there. Nothing is stored twice. |
| The record is busy or the disk is full | The same batch is sent again later. The Hub's own work goes on. |
| A backup of the Hub's database was put back | The row at the recorded position is missing or another one. A new generation starts at the first row and is marked `restored`. Events from before the backup are then in the record twice, once per generation. |
| An older copy of the record was put back | It goes on where that copy ends. Waiting rows that were delivered since are a `purged` gap. |
| The Hub's retention removed rows first | A `purged` gap with the range and the number of rows. `hub_audit_pending` keeps rows the recorder doesn't have yet for 30 days longer. |
| A row doesn't fit the closed shape | An `unstorable` gap; the rows after it go on. |

A failure of the recorder never fails or delays a change in the Hub.

## What the separate process protects from, and what it doesn't

The recorder runs as **the same operating-system user** as the Hub. That limits what a mistake or a heavy load can do:

- a long search or a slow disk doesn't hold up the Hub's event loop or its database;
- a crash of one doesn't damage the other's file;
- the recorder gets no environment, no secret and no path but its own, and its database holds no names or text.

It does **not** protect from somebody who controls that user's account, or from code that runs in the Hub's process: they can
read and change all three files, and stop or replace the recorder. The record is no proof against the person who runs the
Hub's computer.

Only a service with an operating-system user of its own would enforce that: files the Hub's user can't open, a socket
instead of a pipe, and its own start at boot. AgEnD doesn't set that up, and no page may say or suggest that it does.
