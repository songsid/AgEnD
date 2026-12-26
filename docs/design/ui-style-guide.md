# AgEnD web UI style guide

[繁體中文](ui-style-guide.zh-TW.md)

This guide is for anyone who changes the web dashboard or the Hub pages, including external contributors. Every rule
here is already settled: it comes from a merged PR, a test, a recorded decision or, in rules 15 to 17, the way the merged
code already works, and each one says where it came from.
Reviewers check UI pull requests against it.

Before writing new markup or CSS, find the closest existing screen and copy what it does. A UI change should look as
if it had always been part of the product.

## How a rule is checked

Each rule says how it is checked:

- **CI** — a test or the UI gate fails the pull request.
- **Review** — no automated check; the reviewer looks for it in the diff and the screenshots.

The table at the end lists both.

## 1. Use the shared components

Use the existing shared components and classes. Don't add a one-off style for something that already exists
(decision 3536dae9). The PR body names the shared component or the existing section the change follows.

| Need | Use | File |
|---|---|---|
| Page title, scope and lead | `PageHead` | `src/ui/shared/page-head.js` (2.3.5 line) |
| A box of content | `.card` | `src/ui/shared/app.css` |
| A Settings group and its rows | `.s-group`, `.s-group-head`, `.s-row`, `.field`, `.grid2` | `app.css` |
| Buttons | `.btn`, `.btn-primary`, `.btn-danger`, `.btn-ghost`, `.btn-sm`, `.icon-btn` | `app.css` |
| A small status label | `.tag`, `.tag.warn` | `app.css` |
| Hint text / an error line | `.note` / `.err` | `app.css` |
| Loading, empty, failed | `Skeleton`, `Empty`, `ErrorState` | `src/ui/shared/ui-states.js` |
| A dialog / a confirmation | `Dialog` / `confirmDialog` | `ui-dialog.js` / `ui-confirm.js` |
| A short result message | `toast(text, ok)` | `ui-toast.js` |
| Icons | `Icon({ name, size })` | `ui-icons.js` |
| An info icon (ⓘ) with secondary detail | `InfoTip({ text, label })` | `src/ui/shared/info-tip.js` (rule 14) |

Do:

```js
html`<section class="card s-group"><div class="s-group-head"><h3>${t("x.title")}</h3></div>…</section>`
```

Don't:

```js
html`<section class="s-card">…</section>`   // no such style: it rendered unframed (#3320)
```

Checked by: **Review**.

## 2. One card frame within a Settings section

A top-level Settings card is a plain `.card`, which gives the shared background, `--r-md` corners and padding
(`app.css`). Don't give one card its own border, padding or radius: the cards in a section must look the same. Nothing
inside a card is wider than the card.

The two lines differ here. On the release line (2.3.5 and later), #3320 adds one frame for every Settings section
(`.s-section-layout`): a 1px `--border` border, `--r-md` corners, 24px inside (16px in the phone layout, rule 7), and
`max-width: 100%` on selects and inputs. Main doesn't have that layout (#3325 left it out), so don't copy that frame onto
main.

Two rules in `app.css` set this padding. `.p-settings .s-section-layout .card…` gives a Settings card its 24px. The shorter
`.s-section-layout .card`, which says 20px, is what the Hub's pages and an agent's own Settings page (`panel-details.js`) get,
because they use the same layout outside the dashboard's Settings: 20px inside, and 16px at 600 px and below.

Checked by: **CI** — the UI gate's `:frame` check, per section: the visible top-level cards of one section must share
the same padding, border and top-left radius. Cards inside a drawer, a disclosure, `details` or a dialog, and the
`.s-dev` editor and `.s-access-terminal` cards, are not compared. Frames are not compared across sections.

## 3. A coloured left edge is the straight bar

