---
name: multi-channel
description: Setting up multiple platforms (Telegram + Discord) with proper general routing
roles: [general]
---

## Multi-Channel Setup

When using multiple platforms (e.g. Telegram + Discord), use `channels:` array instead of single `channel:`:

```yaml
channels:
  - id: discord
    type: discord
    mode: topic
    bot_token_env: AGEND_DISCORD_TOKEN
    group_id: "123456789"
    options:
      general_channel_id: "987654321"
  - id: telegram
    type: telegram
    mode: topic
    bot_token_env: AGEND_BOT_TOKEN
    group_id: "-1001234567890"
```

**Critical: each adapter needs its own general instance.**

```yaml
instances:
  general:
    working_directory: ~/.agend/general
    topic_id: "987654321"        # DC general channel
    general_topic: true
    channel_id: discord           # binds to discord adapter
  general-telegram:
    working_directory: ~/.agend/general-telegram
    topic_id: 1                   # TG general topic (thread_id 1)
    general_topic: true
    channel_id: telegram          # binds to telegram adapter
```

## Auto-Detection

On startup, AgEnD makes sure the primary connection (the first in `channels:`) has a General. If it is missing, AgEnD creates one with a warning log:
```
WARN: No general instance for adapter — auto-creating
```

It never creates one for another connection. Add that General yourself, with `channel_id`.

The `channel_id` field explicitly binds a general to an adapter. Without it, matching falls back to instance name containing the adapter id (e.g. `general-telegram` matches `telegram`).

## Common Mistakes

| Mistake | Symptom | Fix |
|---------|---------|-----|
| One general for two platforms | TG messages reply in DC | Add a second general with `channel_id` |
| `channels:` without unique `id` per entry | Adapter collision | Set `id: discord` / `id: telegram` |
| Using `channel:` (singular) for multi-platform | Second platform ignored | Switch to `channels:` array (`channel:` is deprecated; the validator warns when both are set) |

## Web chat

The dashboard's web chat is one more way in, not a `channels:` entry: its messages reach an instance as
`[user:…@web#…]` (`@web:v` once that person's account has authorized the browser: check its receipt
as the cross-instance-messaging skill says) and are answered with `reply` like any other. By default each is also copied to the
instance's own topic (`web.echo_to_channel: false` turns that off; a ClassicBot room follows it unless its own `web_echo` is set — `false` keeps that room off).

## Single → Multi Migration

1. Change `channel:` to `channels:` array, add `id` to existing entry
2. Add new platform entry with its own `id`
3. Add a general instance for the new platform with `channel_id: <new-adapter-id>`
4. Restart the whole process — connections are created when it starts: `agend restart` (`--yes` from a fleet session)
