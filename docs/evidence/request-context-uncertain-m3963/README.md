# Request-based approvals: earlier unconfirmed results (M-3963)

These are real web-UI captures of Settings → Access & security, card **Request-based contact approvals**.

## How the status was made

The status is the real server's own:

- a scratch outbox was seeded with 59 synthetic earlier deliveries that ended `uncertain`, shaped like a long-running Fleet:
  - 22 agent-to-itself rows (own schedules and one self-send);
  - 2 from `agend-system`: AgEnD's own delivery-outcome notice, which no longer holds the On, and a task-board notice, which still does because it quotes another agent;
  - steers, sends, schedules aimed at another agent, and a broadcast;
- two agents are still held (one replying, one stopped);
- the status was read through the real request-context controller;
- the inert web fixture then served it to the real web UI.

Agent names are synthetic. Lifecycle and change ports refuse. Nothing is started.

## What the frames show

- `before/`: the base commit (9cb83e415), locked as 2.4.0 serves it. There is one line and one Acknowledge per message (59 of each), a busy line without reasons, and "The previous rules still apply."
- `*-locked.png`: this change, as 2.4.0 serves it. This version can't turn the switch on, so the card says only that, plus what it means. There is no list and no buttons.
- `*-settings.png`: the same status once a version can turn it on:
  - one neutral intro and **Acknowledge all (36)**;
  - one row per pair (count, newest end), newest first;
  - busy agents with what they're doing;
  - the explained "previous rules" line.
  - Self-sends and AgEnD's own operational notices no longer appear or hold the On. The task-board notice (`agend-system → Beacon`) still does.
  - Past 32 pairs, an "N more pairs" row (not in these frames, which have 12 pairs) is covered by the tests.
- `*-ack-all-confirm.png`: the confirm: AgEnD couldn't confirm these were received; acknowledging only records that you've seen them.
- `*-needs.png`: the Needs-you card after an attempt.

## Coverage and checks

There are 8 cases: desktop 1366 and phone 390, light and dark, English and Traditional Chinese.

The capture checks:

- one Acknowledge all;
- the confirm wording;
- no page errors;
- no lifecycle or change call;
- no line or button running past the card or the window at 12 widths, from 320 to 1920.

`receipt.json` records the checks and each PNG's hash. It also records the source commit: the capture refuses uncommitted `src/` or `scripts/` (`sourceClean`) and records the hash of each served or imported source file (`sourceFiles`).

Reproduce with `scripts/manual/request-context-uncertain-m3963/capture.mts`:

- set `REPO`, `OUT` and `PW_DIR` (`CHROME` is optional);
- for the before frames, point `REPO` at the base commit and add `BASE=1 EXPECT_OVERFLOW=1 STATES=locked MATRIX=quick`.
