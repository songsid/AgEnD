# The Hub's audit recorder

A second place for the Hub's audit events, made for searching and keeping: a process of its own with a database of its own.
It is **on** for every Hub. `AGEND_HUB_AUDIT_RECORDER=0` in `~/.agend/.env` on the Hub's computer and a restart turn it off
([Turning it off again](#turning-it-off-again)). Any other value leaves it on;
unless it is `1`, the Fleet's log names the value and says that the recorder stays on. The first start also takes in the older events
that the Hub's own audit still has. What it costs is under [Measured](#measured).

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

## Refused attempts by strangers

Anybody who can reach the Hub can be refused as often as they like, so these are counted, not written one by one, and never
touch the Hub's database. `audit/denials.ts` turns ten seconds of attempts into one row for each channel, reason, kind of
network and known account, with the first and last time and how many. At most 1,024 rows come out of ten seconds: each channel
has its own part, and what finds no room is counted in one `overflow` row of its channel.

- The typed name, headers and the path are never kept, and the address only while [full IP addresses](#full-ip-addresses) are on. An account is named, by its code, only when the directory
  itself chose it for the attempt.
- The kind of network is `this-computer`, `office`, `cloudflare`, `public` or `unknown`. Someone in the office can claim
  `cloudflare`.
- A page left open in a browser that is signed out, or without a device pass, isn't an attempt and isn't counted.
- The rows wait in the Hub's memory, at most 4,096 of them. With the recorder stopped for longer, the newest are left out and
  show as a `shed` gap.
- What the Hub had counted when it stopped is lost. The next one records a `restarted` gap until its own start.
  It begins where something may be missing: with every message (at least one a minute) the Hub says up to when none of the
  attempts it still holds in memory is missing from the record. An attempt that was being counted when the Hub stopped is
  therefore always inside the gap.

## Room

Each class of event has its own room, so that what strangers and members cause never takes what administrators' events need
(`RECORDER_ROOM` in `store.ts`):

| Class | At most | Left out below this much free disk |
|---|---|---|
| `refused` | 2,000,000 rows, and an equal share of them for each day: 21,978 with 90 days. A flood can use that up in about four minutes; for the rest of that day there is only how many were refused, and from when to when | 2 GiB |
| `activity` | 16,000,000 rows | 1 GiB |
| `access` | 4,000,000 rows | 512 MiB |
| `admin` | no limit | never |

A row takes about 375 bytes. What is left out is one `shed` gap per class for as long as it lasts, with how many and from when
to when. Below 256 MiB free nothing is written at all, because the Hub's own database is usually on the same disk: the Hub gets
no answer, and its events wait.

`activity` and `access` last 90 days at five events a second for twelve hours a day. A Hub that is busier than that round the
clock fills `activity` sooner; then the newest are left out, as above, and `status().tight` says so from 80 % on.

An update's backup (`AGEND_UPDATE_TX=1`) leaves out `hub/audit/record.sqlite` and `people.sqlite`, so going back keeps the events
from after the update. The Hub's own database does go back: that is "A backup of the Hub's database was put back", below. A
backup of an earlier AgEnD may hold the two files; they aren't put back from there either. An AgEnD from before the recorder
leaves the record as it is and deletes nothing from it.

### Measured

On one core that the Hub and the recorder share, with a made-up workload (M-5867):

| What | Measured |
|---|---|
| 20.9 million events, 93 days | 7.9 GB, 375 bytes an event. With `refused`, `activity` and `access` full: about 8.3 GB, plus `admin`, which has no limit |
| Storing 128 events | p50 13 ms, p99 36 ms |
| One step of cleaning up | p99 46 ms |
| A normal page of a search | p95 7 ms; the slowest page 0.43 s |
| A search over 31 days that finds nothing | about 700 pages, over two minutes in all: it reads everything in that time |
| The Hub's answers at five events a second | no difference that could be told from the computer's own variation, which is about 5 % |
| From an event to the record | at most 1.2 s, also at 24 events a second for 30 minutes; none lost |
| The log beside the file | at most 9 MB |

Not measured: a disk that is really full, and a computer whose own clock was changed. Both were set inside the recorder or
the Hub instead.

`daysLeft` counts 530 bytes an event, so its warning comes early rather than late.

## How far the record is

`status()` says whether the recorder runs, what holds it up, when it last stored something, how many rows wait and since when,
and which classes are left out. The Hub's log has one line when any of that changes. The Audit log page says since when
and up to when the record goes, and when it isn't being updated.

| File | Whose | What |
|---|---|---|
| `hub/hub.sqlite` | the Hub | `hub_audit`, `hub_audit_pending` |
| `hub/audit/people.sqlite` | the Hub | which person a code stands for |
| `hub/audit/record.sqlite` | the recorder | events, positions, gaps |

All three are owner-only (0600, in 0700 folders). An AgEnD from before the recorder ignores the last two.

## How long events stay

At least 90 full days (UTC), counted from the day an event was stored in the record. A longer setting in the Hub counts here
too; a shorter one doesn't. **This applies while the audit recorder is on.** With it off, the Hub's own audit keeps to the Hub's
setting, as before.

- A shorter setting counts only for events stored from the next day on. A longer one counts for all that are there.
- The Hub asks once an hour. The recorder then deletes at most 500 rows in one commit, and new events go first. The file
  doesn't get smaller; the space is used again.
- **A wrong clock.** After a pause of more than 26 hours, or a step back of more than five minutes, nothing is deleted for a
  day. After that, at most two recorded days go in one day. A clock that jumps ahead by less than 26 hours isn't noticed: then
  events go up to that much too early.
  Smaller steps add up: whoever controls the computer's clock for days can make events go early. The recorder doesn't
  protect from that.
- What is deleted is overwritten in the file, and the log beside it is emptied after the last step.
- Events go in the order they were stored. One that was stored while the clock was behind waits for those before it. One that
  was stored while the clock was ahead holds back what came after it until its own date has passed. In doubt, events stay longer.
- **Not recorded yet.** The Hub's own audit rows that the recorder doesn't have wait 30 days longer than the Hub's setting, and
  no longer. Questions, answers and files aren't kept longer because of it. After that the record shows them as `purged`.
- **Told to every administrator:** that events stay longer than the Hub's setting says, and that later events will stay for a
  shorter time. They are stored in `people.sqlite` until the administrator puts them away on the Audit log page.
- `status().daysLeft` says when the disk will be full, going by the last week; the log warns 14 days ahead. `status().tight`
  names the classes that have used 80 % of their room.
- `status().since` is the first time the record can speak for. Before it nothing is claimed.
- **People.** `people.sqlite` notes the day a person's code was last used. When every event from that day or
  before is gone, so is the line, also in a Hub where nothing new happens, and nobody can tell any more who it was. Somebody who comes back gets a new code.

### Turning it off again

**The start without the recorder deletes every stored full IP address** (`hub/audit/addresses-*`), because nothing would
delete them when their time is up. Set `AGEND_HUB_AUDIT_RECORDER=0` in `~/.agend/.env` and restart AgEnD. To go back in
steps, first take away `audit.export`, then `audit.view`, then switch the recorder off. The Audit log page then lists
every row that `hub_audit` still has, member activity included, without the events of `hub_audit_pending` and the
refused attempts. `record.sqlite` and `people.sqlite` stay as they are and nothing is deleted from them; the Hub's own
audit goes back to its setting. Switched on again, the recorder goes on where it was, deletes nothing for a day, and
records a gap for what the Hub has deleted meanwhile. An older AgEnD leaves a record of a newer version alone and runs
without one. After either file was put back from a backup, the same rules apply to what is in it.

## Reading the record

Only the recorder opens its file. The Hub asks it one question at a time over the same pipe (`find`, answered by `found`), in
turns with the batches, so neither waits for all of the other.

- **Who.** `POST /hub/v1/audit/record/search` needs a sign-in and the right to view the audit log (`audit.view`), checked for
  every page: before the question, when the answer comes back, and again before it leaves. What members do with agents and
  rooms is part of the record and needs no other right.
- **Noted first.** Each page is an `audit.search` event in the Hub's own audit, written before anything is looked up,
  not even whether the record knows a person asked about. When that fails, nothing is looked up. Its reason names the kinds of filter used (`action-person`, or `all`), never what for. An
  attempt without the right is noted once a minute for each person.
- **What can be asked.** A stretch of at most 31 days, and a class, action, result, person, target, Fleet or operation. There
  is no text search. The question travels in the body, so it is in no address and no web server's log.
- **Pages.** 50 events, newest first, as they were at the first page: later events don't move them. The mark for the next
  page is random, stays in the Hub's memory for ten minutes, and works only for the same person in the same sign-in.
- **Effort.** One question looks at up to 10,000 events and the Hub asks up to five in a row. A page can come back empty with
  a mark to go on; that isn't the end. Thirty pages a minute for each person, eight questions waiting at most.
- **What it covers.** Every answer says since when the record goes back, up to when everything has arrived, and which gaps
  touch the stretch. All pages of one list say how far it was when the first was asked for: what arrives later isn't in them. When it isn't known from when on something is missing, the gap counts for every earlier stretch too. "Nothing
  found" and "not all of it is there" are therefore never the same answer.
- **Names.** The Hub adds a person's name to the code when it still knows it. Asking about somebody the record has never heard
  of finds nothing and makes no code.

`GET /hub/v1/audit/record` says whether the recorder is on and how far it is. `GET /hub/v1/audit/record/notices` lists what an
administrator hasn't put away yet about how long events stay; `POST …/notices/<id>/seen` puts one away for that administrator.

### As a file

`POST /hub/v1/audit/record/export` makes a JSONL file of what a search would find (`src/hub/audit/export.ts`).

- **Who:** it takes both `audit.view` and `audit.export`. The second is off by default. It is not part of Hub administration, and
  neither the first administrator nor a Hub without roles has it. A role that names it gives it, and only a Hub administrator can
  give that role, not somebody who may assign roles and holds it. Each grant is in the audit like any other role change.
- **What:** codes, never names. The first line says what was asked, the last one how many rows, what is missing, how far the
  record was, and the SHA-256 of everything before it. A file without that last line is not complete.
- **Limits:** one export in the whole Hub, 100 MiB, 31 days, ten an hour per person. Over the size there is no file, not a
  shorter one. An export stops when the recorder is more than five minutes behind or the disk runs low.
- **Checked again** on every page and on every piece of a download: signed in, both rights. When one goes, the file goes. These
  checks don't count as use of the sign-in, so it goes idle as usual.
- **Noted before anything leaves:** `audit.export-requested`, `-completed`, `-downloaded` and `-cancelled` with the reason.
- **Where:** `hub/audit/export/`, owner-only (0600). The file is deleted 15 minutes after it was asked for, when the Hub stops, and at
  the next start if the Hub was killed. It has no address that works without the sign-in that asked for it. A file that can't
  be deleted is tried again and logged. The Hub starts all the same, but makes no new export next to it.
- **Going back:** an AgEnD from before this can't read stored roles that name `audit.export`. There, every permission check that
  reads the roles fails, not only role changes. Take the permission out of every role before you go back.

### Full IP addresses

Off by default. The Hub host's owner turns it on in the Fleet's own Settings → Hub, as a confirmed change
(`PUT /api/settings/hub/audit-addresses`). Hub Administration can't. The card is only there while the recorder runs.

- **From what:** sign-ins and refused attempts, nothing else. A stolen session that is used from elsewhere shows no address.
- **Which:** `seen` is where the connection came from. `told` is what a tunnel in front of the Hub says it was forwarded for, and
  only when `seen` isn't a public address: whoever reaches the Hub from inside the network can claim any `told`. Of a refused
  attempt an IPv6 address counts as its /64.
- **Who sees them:** Hub administrators, checked on every page. Everybody else with `audit.view` sees that there is one. A file has
  them only when a Hub administrator asked for it, and is ended and deleted when the switch is turned. No agent, AI app, email
  or notice ever has one, and nothing of this feature writes one to a log or an error. (The Hub's own log names the sender of a
  malformed or failed web request, whatever this switch says; that is from before it.)
- **Limits:** four addresses beside one row of refused attempts, then only how many more. Known accounts and strangers have room for
  10,989 each a day, sign-ins for 21,978; after a burst of 1,000 it refills evenly. Beyond that the event stays, without an address.
- **Where:** `hub/audit/addresses-<id>.sqlite`, owner-only (0600), a new file each time it is turned on. Until an event is
  recorded its address is only in memory: after a restart of the Hub it has none.
- **How long:** as long as the event, at least 90 days. Turned off, none is shown from that moment, and the file is deleted before
  the answer. When that fails, it is tried every round and at the next start, and the card says so. A Hub that starts without
  the recorder deletes all of them. When none could be deleted for a day, because the recorder was down or the file couldn't be
  used, all of them go once one may be too old; that day starts over when the Hub restarts.
- **Updates:** the copy that an AgEnD update keeps for Go back has no addresses. Going back, also after a failed update, deletes
  them before anything else, so that they are gone also when it ends in manual recovery: the version it goes back to may not know
  the file and would keep it for good. While the Hub may still run, nothing is touched, and going back can be run again. If they
  can't be deleted, nothing is changed: the message names the file to remove by hand. The events stay. When it ends with nothing
  else changed, the newer version goes on with the switch as it was and an empty file; the card still says since when it is on.
- **The built-in recovery kit** has no SQLite and can't tell whether the Hub has ended. With Hub data it changes nothing, and the
  addresses stay until the installed command goes back. Whoever starts the earlier version by hand instead has to delete
  `hub/audit/addresses-*` themselves.
- **Off stays off:** `hub/audit/address-switch.json` says whether the switch is on, and isn't in that copy. The switch is on after a
  start only when this file says so too. So if somebody turned it off after the update, it is off after going back, and the audit
  notes again who did it and when. When a new file can't be written at turning off, the old one is deleted or emptied, which also
  means off. Should even that fail, or the file not be readable, going back puts the file right before anything moves, or stops and
  names it. When the switch's own database can't be read then, it is off, although nobody turned it off: the safe side. Turning on
  fails when the file can't be written.
- **Out of reach:** exported files that were downloaded, and backups or snapshots of the disk.
- **Noted:** `audit.addresses-on` and `audit.addresses-off`, with when, and from which session it was asked for: over the public link
  that session's label, otherwise only that it was on the Hub host. It isn't turned on when that can't be written; it is
  always turned off, and written as soon as it can be.

## When something goes wrong

| What | What happens |
|---|---|
| The recorder stops, is killed or hangs | The next one starts after a pause (1 s, up to 5 min) and says how far it came. Events wait in the Hub's database. |
| The Hub stops after the commit, before the answer | The position is ahead of the Hub's; the Hub goes on from there. Nothing is stored twice. |
| The record is busy or the disk is full | The same batch is sent again later. The Hub's own work goes on. |
| A backup of the Hub's database was put back | The row at the recorded position is missing or another one. A new generation starts at the first row and is marked `restored`. A row that the record has with the same number and the same in every field isn't stored again; one that differs, for example because the version that reads it says more, is in the record twice. |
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
