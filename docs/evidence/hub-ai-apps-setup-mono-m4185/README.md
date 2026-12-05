# My AI apps: the setup box in the monospace font (M-4185)

`setup-box-mono.png` comes from one run at source `a6fe48be`. The pages are the real Hub web app, served by a scratch Hub over its own HTTPS on 127.0.0.1, in one headless Chromium on a 1366 px desk. The scratch Hub has a member account and AI apps turned on. The run had no page errors.

The sheet shows the **Set it up by hand** box, open, for Claude Code and Codex in light/dark × en/zh-TW.

DOM readings from the same run, in all eight cases:
- The box's computed font-family is the `--font-mono` stack (`"AgEnD Emoji", ui-monospace, SFMono-Regular, …`) at 15 px.
- scrollHeight equals clientHeight, so the whole text shows with nothing to scroll:

| app | en | zh-TW |
|---|---|---|
| Claude Code | 316 | 292 |
| Codex | 148 | 148 |

The en Claude Code box is one line taller than before (316 vs 292): the wider monospace text wraps the prompt one more line, and the box grows with it.

## Padding (Lumen)

`setup-box-padding.png` comes from source `e215a003` (one run, same scratch Hub setup, no page errors). It shows Claude Code in dark en and light zh-TW after the box gained `padding: var(--s-2)`. The computed padding is 8 px on every side. scrollHeight equals clientHeight (328 en, 304 zh-TW): the box grows by the padding, and nothing scrolls.
