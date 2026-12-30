---
title: Getting Started
description: Install AgEnD, connect a bot, and run your first agent from your phone.
---

AgEnD runs your AI coding agents as a system service and puts them in your Telegram or Discord. One bot, one agent per project, all reachable from your phone.

[Run an agent on Windows](../windows-runtime/)

## Requirements

- Node.js and npm. On macOS (11 or newer) and on Linux with glibc 2.28 or newer (x64 or arm64), AgEnD installs its own Node 22 and runs on it, whatever Node runs npm. Elsewhere it needs Node 22.14+, 23.6+ or 24+.
- tmux: bundled with AgEnD, nothing to install
- To chat from Telegram or Discord: a Telegram bot token from [@BotFather](https://t.me/BotFather), or a Discord bot token. Without a bot, the fleet runs from the web dashboard alone: see the [Web Guide](/AgEnD/docs/web-guide/).
- At least one AI coding CLI, installed and logged in — see [Backends](#install-a-backend)

macOS and Linux are supported. musl Linux such as Alpine, and Linux hosts without systemd, are not: AgEnD may install there, but it is not tested or promised to work. Native Windows support is experimental: you can use the AgEnD computer's Windows CLIs and paired Windows PCs (see **Settings → Runtime**). Otherwise run AgEnD inside WSL, which the [Windows installation guide](/AgEnD/install-windows/) sets up for you.

## Install

```bash
curl -fsSL https://songsid.github.io/AgEnD/install.sh | bash
```

This installs Node.js 22 through nvm if you have no Node or one that is too old, installs tmux, installs `agend`, then tells you to run `agend quickstart`. When the script runs in an interactive terminal rather than through a pipe, it offers to start it right away.

On Windows, run this in PowerShell instead. It sets up WSL 2 and Ubuntu, then installs your AI backend and AgEnD inside it and connects your bot. It asks once for Administrator approval, and after the restart WSL may need, running the same line again resumes it. See the [Windows installation guide](/AgEnD/install-windows/).

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://songsid.github.io/AgEnD/install.ps1 | iex"
```

For a fresh Windows beta install, run `$env:AGEND_VERSION = 'beta'` in the same PowerShell window before the one-liner above. You can also choose `latest` or an exact version such as `2.4.0`. Unset uses latest; elevation and reboot resume preserve the choice. For an existing installation, use `agend update --beta`.

Already have Node:

```bash
npm install -g --allow-scripts=@songsid/agend @songsid/agend
```

`--allow-scripts=@songsid/agend` lets npm 12 run AgEnD's install step, which checks its bundled Node; npm 12 skips a package's install scripts unless they are allowed, and AgEnD then won't start. Older npm accepts the flag and runs the step either way.

On WSL, the installer avoids the Windows `node.exe` on your PATH. If commands still resolve to Windows binaries, add this to `/etc/wsl.conf`. It applies the next time this Linux starts; to restart only this one, run `wsl --terminate <distro>` in PowerShell (AgEnD in it stops too: run `agend start` once you are back in):

```ini
[interop]
appendWindowsPath=false
```

## Install a backend

AgEnD drives a CLI you already use. Install one and log in before running setup.

| Backend | Install | Log in with |
|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude` |
| OpenAI Codex | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex` |
| Kiro CLI | `curl -fsSL https://cli.kiro.dev/install \| bash` | `kiro-cli login` |
| Antigravity CLI | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy` |
| Grok Build | `curl -fsSL https://x.ai/cli/install.sh \| bash` | `grok` |
| Meta Muse Code | `mkdir -p "$HOME/.local/bin" && curl -fsSL https://api.meta.ai/muse-launcher.sh -o "$HOME/.local/bin/muse" && chmod +x "$HOME/.local/bin/muse" && MUSE_LAUNCHER_INSTALL=1 "$HOME/.local/bin/muse"` | `muse login` |
| OpenCode (1.x) | `curl -fsSL https://opencode.ai/install \| bash` | `opencode` |
| OpenCode 2 | Settings → **AI accounts & keys** or `/login opencode2` (`~/.opencode/agend-v2`) | Configure provider in OpenCode 2 |

Check the one you picked before going further:

```bash
agend backend doctor claude-code
```

Once the fleet is running you can also do this from chat: `/login` in General installs a missing CLI and signs it in (Claude Code, Codex, Kiro CLI, Grok), so you don't need SSH. OpenCode (1.x), OpenCode 2 and Muse are install-only there; Antigravity accounts connect in **Settings → AI accounts & keys → Accounts**.

## Set up

```bash
agend quickstart
```

It first asks how you will use AgEnD:

- **1. Web only** (the default — press Enter): no bot and no token. It sets up your AI coding CLI, your first agent (a name, and its own workspace or a folder you give) and where your projects live, writes a fleet with no chat connection, and ends by showing the sign-in code from `agend web --code` (or the address and that command) for the web dashboard. Everything else — more agents, schedules, Settings — is done there, and a Telegram or Discord bot can be added later in Settings. Setup then asks your first agent for one short sentence, and says it's complete only once the agent has answered.
- **2. With a Discord or Telegram bot**: the four steps below.

With a bot, it runs in four steps:

1. It finds the AI coding CLI you have, and asks which one if there are several.
2. It asks for Telegram, Discord, or both. Discord is built in, so there is nothing extra to install.
3. It checks your bot token. On Telegram it then finds your group and your user ID once you send `/start` in the group. On Discord it lists the servers the bot is in, or asks for the server ID if it is in none. It waits up to 30 seconds for your message in that server or a DM to the bot, then asks you to confirm the displayed username and ID. If detection fails or you decline, enter a required 17–20-digit user ID manually. It also asks for the General channel ID (Developer Mode → Copy ID), and offers ClassicBot.
4. It asks where your projects live.

It writes `~/.agend/fleet.yaml`, with access locked to your user ID, and the bot token to `~/.agend/.env`. At the end it offers to install the fleet as a service and start it, then shows where the web dashboard is and asks your first agent for one short sentence. Setup is complete once it has answered. If you stop halfway, run `agend quickstart` again: it continues where you stopped and keeps your answers.

Step-by-step bot guides: [Telegram](/AgEnD/setup-telegram/), [Discord](/AgEnD/setup-discord/).

Run `agend quickstart` again later to add a second platform or a Discord persona bot to an existing config; for a second platform it also offers that platform its own General. To let more people use a bot, add them in the dashboard under Settings → Chat & connections → the bot → **Allowed users**. Adding someone there also lets them use fleet admin commands on that connection.

To set up from your phone instead of the terminal, see [`agend setup --tunnel`](/AgEnD/docs/cli/#web-dashboard). The setup page (`agend setup`) also offers **Web only (no bot)**: no token, the first agent only, and the web dashboard for everything else. On a Telegram or Discord bot, the first agent you set up with its working directory left empty is the fleet's General, answering in the chat's General topic or channel; with a directory, it is a worker in that project and the fleet adds its General itself.

## Start the fleet

If quickstart installed the service, the fleet is already running. Otherwise:

```bash
agend start
```

`agend start` starts the whole fleet. To start one instance, use `agend fleet start <name>`.

To keep it running across reboots, install it as a service:

```bash
agend install
```

## Send your first message

Send a message in the **General** topic (Telegram) or the General channel (Discord). General routes it to whichever agent should handle it, and can create new agents for your projects. Each agent then gets its own topic or thread.

ClassicBot attaches an agent to any other channel. On Discord, `/start` begins one there, `/chat <message>` talks to it, and `/stop` ends it. In a Telegram group, a ClassicBot admin starts one with `/start@YourBot`. When anyone else starts one in a new server, group or private chat that is not on ClassicBot's allow lists, General is asked for approval first.

## Open the web dashboard

The fleet also serves a dashboard at `http://localhost:19280/`. It has the same chats as your bot, a **Needs you** list of everything waiting on you, and Settings, where you can add a bot, an agent, or a token.

It signs in with a one-time code, never a link that carries a password. Get one either way:

```bash
agend web          # on the AgEnD computer: prints the code and opens the sign-in page
agend web --code   # only prints them
```

Or send `/web` in General (fleet admins). The bot sends you the link and the code privately, and can also offer a temporary public link for a phone that can't reach the AgEnD computer. A code works once, for 5 minutes. A sign-in on the dashboard reached directly lasts 48 hours by default; one through the public link lasts at most 8 hours (30 minutes idle) and ends when the link closes — longer with your own domain (`web.session.public_link`).

The dashboard listens only on `127.0.0.1`. To open it from a phone, and for sessions and signing out, see the [Web Guide](/AgEnD/docs/web-guide/).

After a new setup on the AgEnD computer, the dashboard shows **Finish setup** with three steps: **Prepare an AI tool** (or **Sign in to an AI tool**), **Create your first agent** and **Get the first answer** (**Ask now**). **Later** hides the card from chat, and you can finish it any time under **Settings → AI accounts & keys**. After the first answer, it turns into **Setup complete** with one-tap examples of what General can do until you press **Dismiss**.

If nothing answers, check the fleet first:

```bash
agend health
```

## Updating

Send `/update` in General or any web chat (fleet admins), or run this on the host. The dashboard also shows an **Update now** banner, with **Check for updates** under **Settings → Updates**.

```bash
agend update
```

It stays on the channel you installed from (a beta stays on beta), installs the new version, checks it, and restarts the fleet. With the default npm settings, an update with no network gives up within about a minute and changes nothing. Coming from 2.4.x, read [What's new in 2.5](/AgEnD/docs/whats-new/) first. Coming from 2.3.x, read [What's new in 2.4](/AgEnD/docs/whats-new-2-4/) first. Coming from 2.2.x, read [Upgrading from 2.2 to 2.3](https://github.com/songsid/AgEnD/blob/main/docs/upgrade-2.3.md) and [What's new in 2.3](/AgEnD/docs/whats-new-2-3/) first: it has a note for root and WSL-style hosts, where `agend update` needs `XDG_RUNTIME_DIR` set. Coming from 2.1, read [Upgrading from 2.1 to 2.2](https://github.com/songsid/AgEnD/blob/main/docs/upgrade-2.2.md) first. From 2.1.0–2.1.11, or on a host without AgEnD's built-in Node, follow its manual steps instead.

On Windows, the desktop shortcuts **AgEnD 儀表板** (the dashboard, its sign-in code filled in) and **AgEnD 重新啟動** (restart, after asking) come with the Windows installer. If you installed earlier, paste the [Windows one-liner](/AgEnD/install-windows/) again: it finds AgEnD already installed and only offers to add or update the shortcuts. Or, inside WSL, run `agend shortcuts`. After `agend update` in a WSL terminal without the shortcuts, one line says so, once; nothing is put on your desktop unless you run one of these. If `agend` itself stopped working (an update cut off half way: `agend: command not found`), the same one-liner repairs it in place, keeping your fleet's settings and data, and asks nothing about setup again.

If the machine stopped in the middle of an update (a power loss or a forced OS restart) and the service now fails to start (systemd `status=203/EXEC`, or 0-byte files under the npm global `@songsid/agend`): run `systemctl --user reset-failed com.agend.fleet`, then re-run the install command (or the installer alone: `npm exec --yes --package @songsid/agend@<version> -- agend-install`; a plain `npm install -g` can fail with `ENOTEMPTY` here). The installer first puts back an intact copy npm moved aside (`@songsid/.agend-…`), then installs and starts the service; if the fleet still isn't running, `agend restart`. Your settings and data are kept.

## Next steps

- [Web Guide](/AgEnD/docs/web-guide/) — sign in, use it from a phone, sign out
- [Features](/AgEnD/docs/features/) — what the fleet can do
- [CLI Reference](/AgEnD/docs/cli/) — every command
- [Configuration](/AgEnD/docs/configuration/) — the `fleet.yaml` reference
