# AgEnD Roadmap

> Last updated: 2026-12-22 (2.5 beta)
> Short and user-facing: what shipped, what is next.

## Shipped (v1.x)

Everything through v1.12: multi-backend coding CLIs, Telegram + Discord
channels, fleet orchestration with cron and cost guard, ClassicBot channels,
web dashboard with live monitoring, quickstart, Mirror Topic, full zh-TW
documentation. Details are in the CHANGELOG release sections.

## Shipped (2.0.x–2.1.x)

- 2.0.x: cancel/delivery-status UX, Discord adapter in core, `/save`,
  `/dashboard`, `/settings`, Web View overhaul, same-channel multi-bot
  ClassicBot, quickstart service install.
- 2.1.0–2.1.3: `/model`, auto-pause/wake + warm cap, Grok backend, one-shot
  schedules, Settings page, `/usage`, `/effort`, live progress, MCP
  auto-restart.
- 2.1.4: `/login`, `/install-cli`, `/clear`, `/steer`, `/btw`, `/tips`,
  Codex custom providers, full zh-TW interface.
- 2.1.5–2.1.9: fail-closed hardening, tool-profile defaults, Codex resume
  flows, delivery-status emoji config, session-lock screens, delivery worker.
- 2.1.10: one-tap public `/login` links (AgEnD fetches cloudflared itself),
  `/install-cli` folded into `/login`, login hardening, paused-instance
  auto-wake, kiro engine pinning.
- 2.1.11: Codex capacity answered with keep-going nudge, update-channel
  pinning, cancel stops reply recovery, restart no-resend, capacity/stuck
  detection fixes, Discord slash table and auth door.
- 2.1.12: kiro 2.28 Classic-nudge handling, bot-to-bot visibility
  setting, gemini-cli removed, macOS memory alerts off, alpha release
  channel, reaction ownership fixes, docs overhaul. Short unique instance
  names ship in 2.1.12-beta.4.

## Shipped (2.2–2.5)

- 2.2: the web dashboard as the main place to work. Sign-in with one-time
  codes and sessions you can revoke, a chat-first page (Markdown, uploads,
  delivery ticks, Stop), health prompts mirrored between Telegram and the
  web, web messages echoed to the agent's channel topic, optional inline HTML
  previews and saved chat history. See the [2.2 notes](release-notes/2.2.0.md).
- 2.3: task board, global search, the Office view, replies and reactions in
  chat, your own domain for public links, and updates that roll back when the
  new version does not start. See [What's new in 2.3](whats-new-2.3.md).
- 2.4: the AgEnD Hub (experimental) for sharing agents in rooms, admin
  approval for contact between agents, a task board that wakes agents, a
  phone layout, updates as one card, Windows Runtime and AgEnD connectors.
  See [What's new in 2.4](whats-new-2.4.md).
- 2.5: sub-topics, quick replies, encrypted agent secrets, a Needs you that
  remembers what you've seen, each agent's CLI on screen, a faster Hub,
  external agents (Orca, herdr) in Hub rooms, and optional trial updates with
  Go back. See [What's new in 2.5](whats-new-2.5.md).

## Later (planned direction, subject to change)

- Diff view and review comments.
- Timeline and export.
- PR flow: from task to pull request.
- Slack channel and a plugin system.

No dates.

---

> **AgEnD is not another coding agent. It's the operations layer that makes
> coding agents work as a team.**
