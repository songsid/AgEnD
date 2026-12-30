# Upgrading from 2.1 to 2.2

[繁體中文](upgrade-2.2.zh-TW.md)

This page is what to do, in order. For the full list of changes, see the [CHANGELOG](CHANGELOG.md).

## 1. Before you upgrade

**Node.**
- On **Linux (glibc 2.28 or newer) and macOS 11 or newer, x64 or arm64**, AgEnD 2.2 and later include a private Node (`@songsid/agend-node-<os>-<cpu>`, installed with AgEnD) and use it regardless of the Node on your PATH. The current development pin is **22.23.4**; published releases keep their own pin. You do not need to upgrade Node yourself.
- **Anywhere else** (32-bit, other systems), AgEnD 2.2 needs Node **22.14 or newer** (or 23.6+, or 24+) on your PATH, and refuses to install on an older one.

**Not supported: musl Linux such as Alpine, and Linux hosts without systemd.** AgEnD may still install there (on a PATH Node 22.14+), but it is not tested and not promised to work.
> **If you run it there anyway**, two known problems have a workaround:
> - After updating from 2.1.x, the fleet does not restart and `agend start` refuses ("Failed to start the installed AgEnD service"), because the update left a systemd unit file on a host with no systemd. Remove it, then start: `rm ~/.config/systemd/user/com.agend.fleet.service && agend start`.
> - On Alpine, `agend update` stops with "this process's own start time cannot be read": BusyBox `ps` has no `lstart`. Install the full `ps` first: `apk add procps`.

**Upgrading from 2.1.12 on a built-in-Node platform (Linux glibc 2.28+, macOS 11+, x64 or arm64):**
- **While 2.2 is a prerelease:** run `agend update --beta` on the host. Plain `/update` stays on the stable channel and does not select the 2.2 beta.
- **Once 2.2.0 is published as `latest`:** send `/update` in General, or run `agend update` on the host.

A successful 2.1.12 update refreshes the service settings and restarts the fleet; a separate `agend install` is normally unnecessary. The old PATH Node need not be upgraded when the bundled runtime is installed successfully.

