# M-4032: Settings → Advanced → Version and update after a failed settings read

Real app over the owned web fixture (no Fleet or CLI starts, accounts, npm or external services). The fleet's config holds a pin, two pause windows and a 12-hour wait. The browser answers the **first** `GET /api/settings/fleet` with a 503 (what a busy or restarting server gives); later reads reach the real server.

| Step | What it shows |
|---|---|
| `m4032-<case>-1-read-failed.png` | The reason ("Couldn't read the update settings, so they can't be changed here right now.") and **Try again**. No windows, no Add, no pin, no Save. |
| `m4032-<case>-2-recovered.png` | After Try again: the two real windows, and Advanced open with the pin and 12 hours. |

Cases: desk and phone × light and dark × en and zh-TW (16 pictures). `receipt.json` has the checks (50/50), each picture's sha256 and the sha256 of the source files the pictures were taken from.

Run: `PW_DIR=<playwright-core> REPO=$PWD OUT=docs/evidence/update-settings-read-m4032 npx tsx scripts/manual/update-settings-read-m4032/web.mts`
