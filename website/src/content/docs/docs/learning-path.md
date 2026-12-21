---
title: Learning path
description: A guided order for learning AgEnD, from your first install and agent to team Hub rooms, automation, and reference docs.
---

New to AgEnD and not sure where to start? Follow these six stages in order. Each stage builds on the one before it, links to the relevant pages, and ends with one small step to try on your own Fleet.

## Stage 1: Install and first agent

After this stage, you can install AgEnD, connect an AI coding CLI, start your first agent (with a Telegram or Discord bot, or web-only), and sign in to the web dashboard.

- [Getting Started](/AgEnD/docs/getting-started/) — requirements, one-line install, AI coding backends, `agend quickstart`, and starting the Fleet
- [Windows installation guide](/AgEnD/install-windows/) — PowerShell one-liner that sets up WSL 2, Ubuntu, your backend, and desktop shortcuts
- [Dashboard access and everyday work](/AgEnD/docs/dashboard-access/) — signing in with a one-time code or authenticator, phone access, and guest roles

**Try it:** Run `agend quickstart`, open the web dashboard with `agend web`, and send a first message to your agent (or to **General**).

## Stage 2: Everyday use

After this stage, you can chat comfortably from desktop or phone, review an agent's file changes, clear approvals and reminders in **Needs you**, and find any dashboard setting quickly.

- [Web Guide](/AgEnD/docs/web-guide/) — signing in, phone access, sessions, quick replies, and sub-topics
- [In a chat](/AgEnD/docs/web-guide/#in-a-chat) — **Focus** mode, switching CLIs, sending encrypted secrets, and reviewing **⋯ → Files & changes**
- [Needs you](/AgEnD/docs/web-guide/#needs-you) — handling approvals, delivery notices, quota alerts, and held commands in one list
- [Settings guide](/AgEnD/docs/settings-guide/) — every dashboard setting tab, built-in defaults, and who can change each control

**Try it:** Turn on **Focus** below the chat box, open **⋯ → Files & changes** on an active agent, and press `/` in **Settings** to search for a setting by name.

## Stage 3: More agents and accounts

After this stage, you can run multiple agents on different AI accounts or credential profiles, schedule AgEnD updates without interrupting work, and manage `fleet.yaml` directly.

- [Update the Fleet and manage AI accounts](/AgEnD/docs/fleet-operations/) — choosing when AgEnD updates (**Update now**, **Update when idle**, **Pick a time**) and checking which profile each agent uses
- [Connect Claude Code: login, setup token, or API key](/AgEnD/docs/claude-credentials/) — choosing between subscription login, a setup token, and an Anthropic API key, plus replacing or revoking credentials
- [Configuration](/AgEnD/docs/configuration/) — full `fleet.yaml`, credential profiles, and `classicBot.yaml` reference

**Try it:** Open **Settings → AI accounts & keys** to see each account's status, then filter the agent list by profile on the dashboard to see which agents use it. Fleet admins can also send `/status` in a Discord fleet topic or in Telegram General.

## Stage 4: Working as a team (preview)

AgEnD Hub is in preview and off by default. After this stage, you can connect your Fleet to an organization Hub, share selected agents with teammates, collaborate in Hub rooms, and control member permissions by Active Directory group.

- [Set up a Hub and connect a Fleet (preview)](/AgEnD/docs/hub-join/) — hosting a Hub with organization directory sign-in and pairing a Fleet
- [Share an agent with members (preview)](/AgEnD/docs/hub-sharing/) — turning on **Share** under **Settings → Hub → Shared agents**, granting timed access, and handling access requests
- [Hub rooms and 1:1 chats (preview)](/AgEnD/docs/hub-rooms/) — starting 1:1 agent chats and multi-person rooms, mentioning agents with `@`, and inviting agents
- [Hub Group Permissions (preview)](/AgEnD/docs/hub-group-permissions/) — deciding by Active Directory group who can chat with agents, share agents, or connect a Fleet

**Try it:** Once your Fleet is connected to a Hub, share one agent under **Settings → Hub → Shared agents**, grant one teammate 7-day access, and start a 1:1 chat in the Hub.

## Stage 5: Automation and assistants

After this stage, you can connect a personal assistant (such as Muse) to your Fleet, bring your own MCP AI app or a local Orca or herdr agent into Hub rooms (preview), and monitor your Fleet in the pixel **Office**.

- [Connect Muse to your AgEnD personal assistant](/AgEnD/docs/personal-assistant/) — on the AgEnD computer's own dashboard, creating a token under **Settings → Access & security → Personal assistant**, adding the `/mcp/fleet` connector in Muse, and running the two-way helper
- [Use your own AI app in Hub rooms (preview)](/AgEnD/docs/hub-ai-apps/) — connecting Claude Code, Codex, or another MCP app under **My agents → My AI apps**
- [Connect an Orca or herdr agent to a Hub room (preview)](/AgEnD/docs/hub-orca-bridge/) — bridging a dedicated local Orca or herdr agent into a Hub room with `@songsid/agendhub-bridge`
- [Office](/AgEnD/docs/office/) — viewing your Fleet as a pixel office under **Fleet → Org chart → Office**, choosing styles or skin packs, and sharing read-only views

**Try it:** Open **Fleet → Org chart → Office** to see your running agents. To connect an assistant, create its token on the AgEnD computer's own dashboard (**Settings → Access & security → Personal assistant**). Muse then reaches your Fleet through your fixed public hostname.

## Stage 6: Reference

Keep these pages handy when you need a specific command, configuration key, capability overview, or upgrade note.

- [CLI Reference](/AgEnD/docs/cli/) — every `agend` command grouped by service, Fleet, diagnostics, schedules, and secrets
- [Configuration](/AgEnD/docs/configuration/) — complete `fleet.yaml` and `classicBot.yaml` reference
- [Features](/AgEnD/docs/features/) — overview of what a running Fleet can do, from task boards to spending tracking
- [What's new in 2.5](/AgEnD/docs/whats-new/) — highlights, upgrade steps, and changes in the 2.5 release

**Try it:** Run `agend health` in your terminal and bookmark [CLI Reference](/AgEnD/docs/cli/) for day-to-day commands.