**Upgrading from 2.1.0–2.1.11:** use the [manual upgrade](#2-advanced-manual-upgrade) procedure below. On a platform without a bundled runtime, first install a qualifying PATH Node as described above, then use the manual procedure. These older updaters and incompatible-runtime cases are where "remove before install" fails most easily.

> **If `/update` or `agend update` fails:**
> 2.1's updater removes the installed AgEnD *before* installing the new one. If the install fails for any reason, nothing is left. The running fleet keeps going only until its next restart or login, after which the service cannot start. If AgEnD 2.2 rejected the install, its message includes recovery commands. For other failures (network, npm error), run these yourself — or see [section 7](#7-if-agend-update-from-21-already-failed) for the full recovery steps:
> ```sh
> npm install -g @songsid/agend@<2.2 version>
> agend install    # rewrites and starts the service; run even if the fleet still answers
> ```
> Run `agend install` even if the fleet is still answering — it is running from deleted files and will not survive a restart.

## 2. Advanced: manual upgrade

If `/update` is not available or you prefer a controlled step-by-step upgrade, follow this procedure. Most users can skip straight to [section 3](#3-what-changes-on-the-first-start-of-22) after the update completes.

`AGEND_HOME` below is your AgEnD data directory: `~/.agend` unless you set `AGEND_HOME`.

**2.1 Stop the fleet, and make sure it has exited.** Do this by hand, step by step; stop at any surprise.

1. **Note the fleet's PID before stopping it:**
   ```sh
   cat "${AGEND_HOME:-$HOME/.agend}/fleet.pid"
   ```
   - It prints a number: that is the fleet's PID; keep it.
   - `No such file or directory`: no fleet is running from this data directory. Check with `agend fleet status`, then go to 2.2.
   - Any other error (for example `Permission denied`), or anything that is not a number: **stop here** and find out why. An unreadable PID file is not proof that the fleet is gone.
2. **Stop it:**
   ```sh
   agend stop          # if you run AgEnD as a service (you ran `agend install`)
   agend fleet stop    # if you start it yourself with `agend fleet start`
   ```
   Either command can return before the fleet has exited: a busy fleet (Kiro instances finishing their turns) can take minutes. Its return alone does not mean "stopped".
3. **Check that this PID is gone**, using the number from step 1 (here `12345`):
   ```sh
   ps -p 12345 -o pid=; echo "exit: $?"
   ```
   - A line with `12345`: the fleet is still stopping. Wait a few seconds and run it again.
   - **No line, and `exit: 1`:** the process is gone. Only this result lets you go on.
   - An error message, or any other exit status: **do not take it as exited.** Stop here and find out why.
4. **A service must stay stopped** until step 2.4:
   - **Linux:** `systemctl --user is-active com.agend.fleet` must print `inactive` or `failed`.
   - **macOS:** `launchctl print gui/$(id -u)/com.agend.fleet` must either say it could not find the service, or show no `pid =` line.
   - If the command itself fails (for example it cannot reach the service manager), do not take that as stopped; stop here and find out why.
   - If the service is running again, it has a new PID. Go back to step 1 and do steps 1 to 4 again with that new PID.

**2.2 Back up** the data directory (fleet.yaml, .env and the SQLite stores). If you use Kiro, also copy each workspace's `.kiro/` directory.
```sh
cp -a "${AGEND_HOME:-$HOME/.agend}" "${AGEND_HOME:-$HOME/.agend}.bak-2.1"
```

**2.3 Install 2.2.** Until 2.2.0 is published, use `@beta` instead of `@2.2.0` in this command.
```sh
npm install -g @songsid/agend@2.2.0
```

**2.4 Start it again.**
- **As a service:** run `agend install`. It rewrites the service for the installed 2.2 runtime and starts it.
- **By hand:** run `agend fleet start` as you did before.

**2.5 Check** (section 4).

## 3. What changes on the first start of 2.2

**Once, on the first start:**
- **Kiro:** a resumed conversation keeps the agent it was saved under and gets AgEnD's server and instructions from the shared `.kiro` files. The in-session `/agent swap` from #906 is suspended (#1800), because an instance lost its AgEnD tools after it. An instance that was already switched gets the shared entries back at its next start; after restarting it, check that it calls `reply`. Once every fleet using a directory has upgraded, delete by hand only a `.kiro/steering/agend-<instance>.md` you can confirm AgEnD wrote before #906 for that same instance and directory. Such a file has no `<!-- agend-agent:… -->` first line and starts with the old `# AgEnD Fleet Context` header naming that instance and that working directory. Keep a tagged one, because a resumed conversation reads it. Leave alone any other file of that name.
  - Upgrading from before 2.1.11 also supports one-time Kiro conversation adoption (#1624), with shared-cwd and claim safeguards; see [adoption and beta.1 recovery](kiro-upgrade-recovery.md).
- **Web sign-in:** everyone signs in again. Old `?token=` links and bookmarks open the sign-in page. Send `/web` in General and press **💻 AgEnD computer: get a code**, or run `agend web --code` on the host, for a one-time code (8 characters, 5 minutes).
- **General got one message about web chat** (#1366), once per platform. Removed in #2783: upgrading now sends nothing.

**From now on (policies):**
- **Web sessions** last 48 h (48 h idle) on the AgEnD computer's dashboard by default, and 4 h (30 min idle) through the public link.
- **ClassicBot:** a `/start` from someone not on an allow list asks General for approval (#1418). An empty or omitted `allowed_users` / `allowed_groups` / `allowed_guilds` no longer means "open". Approve with General's buttons, or add explicit entries. Already-registered rooms keep working.
- **Sensitive changes in web Settings are proposals** (#1423). A General fleet admin confirms them in chat, or you run `agend settings confirm <id>` on the host. Pending proposals are lost on restart; submit again.
- **Stopping the fleet may take up to 5 minutes** (#1071), so busy Kiro instances can finish; starting it again takes its own time on top. `agend restart` refuses a service whose loaded stop timeout is shorter than 300 s; AgEnD's own unit is migrated, and a custom timeout you set is kept with a warning.

## 4. After upgrading: a quick check

```sh
agend --version          # 2.2.x
agend fleet status       # every instance running
agend health             # the fleet answers
```
Then:
- Sign in to the web dashboard (`/web` in General → a sign-in button, or `agend web --code`) and open an instance's chat.
- Send a message to one instance from your chat app and from the web; both should reach it.
- Open **Needs you** in the web sidebar: anything waiting for you (a sign-in, a confirmation) is listed there.
- Kiro users: check that each Kiro instance answers (calls `reply`) once after its start. One that was switched before #1800 should be restarted once.

## 5. Going back to 2.1.12

Do this only if you must. 2.1.12 does not enforce several 2.2 security policies (see below).

1. **Stop and confirm the fleet has exited**, exactly as in 2.1. Never run two versions on the same data directory at once.
2. **Back up the current state** (the data directory and each workspace's `.kiro/`). Your pre-upgrade backup does not hold what changed on 2.2, and 2.1.12 can rewrite some files.
3. **Install 2.1.12.** It has no bundled Node, so it needs Node 20 or newer on your PATH:
   ```sh
   npm install -g @songsid/agend@2.1.12
   ```
4. **Start it again.**
   - **As a service:** run `agend install`, which rewrites the service for 2.1.12 and starts it. This is required: the 2.2 service starts either AgEnD's bundled Node (removed when 2.1.12 replaces the package) or 2.2's launcher, which 2.1.12 does not have.
   - **By hand:** run `agend fleet start`.

**What you lose on 2.1.12** (see [Downgrade compatibility](downgrade-compatibility.md)):
- ClassicBot's empty allow lists are open again.
- Web Settings changes no longer need confirmation.
- `web.view_access: session` is not enforced, so `/view` is readable without sign-in.
- There is no public link and no Needs you.
- Kiro goes back to directory-wide `--resume`.

**Data.** The stores that were tested (the delivery outbox, scheduler, events, Needs you pointer, fleet.yaml and Kiro files, on Linux, data only, no running fleet) could be opened and written by 2.1.12 and then reopened by 2.2. That is not a guarantee for every platform or a running fleet. Pending sensitive-settings proposals do not carry over, and a 2.1.12 write can overwrite shared Kiro files, so keep the backup from step 2.

## 6. Common questions

**My fleet.yaml uses the old single `channel:` key. Is that a problem?**
It still works. 2.2 Settings saves it safely as a `channels:` list (#1056). On 2.1.x, do not save connections in Settings with a `channel:` file: convert it to a `channels:` list first.

**What is the "public link" in `/web`?**
A temporary HTTPS address (through cloudflared, installed on first use) to open the dashboard from another device.
- `/web` offers it by default, but a link is created only when an admin chooses it there, and it is delivered privately.
- `web.public_link.allow_public: false` removes the option and closes any link already open.
- `web.public_link.ttl_minutes` sets its fixed lifetime (default 120, from 1 to 480).
- `web.public_link.protocol` chooses how cloudflared connects: `http2` (the default), `quic` or `auto`.

Enter bot tokens and other secrets on the host's own dashboard, not through the public link.

**Discord server emoji show as broken images in Settings → Status emojis.**
Fixed in 2.2: the page now allows Discord's emoji images. Reload the page after upgrading.

**`/web` used to give me a link with a token. Now it gives a code?**
Yes. The link opens the sign-in page; type the code (one use, 5 minutes). `/web revoke` signs every browser out.

**Can I enter a bot token in the browser?**
Yes. In 2.2, Settings → Connections asks for the token, checks it with the platform and shows the bot's name before saving. It is stored in `~/.agend/.env` and never shown again. The change still needs confirmation (#1423).

## 7. If `agend update` from 2.1 already failed

Signs: `agend: command not found`, or the update ended with "Failed to update" (in chat: "❌ Update failed during download/install"), or AgEnD 2.2's install refusal said the previous AgEnD was already removed. Your data directory is untouched; only the program is gone. Put a version back:

```sh
npm install -g @songsid/agend@2.1.12   # or the 2.2 version, once your host can install it
agend install                          # rewrites and starts the service; needed even if the fleet still looks alive
```

Run `agend install` even if the old fleet is still answering. It is running from deleted files and will not come back after a restart or login until the service is rewritten.
