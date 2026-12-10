# Test Room example: one office room

A small, complete Test Room scene for reproducing how a scene and its agents interact: casting, face-to-face and
phone dialogue, pats and gifts, a timed scene action with a report, and the scene save. It uses only pictures from
this repository (see [`assets/official/NOTICE.md`](assets/official/NOTICE.md)).

## Build and load it

Run these from the repository root. The build needs no network and no package beyond the repository's own
dependencies.

1. Install the dependencies once: `npm ci`.
2. Build the scene:

   ```bash
   node examples/test-room/build.mjs
   ```

   This writes three files to `examples/test-room/dist/` (ignored by git): `office-room.html` (the scene, everything
   inline), `office-room.manifest.json` (its declaration) and `office-room.settings.json` (the owner settings it needs).
3. Load it into a running fleet. Either:
   - **Script:** with `AGEND_HOME` set to the fleet, as for any `agend` command, run

     ```bash
     node examples/test-room/tools/install.mjs --origin http://127.0.0.1:19280
     ```

     Use the fleet's own port (`health_port`, default `19280`). Pass `--cli "node dist/cli.js"` to use this checkout's
     build instead of the `agend` on your `PATH`. The script signs in with a one-time code from `agend web --code`,
     creates the scene named **Test Room example**, sets its owner settings, and signs out. Only HTTP or HTTPS on
     `127.0.0.1`, `localhost` or `[::1]` is accepted. A scene with that name is replaced only if its HTML has this
     example's marker; otherwise rename or delete it first. If sign-out fails, the script reports it and exits
     non-zero; the session may remain signed in until it expires.
   - **By hand:** on the dashboard open **Fleet → Test Room**, and under **Upload a scene** give a name, choose
     `dist/office-room.html` as the scene file and `dist/office-room.manifest.json` as the manifest. Then, in that
     scene's settings, set what `dist/office-room.settings.json` lists ([Owner settings](#owner-settings) below names
     each switch).
4. Let agents join: an agent can enter the room when its **Test Room** switch is on (its settings on the dashboard,
   or `scene_access: true` on the instance in `fleet.yaml`).
5. Run the scene in **Fleet → Test Room**. The first time, it asks which agent plays each character.

## What it does

- One room (the built-in `cozy` office picture) with four characters: Sage, Maple, Pine and Birch.
- Casting: each character is played by an agent of the room, or by nobody (an NPC). One agent can play several
  characters. Casting can change at any time and is kept in the scene save. Who the player is talking to is in the
  scene state `talking_to`, so an agent playing several characters knows which one is speaking.
- Talk: face to face (the host's docked dialogue box, with the scene's own nameplate) and by phone (the phone dock).
- Pat and gift: a written line shows at once, then the agent playing the character is told through `interact`;
  the details are in the state `last_gesture`.
- Errand: an agent sends a character it plays out with the scene action `errand` (5 to 300 s, a `long` action).
  When it comes back, a "!" shows; the player asks for the report and the agent answers.
- The room fills any frame shape: the picture covers the frame, cropped at the edges, but never so far that a
  standing spot leaves the view (`content.room.safe`). A frame too narrow or too tall for that shows a blurred copy
  of the picture around the room. The close-up during a face-to-face dialogue is drawn whole above the frame's
  bottom edge.

There is no combat, quest, map or second room.

## Files

| File | What it is |
|---|---|
| `content.json` | The room, its spots, characters, written lines, gifts and places |
| `src/rules.mjs` | Pure rules: casting, the manifest, checking an agent's scene action, the scene state (no DOM) |
| `src/main.js` | Drawing, the camera that fits the room to the frame, and the messages to and from the host |
| `src/figure.js` | The pixel figure, ported from `src/ui/fleet-office-skin.js` |
| `shell.html`, `style.css` | The page around the canvas |
| `build.mjs` | Builds the single HTML file and its manifest and settings into `dist/` |
| `tools/install.mjs` | Uploads the scene to a running fleet and sets its owner settings |
| `test/` | Tests (below) |
| `assets/official/` | The one picture this example uses, copied unchanged from this repository, and its notice |

## Tests

From the repository root, after `npm ci`. None of them needs a running fleet; the browser tests use
`playwright-core` with its own Chromium, or the one `CHROME=<path>` names.

```bash
npx vitest run examples/test-room                    # rules, manifest and installer (mocked CLI and web API)
node examples/test-room/test/room.harness.mjs        # the built scene in a browser with a stand-in host
node examples/test-room/test/frames.harness.mjs      # eight frame shapes; add a folder to keep screenshots
```

`rules.test.mjs` and `install.test.mjs` are also part of the repository's `npm test`. The installer tests use no
network or child processes. The two browser harnesses run only when called.

`room.harness.mjs` checks every message the scene sends against the host's field lists, and every dialogue dock
against the host's own dock check (`src/ui/test-room-dialogue-protocol.js`).

## Owner settings

`dist/office-room.settings.json`, as the scene settings name them:

- **Scene actions** on, **Agent signals** on.
- **Private save limit (bytes)** 65536, **Scene state limit (bytes)** 8192.
- **Scene compatibility**, on: Extended startup information, Saved state under the save field, Live room member and
  state updates, Live scene visibility updates, Accept dialogue requests by member ID, Dock face-to-face dialogue
  inside the scene, Show phone conversations inside the scene, Notify the scene when a conversation opens, sends or
  closes, Return dialogue request results, Wait for scene action acknowledgments, Query the scene for current action
  state, Send scene activity cancellation, Allow array action parameters and state fields, Allow action durations
  from parameters.
- Off: Allow a scene to update its dialogue position, and Allow a scene to close its active phone conversation (with
  that on, the host's phone box has no close button of its own).
