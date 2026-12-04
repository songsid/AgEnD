---
section: Fixed
---
- **`/update` in General:** when the update card is already there and current, `/update` (Discord or Telegram) no longer posts a second card. It answers with a line pointing at the card: on Telegram, a reply to it; on Discord, a link to it. Before, it posted a new card and marked the first one "posted again", so General showed two. If the card was deleted in the chat app, or now says something out of date (such as an old picked time), `/update` posts a fresh card instead.
