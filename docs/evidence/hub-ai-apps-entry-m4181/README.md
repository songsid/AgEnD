# My AI apps entry (M-4181, PR #4855)

Every frame comes from source `956c2010` (the product source of this PR; the evidence commit adds only this folder), taken in one browser slot: one run for sheets 1, 2, 4 and 5, and a second pass for sheet 3 on its own scratch Hub, so its port differs. The pages are the real Hub web app, served by a scratch Hub over its own HTTPS on 127.0.0.1, in one headless Chromium. The scratch Hub has a member account, AI apps turned on by its administrator, and no apps connected. The run had no page errors. Desk frames are 1366 px wide and phone frames are 390 px.

| file | what it shows |
|---|---|
| `1-desk-sidebar.png` | Desk sidebar, light/dark × en/zh-TW: the Hub home (Chats active), then after clicking **My AI apps** (the only active row). |
| `2-phone-drawer.png` | Phone ☰ drawer, light/dark × en/zh-TW: before the tap (Chats active), and reopened on the page (My AI apps active). |
| `3-ai-apps-page-light.png`, `3-ai-apps-page-dark.png` | The My AI apps page, en and zh-TW: **Connect your app** with **Set it up by hand** open for Claude Code, then **Connected apps** (empty). The page title stays My AI apps. |
| `4-my-agents-empty-link.png` | The empty **My agents** card, light/dark × en/zh-TW: the My AI apps link on its own line, underlined. |
| `5-setup-copy-cards.png` | **Set it up by hand** for Claude Code and Codex, en and zh-TW. The text is identical to what **Copy setup prompt** put on the clipboard. |

DOM readings from the same run:

- Sidebar rows in every case: Chats · My agents · My AI apps · Notices · Search. After the click the URL is `/ui/hub?view=ai-apps`. On a phone the drawer closes on the tap (left 0 → −315).
- `?view=app-consent`: My AI apps is the active row.
- Empty My agents link: it opens `/ui/hub?view=ai-apps`. Its colour is rgb(10, 98, 194) on #f4f4f4 in light (5.4:1) and rgb(122, 183, 255) on #2f2f2f in dark (6.4:1), and it is underlined.
- Card headings: [Connect your app, Connected apps] and [連接你的 App, 已連接的 App]. The document title is "My AI apps · AgEnD" / "我的 AI App · AgEnD".
- Copied text, read back from the real clipboard, matches the manual box byte for byte in all four cases. Its label line is `Remote MCP configuration:` / `遠端 MCP 設定：`. The last line is `}` for Claude Code (`mcpServers.agend_hub` with `type` and `url`) and `url = "https://…/mcp"` for Codex (`[mcp_servers.agend_hub]`).
- Manual box fit: Claude Code has 13 rows, Codex 7, and `field-sizing: content` applies. scrollHeight equals clientHeight (292/292 and 148/148), so nothing scrolls.

In sheet 5 the en Claude Code card meets the 900 px viewport edge, so its lower border is cut off; the box and its closing `}` are whole, and sheet 3 shows the same box in full. The page in sheet 3 scrolls inside its panel. For that frame only, the viewport was grown to the panel's content height (1366 × 1108–1132) so both cards fit in one image.

Not covered: a Hub without AI apps is tested in `tests/hub-ai-apps-entry-m4181.test.ts` (bookmarks fall back to Chats), not captured. No live Hub, Fleet or directory is involved.