A coloured left edge (state, selection, a quote) is the straight 3px bar: add `.lbar` and set `--lbar-color`. Never put
a `border-left` accent on a box with rounded corners: the border curves into the corners (#2330, #2332, #2478/#2489).

Do:

```css
.my-row { --lbar-color: var(--ok); }          /* with class="… lbar" in the markup */
```

Don't:

```css
.my-row { border-left: 4px solid var(--ok); }  /* .s-row has border-radius: var(--r-md) */
```

Checked by: **CI** — `tests/web-left-bar-2330.test.ts` compares the stylesheet rules, and the UI gate's `:left-accent`
check measures what is drawn in every Settings section, which also catches a rounded class from another rule on the
same element (for example `.s-row` plus a new row class; #3367, #3408). **Review** for pages outside Settings.

## 4. Tokens for spacing, type, radius and colour, in light and dark

Take sizes and colours from `src/ui/shared/tokens.css`:

- spacing `--s-1` … `--s-8` (a 4px grid);
- type `--fs-xs` … `--fs-xl` with their `--lh-*`, weights `--fw-*`;
- corners `--r-sm`, `--r-md`, `--r-lg`, `--r-full`;
- colours by meaning: `--text`, `--text-2`, `--text-3`, `--surface`, `--surface-2`, `--border`, `--accent`, `--ok`,
  `--warn`, `--danger`, and the `-bg` / `-line` variants that exist (`--ok-bg`, `--warn-bg`, `--warn-line`,
  `--danger-bg`, `--danger-line`).

Dark is the default `:root`; light overrides the same names. A colour written as a token therefore works in both
themes; a hex value doesn't.

Do: `color: var(--text-3); padding: var(--s-3) var(--s-4);`

Don't: `color: #888; padding: 13px;`

**Disabled controls** (M-3842, M-5666). WCAG exempts disabled controls from contrast, but AgEnD keeps them readable: an off
button's text uses plain `--text-3` (at least 4.5:1 against the page, a card and `--surface-2`, in light and dark and every palette), and it reads as off by
its shape, not by fading: no accent or danger fill, muted text, a dashed edge (a ghost button keeps no edge; the chat's
round Send button is a quiet filled circle). It is one shared rule, `.btn:disabled` in `app.css`; don't dim a button with `opacity`, and don't restyle it per page.

**Outline button edge** (M-4819). An outline button's edge is `--border-strong` mixed 60% into the page
(`color-mix(in srgb, var(--border-strong) 60%, var(--bg))`), about 2:1 against the page in every theme and palette.
`--border` alone is for separating areas and is too faint for a control. An off button keeps the same edge colour, dashed. The edge stays about 2:1 on purpose,
not the 3:1 non-text target: that target is for a control identified by its edge alone, and an outline button is
identified by its label, which meets 4.5:1. The look was approved at 60% (Lumen for the Hub, AgEnD Art for the Fleet,
the leader, M-4819); don't raise it to the full `--border-strong` to "fix" the ratio.

Checked by: **CI**. `tests/web-tokens-1408.test.ts` checks the tokens themselves (light and dark define the same names,
text meets 4.5:1 and focus/borders 3:1). `tests/ui-css-literals-ratchet.test.ts` is a ratchet on their use: the literal
colours (`#hex`, `rgb()`, `rgba()`, `hsl()`) and px font sizes that older rules still have are listed in
`tests/ui-css-literals-allowlist.json`; a new one fails, including in a nested rule or written in capitals, and the list
only shrinks: a literal that is gone must come off it, and `UPDATE_CSS_LITERALS=1` lowers it but refuses to raise it.
The same check covers literal `px` values for margins, padding, gaps and corner radii, even
when a declaration also uses a token.

## 5. No inline styles

The pages run under a Content-Security-Policy with `style-src 'self'`. Don't write a `style=` attribute, `el({ style })`,
`setAttribute("style", …)`, a `<style>` element or a constructed stylesheet. Use a class; set a run-time size through
the CSSOM (`el.style.setProperty(...)`) (#1300).

Do: `` html`<button class="btn btn-primary">` ``

Don't: `` html`<div style=${"width:" + w + "px"}>` ``

Checked by: **CI** — `tests/web-csp-1300.test.ts`.

## 6. Loading, empty and failed states

- A first read shows `Skeleton` in the shape of what will appear. A refresh keeps the content already shown (#3294,
  #3295).
- Nothing to show is `Empty` with a hint of what to do next.
- A failed read is `ErrorState` with Retry, not an empty list.

Do: `` !data ? html`<${Skeleton} variant="rows" lines=${4} />` : … ``

Don't: a bare "Loading…" text, or a spinner that replaces content on every refresh.

Checked by: **CI** — `tests/skeleton-loading-3290.test.ts` for the shared states. **Review** for new pages.

## 7. Phone and desktop, no horizontal scroll

Every page works at a 390 px phone and a 1366 px desktop, in between (900–1366 px), and with long values (a long name,
a long option). Nothing scrolls sideways. The layout switches to phone at 899 px (`max-width: 899px`). On a phone or a
touch screen, inputs are at least 16px so iOS doesn't zoom, and every interactive control is at least the `--tap` size
(44px) in both directions; a checkbox or radio counts by its label.

A phone held sideways is wider than 899 px, so the phone query has a second half. Copy it whole; it is the most used query
in the stylesheets: `(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)`.

**The frame on a desktop.** The sidebar is 260px wide (`--sidebar-w`); a person can drag it between 200 and 480px or hide
it (`SIDEBAR_W` in `shell-core.js`, `.sb-collapsed`). The header row is 52px high (`--header-h`). A conversation is at most
768px wide (`--col`) unless the person turns on Full width, and a Settings page at most 1200px (`--settings-width`). The
values are in `tokens.css`.

**On a phone:**

- A dialog, and a drawer, is a sheet at the bottom of the screen with its own ×. Its buttons share the row, each at least
  44px high. `Dialog` does this (`ui-dialog.js`; `.dlg` in `app.css`).
- A row of tabs that doesn't fit stays on one line and scrolls sideways. The tabs keep their names, the current one is
  brought into view, and the last one can be reached (`AdminTabs` in `panel-hub.js`, `.hub-admin-tabs` in `hub-owner.css`).
  The Fleet page is an exception (M-3722): its eight tabs are icons, all visible, each at least 44px, with the current
  page's name in the header and each tab's name kept for screen readers (`.fleet-phone-tabs`).
- Nothing depends on hover. On a touch screen, a control that a mouse reveals is always shown or is in the ⋯ menu
  (`@media (hover: none)` in `app.css`: `.msg-tools`, `.inst-menu-more`).

A known inconsistency: some Settings rules from #3320 switch at `max-width: 600px` instead of 899 px. Don't copy the
600 px query into new CSS; unifying the two is a separate change.

Checked by: **CI** — on Settings, the UI gate's `:overflow` check (with every disclosure opened and a long option added),
and its `:tap` check at phone width, a ratchet: the controls that are smaller today are listed in
`scripts/manual/smoke/ui-gate-tap-allowlist.json`, and a new one fails, whether it is drawn at once or only shown when a
disclosure opens. Disabled controls don't count. The list only shrinks: the full gate (`GATE=full`) fails on an
allowance that no longer matches a small control. `tests/web-input-zoom-1611.test.ts` checks the
16px inputs. The Hub's own pages (sign-in, the welcome, a chat, the owner's agents, Administration and Group
permissions) have the same `:overflow` and `:tap` checks in the Hub gate, with their own list,
`scripts/manual/smoke/ui-gate-hub-tap-allowlist.json`; its `:overflow` check lets Administration's tab row scroll only while
its last tab can be reached. **Review** for the other pages, using the screenshots.

## 8. Every string in English and Traditional Chinese

Every visible string goes through the string tables (`register()` / `t()` in `src/ui/shared/app-i18n.js`, or the
page's own strings module) with both `en` and `zh-TW`. No English text written into a template, a toast or a
confirmation.

Do: `` html`<p class="note">${t("x.hint")}</p>` ``

Don't: `` html`<p class="note">Saved!</p>` ``

Checked by: **CI** — `tests/i18n-ui-literals-2390.test.ts` (literal English in templates, and en/zh-TW key parity).
**Review** for the zh-TW wording, which should read as natural Chinese.

## 9. Finish where you started, with as few clicks as possible

From decision 721ca0c3:

- **Same surface.** A flow offered in the web finishes in the web. Sending the person to Telegram, Discord or a
  terminal to finish is a bug, unless a security rule needs a second factor; then the page offers it in place (for
  example web TOTP confirmation) and explains any fallback in place.
- **No host commands.** The UI never tells the person to type a command on the host. When a confirmation can't happen
  in the page, point to General in Telegram or Discord.
- **Minimal clicks.** Don't add a confirmation dialog, an extra approval or a "press this to continue" step unless a
  recorded threat (decision 64a289a0) needs it, and then reuse a click the person already makes. The PR body says why
  any new click or confirmation is needed.

Checked by: **Review**. The PR body states which surfaces the flow supports.

## 10. Errors in plain words

An error says what happened and what the person can do, in their words: "The Hub can't be reached." with Retry, not
`ECONNREFUSED` or a status code. Keep server codes for logs. The user listed this among the house rules for this guide
(2026-11-08), and existing tests hold it for their surfaces: delivery notices never show a raw error
(`tests/delivery-notices-i18n.test.ts`), and a named-link test step that throws shows its closed failure, never a raw
error (#2907, `tests/named-link-test-2906.test.ts`).

Checked by: **CI** for those surfaces; **Review** elsewhere.

## 11. Agent and Fleet stay in English in Chinese text

The Traditional Chinese text keeps the product terms in English: **Agent** and **Fleet**, never 代理 or 艦隊. General
and Hub stay English too (decision 815bfe4a, the user's choice on 2026-11-08). Leave a space between the English term and
the Chinese around it, as the existing strings do. 反向代理 (a reverse proxy) is a different thing and stays Chinese.

Do: `"這個 Fleet 已關閉預覽"`, `"指令沒有送到 Agent"`

Don't: `"這個艦隊已關閉預覽"`, `"指令沒有送到代理"`

Checked by: **CI** — `tests/ui-zh-terms-815bfe4a.test.ts` scans every source file under `src/`.

## 12. Icons from the shared set, no emoji icons in Settings

Icons in Settings come from the shared line set: `Icon({ name, size })` in `src/ui/shared/ui-icons.js` (24px grid, 2px
stroke, `currentColor`). Don't use an emoji as an icon there; the Settings redesign retired them
(`docs/design/1408-app-shell.md`). An emoji that is the content itself (a person's message, a chosen persona emoji) is
not an icon.

Do: `` html`<${Icon} name="check" size=${16} />` ``

Don't: `` html`<span class="s-ico">⚙️</span>` ``

Checked by: **Review**.

## 13. The Hub's shell is the dashboard's

The Hub pages use the fleet dashboard's sidebar and page frame, so the two read as one product (cid-hub-shell-parity).
Build a Hub sidebar part from the dashboard's classes, never a Hub-only look:

| Part | Use |
|---|---|
| Brand | `.side-head .brand`: one line, "AgEnD Hub". The Hub's name is its `title` (tooltip), never a second line (#3426) |
| Places | `.side-nav > a.side-row` with an `Icon` and `span.grow`; the current page is `.active` |
| Search, New chat | `button.side-row.side-search` (with its `kbd.kbd-hint` shortcut), `button.side-row.side-new`, never a bordered pill |
| A count | `.nav-count`, only for something the Hub really counts. Notices has none: the Hub keeps no read state |
| The conversation list | `.view-roster.inst-nav > .side-section`, headed by `.inst-head > h2.side-label`; empty: one `p.side-empty` line, said once per screen (not in the sidebar when the page beside it already says it). A phone's chats home draws the same roster (`HubRoomList`), not a list of its own |
| The foot | `.side-foot`: `details.prefs-pop` (Settings: theme and language) and the session row. Its menu names the person (name and sign-in name) and holds Sign out — not the nav's rows again — and opens upward, inside the sidebar |
| A page | Named once: `PanelHeader` carries the title (its scope as `.s-scope` in the `sub` slot) and the tab's title is the same name; the page opens with its lead (`p.s-page-lead.hub-page-lead`), never a `PageHead` repeating the header. A sub-page with its own subject (an agent, Group permissions) puts `a.hub-crumb` above its `PageHead` |
| The page's frame | Cards in the page's column (`.col.hub-owner`); the page body is the only gutter (`.hub-page-body > .col` adds none) |
| Security notices | On the Notices page only, under its header — never pinned above other pages |
| A destructive action | `confirmDialog({ danger: true })`, as everywhere else (revoking a fleet). A reversible one (removing the Hub's name) asks nothing |

A new Hub place is a row in `HubSide` (`src/ui/panel-hub.js`). Another feature asks the sidebar's owner to add its row
(route, label, icon, who sees it) instead of adding markup there.

Don't: `` html`<a class="brand hub-brand">AgEnD Hub<span class="hub-brand-name"> · ${name}</span></a>` `` (two lines
on a phone), `` html`<button class="btn hub-new">New chat</button>` `` in the sidebar.

Checked by: **CI** — the Hub shell gate (`scripts/manual/smoke/smoke-hub-shell-gate.mts`): the brand is one line,
every nav row has one height and one icon inset, exactly one row is current, Search and New chat are side-rows, no
count on Notices, the list's empty state is one line, the foot sits at the bottom, the session menu and Settings open
on the screen and inside the sidebar, one card frame per Hub page, the notices card in the page's column and on the
Notices page only, one title per page and the tab named the same, one gutter, a phone's chats home drawing the sidebar's
roster, a signed-out page showing the sign-in alone, and the page asking the Hub for nothing but its own files.
`tests/hub-shell-parity.test.ts` checks the same markup in a mini DOM.

## 14. Info icons: secondary detail only, one shared component

An info icon (ⓘ) holds detail a person may want but doesn't need: what a field is for, what a choice leaves out, where
something it creates is kept, the longer explanation behind a short line. Never put these in one: information the person
needs before acting (a limit, a deadline, a cost), a warning, an error, or an action. Those stay visible.

- Use the shared `InfoTip({ text, label })` from `src/ui/shared/info-tip.js` (Settings' `InfoTip` wraps it). Don't build
  another tooltip, and never a hover-only one: it is a button that opens on hover, keyboard focus or tap, stays open on a
  tap, and closes on Esc, a click elsewhere or a scroll. On a touch screen its target is 44px. Its words are its
  description for a screen reader.
- Place it right after the words it explains: a field's label, a checkbox's label, a short line.
- `label` names what it explains ("About Keep connection alive"). `text` is one or two sentences in plain words.
- Inside something that is itself a button (a row that opens a card), don't nest another button: draw the ⓘ only, and put
  its words in that button's name; the card it opens has the real info icon.

Do: `` html`${t("x.short")} <${InfoTip} text=${t("x.more")} label=${t("x.aboutLabel")} />` ``

Don't: `` html`<span role="img" aria-label=${words} onMouseEnter=${show}>ⓘ</span>` `` (hover-only: no keyboard, no tap)

Checked by: **CI**: `tests/info-tip-m3443.test.ts` (the component, and no hover-only mark in `src/ui`), the UI gate's
`:tap` check at phone width. **Review** for what goes in one.

## 15. One main button, and dangerous actions set apart

- **One main button.** A dialog, a card or a form shows at most one `.btn-primary`: what most people came to do. The other
  buttons are `.btn` or `.btn-ghost`. `confirmDialog` (`ui-confirm.js`) already works this way.
- **A dangerous action in a list** is the last item of the row's ⋯ menu, in red: `Menu` with `danger: true`
  (`ui-menu.js`). Examples: deleting an agent (`panel-settings.js`) or a team (`panel-fleet.js`), revoking a connected Fleet
  (`hub-admin-manage.js`). A risky action that can be undone, such as stopping an agent, is in the same menu above it, not
  in red, with a line that says what it does (`hint`) and a divider below (#6026).
  Some older rows still show a red button, such as signed-in devices (`settings-devices.js`); don't copy them.
- **On the thing's own page or dialog** it is a visible `.btn-danger`, apart from the main button (`hub-room-settings.js`).
- **What can't be undone asks first**, with `confirmDialog({ danger: true })`. The title says what happens to what, and the
  button says the action ("Revoke"), not "OK" (`settings-muse-door.js`). What can be undone doesn't ask (rules 9 and 13).
- **A result.** `toast()` is gone after 4 seconds, 12 with `detail: true` (`ui-toast.js`). Use it for a short result: it was
  saved, or a one-click action failed. What the person has to read again or act on stays beside the action: a form's error
  in `.err`, a failed read as `ErrorState` (rule 6).
- **Advanced options** are in a closed `details.s-ui-disclosure` (`settings-hub-member-address.js`). Offer choices, not a
  syntax to type: the periods of a quota notice are checkboxes (`settings-quota-notice.js`). The schedule form still asks
  for a cron expression and shows it in words below (`panel-fleet.js`); don't add another field like it.

Checked by: **Review**.

## 16. Titles, status and long names

- **Title.** A page is named once on screen, and the browser tab has the same name, set with `setTitle()` (`shell-core.js`).
  A page about one agent gives the agent and the page: "Ada · Log" (`panel-log.js`, `panel-details.js`). View gives only the
  agent's name today (`panel-view.js`). Rule 13 has the Hub's version.
- **Status is never colour alone.** Put the word beside the dot (`.s-agent-status` in `panel-settings.js`). Where there is no
  room, the dot has the word as its accessible name and its tooltip (`InstanceAvatar` and `InstanceStatusDot` in
  `instance-nav.js`).
- **A long name** that is cut has its full text in `title`. When only the end tells two names apart, keep the end: when
  the compact agent list shows ids on a desktop, an id's last four characters always stay (`.inst-id-end`). On a phone, the title of a one-to-one Hub
  chat takes up to two lines (`.hub-chat-title` in `hub-chat.css`).
- **A compact list** drops decoration, not identity or state: a row keeps the status dot, the name, the last reply's time and
  the context share, and leaves out the picture (`instance-nav.js`).

Checked by: **CI** for the Hub: `tests/hub-shell-parity.test.ts` (one title, and the tab named the same) and
`tests/hub-text-wrap-m5666.test.ts` (how the Hub's page texts wrap). **Review** elsewhere.

## 17. Keyboard, focus and motion

- **Focus is visible.** Every control gets the shared 2px `--focus` ring from `:focus-visible` (`app.css`). Don't remove it
  without drawing another.
- **Dialogs and menus.** `Dialog` keeps the focus inside, closes on Esc and gives the focus back to what opened it
  (`ui-dialog.js`). `Menu` moves with the arrow keys, and Esc returns to its button (`ui-menu.js`). Don't build your own.
- **Landmarks.** The sidebar's links are in a `nav` and the page is `main`. The current item in a list of pages or tabs has
  `aria-current="page"` (`docs/design/1408-app-shell.md` §7; `AdminTabs` in `panel-hub.js`).
- **Motion** takes its time from `--t-fast`, `--t-med` and the chat's `--t-*` tokens, which become 0 when the system asks for
  reduced motion (`tokens.css`). An `animation`, or a time written as a number, needs its own
  `@media (prefers-reduced-motion: reduce)` rule, as `.dlg-drawer` has. Motion made in a script asks `matchMedia` first.
  Agents' effects are the exception: by the user's choice they follow a switch on each device (`fx-motion.js`, #2117).

Checked by: **CI**: `tests/web-tokens-1408.test.ts` (the focus colour's contrast, and the times that become 0). **Review** for
the rest.

## Evidence in the pull request

A PR that adds or changes UI includes (decision 3536dae9):

- screenshots before and after: desktop and phone, light and dark, English and Traditional Chinese;
- the shared component or existing section it follows;
- for a new flow, the surfaces it supports and why any added click or confirmation is needed.

## What CI checks and what review checks

| Rule | CI | Review |
|---|---|---|
| 1. Shared components | — | yes |
| 2. One card frame per Settings section | UI gate `:frame` (within a section) | across sections, other pages |
| 3. Straight left bar | `web-left-bar-2330`, UI gate `:left-accent` (Settings) | pages outside Settings |
| 4. Tokens, light and dark | `web-tokens-1408` (token set, contrast), `ui-css-literals-ratchet` (no new literal colours or px values for font sizes, margins, padding, gaps or corner radii), `disabled-contrast-m3842` (an off button ≥ 3:1, no opacity) | — |
| 5. No inline styles | `web-csp-1300` | — |
| 6. Loading / empty / failed | `skeleton-loading-3290` | new pages |
| 7. Phone and desktop | UI gate `:overflow` and `:tap` (Settings, Hub pages), `web-input-zoom-1611` | other pages |
| 8. EN and zh-TW | `i18n-ui-literals-2390` | wording |
| 9. Same surface, minimal clicks | — | yes |
| 10. Plain-words errors | `delivery-notices-i18n`, `named-link-test-2906` (their surfaces) | elsewhere |
| 11. Agent / Fleet in zh-TW | `ui-zh-terms-815bfe4a` | — |
| 12. Shared icons, no emoji icons (Settings) | — | yes |
| Button sizes (Settings, Hub pages) | UI gate `:buttons` (one height per button class combination) | — |
| No page errors or CSP reports (Settings, Hub pages) | UI gate `:no-errors` | — |
| 13. The Hub's shell is the dashboard's | Hub shell gate, `hub-shell-parity` | new Hub places |
| 14. Info icons: secondary detail, one component | `info-tip-m3443` (the component, no hover-only mark), UI gate `:tap` | what goes in one |
| 15. One main button, dangerous actions set apart | — | yes |
| 16. Titles, status and long names | `hub-shell-parity`, `hub-text-wrap-m5666` (Hub pages) | other pages |
| 17. Keyboard, focus and motion | `web-tokens-1408` (focus contrast, times that become 0) | the rest |

The UI gate is `scripts/manual/smoke/smoke-settings-ui-gate.mts`, run by the `ui-gate` job in
`.github/workflows/ci.yml` on every Settings section at `desk-light-en` and `phone-dark-zh-TW`, plus a 1024 px desktop
width. The same job runs the Hub gate, `scripts/manual/smoke/smoke-hub-ui-gate.mts`, on a real Hub web listener (a
scratch database and directory) at the same cases; it also fails when a page shows a failed read instead of its content.
Then the Hub shell gate, `scripts/manual/smoke/smoke-hub-shell-gate.mts`, checks rule 13 on the same listener
(`GATE=full` runs the whole matrix locally).
