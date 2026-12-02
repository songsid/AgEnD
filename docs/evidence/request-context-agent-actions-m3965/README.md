# Request-based approvals: a held agent's way out (M-3965)

These are real web-UI captures of Settings → Access & security, card **Request-based contact approvals**, before the first On.

## How the status was made

The status is the real server's own: `FleetManager.requestContextBlockers`, read through the real request-context controller, with five agents and a ClassicBot room still held:

- **Atlas Lead Agent** is replying. It clears by itself, so it gets no button.
- **Ember** is paused, and its process is asleep.
- **Flint** stopped unexpectedly: it is still supervised, but its process is gone.
- **Harbor** is idle. Its last conversation's end has been unconfirmed for ten minutes.
- **Drift** stopped, but its work on a connected computer goes on (a Windows owner record). No lifecycle action here ends that work, so it has no button.
- **Cove Room** is a ClassicBot room, listed only in `classicBot.yaml`, that stopped. Its one dashboard route is `/ui/restart`; Start, Stop and Wake would return 404 for it.

The inert web fixture served that status to the real web UI. Agent names are synthetic. Lifecycle and change ports refuse, so nothing is started, woken, stopped or restarted. Each confirm is opened and then dismissed, and the capture checks that a dismissed confirm makes no call.

## What the frames show

- `before/`: the base commit (92296ffcb, the release tip this change merges). Ember and Flint share one "Not running … Start it, or confirm you don't need it." line, with no action behind "confirm". Harbor sits in the "finish the current work" line, and there is no way out shown.
- `*-settings.png`: this change. Atlas stays in the shared line. Ember, Flint and Harbor each get their own row with their line and buttons:
  - Ember: **Wake** or **Stop**;
  - Flint: **Start** or **Stop**;
  - Harbor: **Restart**;
  - Drift: no button. It has its own line, which only says to wait: "Work on a connected computer: Drift (not running). Wait for it to finish, then check again." No restart ends that work, so the line offers none (Prism's round 3);
  - Cove Room: **Restart** only. Its line reads "Cove Room (a ClassicBot room) isn't running. Restart brings it back." (the leader's wording, 12/2).
  - Stop and Restart are red.
  - The buttons show the verb only (the user, 12/2). The agent's name is on its row and in each button's accessible name, for example "Wake Ember".
- `*-restart-confirm.png`: Restart asks first, naming the agent in the title, with a plain **Restart** button. The turn that may still be running is ended; the conversation is kept and nothing is resent.
- `*-stop-confirm.png`: Stop asks first. The agent stays stopped until someone starts it, and turning this on no longer waits for it.
- `*-room-confirm.png`: the room's Restart asks first. It starts again, and its conversation is kept.
- `*-withdrawn.png` (the whole window): Harbor's Restart confirm was open when a newer status arrived without Harbor (its end was confirmed). The status is handed to the page in the same place the regular status poll puts it. The card closed the confirm, posted nothing, and the toast says "Nothing was done: Harbor's status changed, and this is no longer offered." It is a detail toast, so the whole reason shows on a phone too; the frame is taken once its fade-in ends.
- `*-locked.png`: as 2.4.0 serves it. This version can't turn the switch on, so there is no list and there are no buttons (unchanged from M-3963).

## Coverage and checks

There are 8 cases: desktop 1366 and phone 390, light and dark, English and Traditional Chinese.

The capture checks:

- the server offers exactly these actions;
- each button is present, and there is none for the replying agent;
- the room has one button and its own line;
- Drift has no button, and its own line says to wait for the connected computer;
- a withdrawn confirm closes, says why and posts nothing;
- the withdrawn notice is shown whole, not cut off;
- nothing runs past the card or the window;
- the confirm wording;
- a dismissed confirm calls nothing;
- no page errors;
- no lifecycle or change port is called.

`receipt.json` records the source commit, a clean tree, each source file's sha256 and each picture's sha256. Reproduce with `scripts/manual/request-context-agent-actions-m3965/capture.mts`.
