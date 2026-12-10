# Interactive prompts on Web, Telegram and Discord: audit and one shared module (M-4328)

Status: audit and proposal. No product code changes with this document. Slices P1 to P4 shipped in 2.4.4-beta.10 and the
owner answered the three questions on 2026-12-10 (sections 6 and 7).
Code read: `release/2.3.5-alpha` at `e1c99403`. Line numbers are for that commit. `fm` means `src/fleet-manager.ts`.

## 1. Summary

A person who presses a button should always learn three things: what the card was, whether the press counted, and what
happens next. Today that depends on which of about forty prompts they pressed, and on which surface.

What the code shows:

- **There are eight separate implementations.** One shared mechanism (`armNonceButtons` / `consumeNonceCallback`, `fm:24290-24515`)
  serves about thirty prompt kinds. Beside it sit five `/model`-style menus, agent reply buttons and polls, Needs you, the
  web-authorization card, the adapters' approval prompt, and two Hub button services. Each has its own expiry, its own
  check of who may press, and its own words for "expired".
- **A finished card loses its content.** Expiry, a decision and a late press all replace the whole message with one
  sentence (`fm:24453-24461`, `fm:26910-26913`, `fm:25377-25395`). The card that read "Settings change awaiting
  confirmation: …" becomes only 「⌛ 此提示已逾時，無法再操作。」. Nobody can tell afterwards which card it was.
- **Some presses get no answer at all.** A press on an expired `/model`, `/effort`, `/backend` or ClassicBot `/start` menu
  (`fm:32982`, `fm:32638`, `fm:33845`, `fm:34107`, `fm:34219`), on a web-authorization card after a restart
  (`src/web-session-authorization.ts:224,246`), and any Telegram press queued while AgEnD was down
  (`src/channel/adapters/telegram.ts:626-629`).
- **The web is offered six kinds of prompt out of about thirty** (`WEB_MIRRORED_PROMPT_PREFIXES`, `fm:1309`). Some of the
  others have a web control of their own, some have none, and nothing on the web says "this is waiting in Discord".
- **Most open prompts live in memory.** A graceful stop collapses them within five seconds (`fm:26876`); a crash, or a
  stop that runs out of that budget, leaves buttons that look live and answer with the generic expired text.

The reported case (a settings-change card for a new Windows agent, visible in Discord only, and an older card that
answered 「此提示已逾時」) is these three together: the web is not offered that card on a fleet that has a chat platform
(section 3, D1), the card lives five minutes, and its end state erases what it asked (D2).

Section 2 is the inventory, section 3 the ranked defects, section 4 the proposed module, section 5 the migration order
and section 6 the PR-sized slices.

## 2. Inventory

Columns: **Life** is how long the buttons work. **Who** is who may press in chat. **Web** says whether the same decision
can be made on the web dashboard: *mirror* (the same card, through `POST /ui/prompt`), *own* (a separate web control),
*no* (none found), *by design* (deliberately elsewhere). **Late press** is what a press after the end produces.

Shared-mechanism defaults, unless a row says otherwise: a late press gets the toast
`buttons.stale_notice` ("⌛ This prompt has expired. Run the command again for a new one." / 「⌛ 此提示已逾時，請重新執行指令取得新的提示。」)
and the message text is replaced by `buttons.stale`; a press by the wrong person gets `buttons.admin_only`
("⛔ Only a Fleet admin can use this button."); a valid press gets an empty acknowledgement and the message is edited to
the outcome with its buttons removed.

### 2.1 Shared mechanism (`armNonceButtons`, `fm`)

| Prompt (callback prefix) | Posted where | Buttons | Life | Who | Web | Notes |
|---|---|---|---|---|---|---|
| Settings change confirm (`settings-confirm:`) `fm:7437-7485`, `fm:7765` | The General of the platform whose admins own the change | Confirm / Reject | 5 min (`settings-confirmation.ts:8`) | An admin of exactly that authority | *own*, in three narrow cases: the requester's own web-verified session ("Apply now"), the host page with an authenticator code, and for an agent's request only a web-only fleet's owner (Needs you, `fm:7223`) | End text "Settings confirmation is no longer pending." replaces the summary |
| Hub recommended version (`hub-update:`) `fm:3812-3870` | General | Update now | 7 days | Fleet admin | *own* (`/ui/update/start`) | |
| Update card (`update-card:`) `fm:3964-4159` | General, or where `/update` was typed | Update now / when idle / Tonight / Not now / Cancel | 7 days | Fleet admin | *own* (`/ui/update/answer`) | Shows "answered by {name}" |
| Update confirm (`update-now:`) `fm:4166-4247` | Same chat | Update now / Cancel | 15 min | Fleet admin | *own* | Cancel says the card "stays as it was"; it was already stripped and is posted again |
| Hub-requested update (`hub-fleet-update:`) `fm:4391-4424` | General | Update now / Cancel update | 24 h | Fleet admin | *own* | **Every valid press ends as "This update notice has expired…"** (`fm:4420`) |
| Office pack change (`office-pack:`) `fm:6432-6475` | General | Approve / Reject | the change's own deadline | Fleet admin | *own* (`/ui/office-pack-changes/<id>`) | Expired text ends in a dangling colon; outcome names a raw user id |
| Agent asks to update (`update-ask:`) `fm:7626-7683` | General | Confirm / Cancel | 15 min | Fleet admin | *own* | A missing General reports "the move cannot be confirmed" (Kiro wording) |
| Kiro move (`kiro-migrate:`) `fm:7591-7707` | General | Move it / Cancel | 10 min | Fleet admin | *no* | Card stays on "Moving…"; the result is a separate message |
| Kiro reconcile (`kiro-reconcile:`) `fm:7727-7762` | General | Move it / Cancel (reused labels) | 10 min | Fleet admin | *no* | Says "move" for a reconcile |
| Contact change proposal (`contact-change:`) `fm:9321-9577` | General on the target's connection | Confirm change / Cancel proposal | 5 min | The plan's own rule | *own* (contact permissions) | A refused presser is told "Only a Fleet admin", which is not the rule |
| Held contact request (`contact-ticket:`) `fm:9591-9805` | General on the target's connection | Approve once / Decline / Not now | up to 24 h (proposal 5 min) | Whoever may decide that ticket | *own* (Needs you) | Decided elsewhere: the card is deleted |
| Sharing policy offer (`hub-policy:`) `fm:9423-9554` | The agent's own chat | The agent's level titles | up to 24 h | Fleet admin with a human receipt | *mirror*, and Needs you | Text is hardcoded, not in `locale.ts`; "saved" does not say which level |
| `/web` menu and sign-in DM (`dashboard:`) `fm:15838-15995` | General or the DM | Get a code / Other device / Close public link, then confirm | 5 min | The person who typed `/web`, and a fleet admin | Close: *own*. Code and open link: *no* | Expiry replaces the whole DM with the generic expired text |
| Daily tip (`tip-dismiss:`, `tip-unlock:`) `fm:25470-25673` | General, or where `/tips` was typed | Got it / I don't understand; Show advanced tips | 24 h | Anyone; unlock: fleet admin | *no* | Late press keeps the text and posts a public notice |
| `/clear` confirm (`clear-confirm:`) `fm:25711`, `fm:26786` | Where it was typed | Confirm clear / Cancel | 15 s | Model admin of that channel | *own* (web `/clear`) | A refused clear says "This menu is out of date" |
| Clean exit / out of memory (`exit-restart:`, `oom-retry:`) `fm:26923-27047` | General (pointer in the agent's topic) | Restart / Ignore; Resume / Fresh session | 15 min | Fleet admin | *mirror* | OOM card expires as "Restart prompt expired" |
| CLI is asking something (`interactive-assist:`) `fm:27066-27236` | General | Ask General to help / I'll handle it | 15 min | Fleet admin | *mirror* | Offered even when the blocked agent is General |
| CLI dialog card (`card-answer:`) `fm:27281-27434` | The agent's own topic or room | The dialog's options, Skip, Back, Decline, Cancel | 12 h | Allowed users; admin for admin dialogs; anyone in a ClassicBot room | *mirror*, with a typed-answer box | A refused presser is told "Only a Fleet admin" |
| Sign-in (`login:`, `login-confirm:`, `login-token:`) `fm:27132`, `fm:29561-30044` | The agent's topic or where `/login` was typed | Connect account, provider, tunnel choice, Cancel, Resend token | 15 min | Fleet admin | *own* (`/ui/backend-login`) | Resend is meant for the requester only but any admin can use it up (`fm:30031`) |
| ClassicBot access request (`classic-approve:`) `fm:29634-29728` | General | Allow / Allow + admin / Ignore | 15 min | Fleet admin | *no* | On expiry the requester is not told |
| Agent looks stuck (`hang:`) `fm:30876-30955` | The agent's topic or room | Force restart / Keep waiting | 15 min | Fleet admin | *mirror*, and `/ui/restart` | |
| Retired kinds (`install-select:`, `install-login:`, `login-menu:`) `fm:24551` | old messages | — | — | — | — | Always the late-press treatment |

### 2.2 Other implementations

| Prompt | Source | Chat | Web | Life | Who | Late press |
|---|---|---|---|---|---|---|
| `/model` menu (`model-select:`) | `fm:32715-32998` | Telegram buttons, Discord select | *own* (chat `/model`, picker) | **60 s** | The opener, still an admin | **Nothing.** Telegram posts "⏰ Model selection expired." and leaves the keyboard; Discord says nothing |
| `/effort` menu (`effort-select:`) | `fm:32546-32656` | same | *own* | 60 s | same | Nothing |
| `/backend` menu (`backend-select:`) | `fm:33726-33872` | same | *own* | 60 s per step | same | Nothing (expiry itself edits the message) |
| ClassicBot `/start` (`classic-backend:`, `classic-mode:`) | `fm:34043-34252` | Telegram; Discord for mode | *no* | 60 s | The opener | Nothing; a wrong presser also hears nothing |
| Cancel on a working message (`cancel:`) | `fm:27523-27648`, `fm:28211` | Both | *own* (`/ui/cancel/:name`) | until idle, 24 h at most | Allowed users, admin, anyone in a ClassicBot room | Inside a 10 s cooldown: nothing |
| Agent reply buttons (`rb:`) | `src/reply-buttons.ts`, `src/reply-buttons-controller.ts` | Both | Same buttons in web chat (`/ui/reply-button`) | 24 h, **persisted** | Chat: whoever may message the agent there. Web: any session that can see the message | "This choice is closed — reply in text." / "Already answered." |
| Polls | `src/reply-polls.ts` | Both | Web chat | 10 s to 24 h, persisted | As reply buttons | "This poll is closed." |
| Needs you list (`needs-ack:`) | `src/needs-you-hub.ts`, `src/needs-you-live.ts` | One live message, renewed every 10 min | `panel-needs.js` | each button 15 min, memory | Fleet admin | "This list has been updated. Use the current one." (message not edited) |
| Web authorization card (`wauth:`) | `src/web-session-authorization.ts` | DM: Confirm / Not me | *by design*: status and countdown only | 5 min, memory | The account it was sent to | Timer: "⌛ This request for {device} expired." After a restart: **nothing** |
| Secret request (`sr:`, `srx:`) | adapters (`telegram.ts:577`, `discord.ts:797`) | Both | separate web flow | not audited | not audited | not audited |
| Tool approval (`approval:`) | `telegram.ts:1565`, `discord.ts:2149`, `message-bus.ts:50` | Both | *no* | 120 s | **anyone** | Nothing. **No caller in `src`**: only a test calls `requestApproval` |
| Hub answer buttons, one-to-one | `src/hub/buttons.ts` | — | Hub page | 24 h | The asker | "That didn't work. Try again." |
| Hub answer buttons, group room | `src/hub/rooms/buttons.ts`, `rooms/service.ts:1442` | — | Hub page | 24 h | The asker ("Only {name} can answer") | "That didn't work. Try again." |
| Hub invitations and owner requests | `src/hub/invitations.ts`, `hub-invitations.js` | — | Hub page | 7 days | The agent's owner | "This invitation is no longer open." |
| Hub join approval | `src/hub/join/service.ts:299` | — | Hub page | 10 min | The signed-in person | Server: "This connection request expired…". Page's own timeout: "could not be verified" |
| Web copy of mirrored prompts | `panel-chat.js:1340`, `chat-store.js:269-316` | — | Chat and Needs you | as the source, **not shown** | A full web session; some need a signed-in or verified admin | Card: "This prompt is no longer open". Toast: the server's English text |
| Pending settings change | `settings-confirm.js`, `app-shell.js:990` | the chat card above | Countdown, Withdraw, Apply now, code field | 5 min | see the first row | States the reason and offers "send again" |
| Web confirm dialog | `src/ui/shared/ui-confirm.js` | — | about 70 call sites | — | — | — |

Not found as interactive prompts: guest grants (an admin sets them in Settings → Guests; there is no approve card).

## 3. Defects, ranked

Rank is by what the person experiences: a press that does nothing first, then lost information, then wording.

### A. The press does nothing, or the action cannot be reached

| # | Defect | Evidence |
|---|---|---|
| D1 | An agent's settings request (creating or changing a Windows agent) is offered on the web only to a web-only fleet's owner. On a fleet with Discord or Telegram the chat card is the one place to decide it, for five minutes, and the web shows nothing about it | `fm:7042`, `fm:7223-7226`, `fm:7437-7485` |
| D3 | Five menus (`/model`, `/effort`, `/backend`, ClassicBot `/start` backend and mode) live 60 seconds and answer a late press with nothing. Three of them leave the keyboard in place | `fm:1196`, `fm:32982`, `fm:32638`, `fm:33845`, `fm:34107`, `fm:34219` |
| D4 | Web-authorization card after a restart: Confirm and Not me do nothing and say nothing. A confirmed session's authorization survives the restart, so "Not me" no longer signs it out from the card | `web-session-authorization.ts:224,246`; `authority/session-authorizations.ts:65-80` |
| D5 | Telegram presses made while AgEnD was down are acknowledged blank and dropped. Votes and choices on persisted, still-open buttons and polls are lost without a word | `telegram.ts:626-629` |
| D6 | Hub-requested update card: Update now and Cancel both end as "This update notice has expired…", and the start or cancel result is never shown | `fm:4420-4423` |
| D7 | "Ask General to help" is offered when the blocked agent is General, and always fails | `fm:27066-27089`, `fm:27196` |
| D8 | `/web` menu: a press can be consumed with no acknowledgement or edit when the link id is missing; notices sent after the claim are dropped because only the first acknowledgement counts; a failed button swap leaves dead buttons | `fm:15879-15891`, `fm:15820-15823` |
| D9 | Stale Cancel inside its 10-second cooldown: nothing | `fm:27533-27541` |
| D10 | Resend token: any fleet admin uses the button up and is refused, and the requester loses it | `fm:30031-30042` |
| D11 | A reply-button set whose final edit failed is marked settled and never retried; its buttons look live for good | `reply-buttons-controller.ts:263-270` |
| D12 | Tool approval prompt: no caller in `src`, no check of who presses, Discord buttons never end. Dead code that would be unsafe if wired | `message-bus.ts:50-72`, `telegram.ts:1614`, `discord.ts:2189-2218` |
| D13 | Needs you "Send back / Answer": a reply after 10 minutes or a restart is taken as an ordinary message, with no notice that it was not recorded | `needs-you-hub.ts:626-634` |

### B. The card no longer says what it was

| # | Defect | Evidence |
|---|---|---|
| D2 | Every end state replaces the whole message with one sentence: expiry, the outcome, and a late press. The generic late-press text names nothing | `fm:24453-24461`, `fm:25377-25395`, `fm:26910-26913` |
| D14 | Open prompts are held in memory (shared mechanism, menus, Needs you buttons, authorization cards). After a crash or a slow stop they look live | `fm:24317-24340`, `fm:26876`, `needs-you-hub.ts`, `web-session-authorization.ts:90-94` |
| D15 | The web copy of a prompt never shows when it ends; `expiresAt` is sent and ignored | `chat-store.js:269`, `panel-chat.js:1343-1347` |
| D16 | Web cards that ended while the page was away stay on screen as 「這個提示已經結束」 until reload | `chat-store.js:285,314` |
| D17 | Kiro move and reconcile cards stay on "Moving…" / "Reconciling…"; restart, resume and help-request results reach chat by an edit the web never receives | `fm:7703-7762`, `fm:27032-27047`, `fm:30939-30951` |
| D18 | When the `/web` sign-in DM's close buttons run out, the whole DM is replaced by the generic expired text, so it no longer says what it was or whether the link is still open. (Removing a spent code is right; that is the sign-in service's job, 4.6.) | `fm:15949`, `fm:26913` |
| D19 | Hub pages answer a late, duplicate, expired or not-yours press with "That didn't work. Try again." | `panel-hub.js:304-305`, `hub-button-actions.js:24` |

### C. Wording and feedback differ for the same situation

| # | Defect | Evidence |
|---|---|---|
| D20 | Ten different sentences for "expired", six for "not allowed", four for "it failed" (list in section 2 and the Hub audit) | `locale.ts`, `chat-strings.js`, `hub-strings.js` |
| D21 | "Only a Fleet admin can use this button" is shown where the rule is something else: the menu's opener, allowed users, a contact plan, a model admin | `fm:24502`, `fm:32998`, `fm:9566` |
| D22 | "Run the command again" is shown for cards no command produces (stuck agent, clean exit, sharing policy) | `locale.ts:1078`, `fm:24442-24448` |
| D23 | Web toasts show the server's English, or the fleet's language instead of the page's: "This prompt is no longer open", "This button belongs to another instance", "A vote needs a signed-in session", raw refusal codes such as `outside_sign_in` | `fm:25345-25374`, `reply-buttons-controller.ts:212-214`, `web-authorize.js:93,199` |
| D24 | Reused text that says the wrong thing: reconcile says "move"; update-ask says "the move cannot be confirmed"; the OOM card expires as a "restart prompt"; office-pack expiry ends in a colon; "Not updated. The update card stays as it was." | `fm:7729-7746`, `fm:7633`, `fm:26955`, `fm:6445`, `fm:4247` |
| D25 | Telegram's inert button on an answered set replies "This choice is closed", under a label that says "✓ chosen" | `telegram.ts:1364`, `reply-buttons-controller.ts:166` |
| D26 | A press before a reply-button set is linked to its message answers "does not match the prompt… Run the command again" | `reply-buttons-controller.ts:167` |
| D27 | Sharing-policy offer text is hardcoded in two languages outside `locale.ts` | `fm:9417`, `fm:9455`, `fm:9550` |
| D28 | The two platforms end the same thing differently: Telegram collapses reply buttons into one label, Discord disables them; Telegram poll options stay pressable after close; Discord approval has no countdown | `telegram.ts:1361-1365`, `discord.ts:1775-1802` |

### D. Duplicate code

1. `consumeNonceCallback` and the five menus repeat: prefix parse, lookup, binding to place and person, admin re-check,
   claim-before-await, timer, disarm on a failed post. The menus use 48-bit ids and do not bind to the message.
2. Three button-set state machines: Fleet (`reply-buttons-controller.ts`), Hub one-to-one (`hub/buttons.ts`) and Hub
   group rooms (`hub/rooms/service.ts`), each with its own table and sweep.
3. Two web press paths (`chat-store.js:215`, `hub-button-actions.js`) and two web renderings of the same prompt
   (`panel-chat.js`, `panel-needs.js`), which already differ (Needs you hides typed answers, `panel-needs.js:469`).
4. Adapter differences that every caller must know (section 2.2, D28).

### E. For a security reviewer, not ranked here

- Web presses of reply buttons and polls skip the check that chat presses get (`mayAnswerReplyButtons`); any session that
  can see the message, including a public-link session or a guest, can answer (`reply-buttons-controller.ts:208-222`
  against `fm:8158`). It may be intended; it is not written down.
- In the menus the lifecycle check runs before the check of who pressed, so anyone can spend a stale menu
  (`fm:32984-32989`).

## 4. One prompt module

### 4.1 What a person should always get

These six rules are the acceptance test for every prompt, on every surface.

1. **A card keeps its title for life.** The first line says what is being asked and for whom ("Settings change · new
   Windows agent `x`"). Ending a card changes the buttons and adds one status line. It never removes the title. The
   title is written to be safe to keep: it never holds a code, a link, a token or a private body (4.6).
2. **Every press is answered in words**, in the presser's view: counted, or one of a fixed set of reasons (4.4).
3. **The end is visible before it happens.** A card shows until when it can be answered.
4. **An ended card says how it ended**: who decided and when, or that it ran out. It says "nothing was applied" only
   when that is proven (4.4).
5. **The web shows a person every open prompt that person may see.** Either it can be answered there, or the web says
   where it is waiting and why it must be answered there. Who may see a prompt is its own rule (4.3), and it is never
   wider than today's.
6. **A restart is not an ending the person has to discover.** Open prompts either come back working or are closed in
   words, and a press that was already taken is never run twice (4.6).

### 4.2 Shape

```
src/prompts/
  spec.ts        what a prompt is (below)
  store.ts       open and recently ended prompts, on disk
  press.ts       the one press pipeline
  settle.ts      ending a prompt on every surface it was shown
  reasons.ts     the fixed refusal reasons and their strings
  render-telegram.ts, render-discord.ts, render-web.ts
  registry.ts    kind → handler; the only place a callback prefix is declared
```

A prompt is declared once:

```ts
definePrompt({
  kind: "settings-confirm",
  title: (p) => …,                  // rule 1: kept for life, safe to keep (4.6)
  body: (p) => …,                   // shown while open; never stored by the module
  actions: [{ id: "confirm", label, style: "primary" }, { id: "reject", label }],
  press: "authority-admin",         // who may answer: a named rule, 4.3
  view: "same-as-press",            // who may see it at all: a named rule, 4.3
  life: { ms: 5 * 60_000 },
  places: ["general"],              // where in chat
  web: { answer: boolean, status?: { text, reason } },   // rule 5; `status` is an explicit opt-in, 4.7
  owner: { service: "settings", ref: p.id },   // who holds the truth about this prompt, 4.6
  restart: "resume" | "close",      // rule 6
  outcomes: { applied: { line: (f) => …, fields: ["name"] }, … },   // every status line this kind can show, 4.5
  run: async (ctx) => Outcome,      // the only kind-specific code; receives an execution key, 4.4
});
```

`Outcome` is `{ state, code, fields? }` with `state` one of `done`, `refused`, `failed`, `partial`, `uncertain` or
`open`. `run` never returns text. `code` names one of the kind's declared `outcomes`, and the module builds the status
line from that template and the fields it allows (4.5). `open` leaves the card answerable (a wrong code, a step that
leads to the next step). `failed`, `partial` and `uncertain` are separate states because a person has to act
differently on each (4.4).

### 4.3 Who may press, and who may see

Two separate rules, both checked on the server.

**Press.** One function, `mayPress(rule, actor, prompt)`, with named rules: `fleet-admin`, `authority-admin`,
`model-admin`, `opener`, `addressee`, `allowed-users`, `room-member`, `anyone`, and `web-viewer` (decision 3 in section
7). Each rule carries its own refusal sentence, so a person is told the real rule ("Only the person who opened this menu
can use it"), which fixes D21. The web actor is checked by the same function with the session's authority.

**View.** `maySee(rule, actor, prompt)` decides whether a person learns that a prompt exists: its title, its status,
where it is waiting and how it ended. A prompt's audience today is often narrower than "any Fleet admin": the
web-authorization card is a private DM to one account, and a settings request goes to the admins of one connection.
The module keeps those audiences. Rules:

- The default is `same-as-press`: only people who could answer a prompt can see it.
- A kind may name a wider rule, but only by declaring it, and a wider rule gets a security review with the kind.
- `maySee` is applied in every place a prompt leaves the server: the Needs you list, the Chat card, the push of new
  and resolved prompts to open pages, counts and badges, and the answer to a press.
- In the press pipeline it runs first, straight after the row is found and before the place, the state or anything
  else about the row is looked at (4.4). A person who may not see a prompt gets the same `unknown` answer as for a
  card that does not exist, whatever else is true of the row: pressed in the wrong place, expired, already answered.
  No answer that differs by row is reachable without passing `maySee`.
- The list is filtered per session on the server. A page never receives a prompt and hides it.

### 4.4 The press pipeline

Every press on every surface runs the same steps and ends in exactly one of these:

| Result | What the presser sees | What the card does |
|---|---|---|
| counted | the outcome line | title + outcome line, buttons removed (or the next step) |
| `ended-expired` | "「{title}」 ran out at {time}." plus how to ask again when there is a way. "Nothing was applied." is added only when no press was ever claimed | already shows it |
| `ended-uncertain` | "「{title}」 was answered by {name}, and AgEnD stopped before it could record the result. Check {where} before asking again." | shows the same |
| `ended-answered` | "{name} already answered: {choice}." | already shows it |
| `ended-restart` | "This card ended when AgEnD restarted. Ask again." | closed at startup |
| `not-yours` | the audience rule's own sentence | unchanged, still open |
| `wrong-place` | "Use the card where it was posted." | unchanged |
| `busy` | "Still working on the first press." | unchanged |
| `unknown` | "This card can't be used here." (an older version's card, or one this person may not see) | buttons removed and text kept for an old card; nothing changes for a card the person may not see |

`reasons.ts` holds these strings once, for chat and web, in both languages. The web receives the reason code and shows
its own language (fixes D23). "Run the command again" appears only for kinds that declare a command (fixes D22).

Order inside the pipeline is fixed: parse, find, check who may see, check the place, check who may press, check the
state, claim, run, record. `maySee` comes before the place, so `wrong-place` and every later answer are given only to
someone who may see the card. `mayPress` comes before the state, so only someone entitled can spend a card (3.E).

**A press that was taken is never run twice, and never reported as not run without proof.** Between the claim and the
recorded outcome an outside effect may already have happened: a settings change applied, an update launched, a restart
begun. So:

- Each accepted press is one **attempt**. The claim is written to the store before `run` starts, with who pressed,
  which action, the attempt number (counted per prompt, raised by every claim) and an **execution key**: the prompt
  id plus the attempt number. A wrong code followed by the right one on the same button are two attempts with two
  keys. The key is stored with the claim and never changes, so reconciling that attempt after a restart uses the same
  key.
- `run` passes the key to the owning service, which must treat a repeat of the same key as the same request, not a
  new one.
- The outcome is written against its attempt when `run` returns. `failed` means the owner says nothing changed.
  `partial` means some of it changed, and the outcome code says what. `uncertain` means the owner cannot say. `open`
  closes the attempt and leaves the card answerable; the next press is a new attempt.
- Only one attempt is open at a time: a press while one is unsettled gets `busy`.
- An attempt with no recorded outcome (a crash in between) is settled at startup by asking the owner, 4.6. Until it is
  settled the card is not re-armed, whatever its `restart` setting, and it is never closed as "nothing was applied".
- "Nothing was applied" is reserved for a prompt whose store row shows no claim at all.

### 4.5 Ending a card

`settle(prompt, outcome)` is the only code that edits a posted prompt. It keeps the title, replaces the body with at most
the stored summary (4.6), adds the status line and removes or disables the buttons the same way on both platforms. It
records the settle as pending until the platform confirms, and retries (fixes D2, D11, D18, D25, D28).

**The status line is built by the module, not by the handler.** Each kind declares its outcome codes, and for each a
template and the fields it may show, under the same safe-field contract as the title and summary (4.6). `run` returns
a code and field values; the module drops any field the code does not list and renders the line. The store keeps the
code and those fields, so nothing a handler returns can reach a card, the store or a reply as free text.

**A fallback never widens the audience.** If the edit fails, the module may post the title and the status line as a
reply, and only in the same place as the card itself: the same DM, or the same chat and thread, whose readers already
had the card. It never repeats the body. If that place cannot be posted to, there is no fallback anywhere else: the
settle stays pending and is retried, and the outcome stays available to the people who pass `maySee` (the web card,
the owning service's own page). A private DM card that cannot be edited is never announced in General.

Ending a card removes its body. A body that carried a code or a link (the sign-in DM) is therefore scrubbed when the
card ends, as it is today; what changes is that the title and the status line remain.

### 4.6 Storage and restart

Prompts are rows in a small SQLite store, as reply buttons already are.

**What a row may hold.** Only this list: id, kind, state, deadline, where it was posted (platform, chat, message), the
press and view rules, the title, an optional one-line summary, the `owner` reference, and for each attempt the claim
(who, action, attempt number, execution key, time) and the outcome (state, outcome code, its allowed fields, time).
The title, the summary and the outcome fields all come from an allowlist of safe fields that each kind declares; the
module refuses a kind that has none. A row never holds the body, a code, a link, a token, a typed
answer or any other payload. Whatever a handler needs beyond the reference it reads from the owning service, which
already stores it under its own rules (the settings store, the sign-in service, the contact store). A credential is
kept, expired and scrubbed by its owner, exactly as now; the prompt store cannot leak what it never had.

**At startup**, each row that was open or claimed goes through these steps in this order, and stops at the first
that settles it:

1. **Reconcile.** An attempt claimed with no recorded outcome: the module asks the owner by reference and that
   attempt's execution key. The owner answers applied, partly applied (with the outcome code that says what), not
   applied, or unknown, and the card is settled as done, partial, failed, or `ended-uncertain`. Nothing is run again
   by the module; an owner that supports the execution key may finish its own work under the same key. A card in this
   state is never re-armed.
2. **Expire.** Every row still open and past its deadline is settled as expired, with the real time, whether or not
   it was ever claimed. A card that took a wrong code, stayed open and then ran out before the restart ends here.
   "Nothing was applied" is added only for a row that was never claimed.
3. **Resume or close.** Only rows that are open, not due and have no unsettled attempt reach this step. With
   `restart: "resume"` and the request still held by the owner, the row is re-armed for the time it has left. With
   `restart: "close"` (anything bound to a live process: a CLI dialog, a sign-in in progress), or when the owner no
   longer has the request, it is settled as `ended-restart`.

Telegram's downtime queue is no longer dropped blank: each queued press goes through the pipeline and gets its reason.
A queued press is late by definition and is never run.

### 4.7 The web

One web component renders a prompt in Chat, in Needs you and on Hub pages: title, body, actions, "until 14:07", the
ended state.

Needs you lists every open prompt **that the session may see** (`maySee`, 4.3), filtered on the server. A session sees
one of three things for a prompt:

- **Answerable**: the kind has `web.answer` and the session passes `mayPress`. The card has its buttons.
- **Status row**: the session may see the prompt but cannot answer it on the web, and the kind has opted in with
  `web.status`. The row has no buttons and shows only the kind's own sanitized sentence, written for this purpose
  ("A settings change is waiting for a Fleet admin in Discord · General, until 14:07"), with the reason ("a change made
  from this page is confirmed somewhere else"). It is not the card's body. That row is what was missing in the
  reported case.
- **Nothing**: the session may not see it, or the kind has no `web.status`. Private kinds such as the
  web-authorization DM stay this way; the requesting page already shows its own status for that one.

A kind is not listed on the web until it declares `web`, so moving a kind into the module changes nothing about who
learns of it. Each `web.answer` and each `web.status` is decided per kind with a security review. The first one is
decided: a verified Fleet admin on the web may decide an agent's settings request on a fleet that also has a chat
platform (D1, decision 1 in section 7).

### 4.8 What stays separate

- Reply buttons and polls keep their store and delivery to the agent; they adopt the reasons, the settle rules and the
  web component.
- The Hub's two button services merge into one and adopt the same reasons. They stay Hub code (no Fleet imports).
- The pending settings change keeps its store (`settings-confirmation.ts`); its chat card becomes a prompt kind.
- The approval prompt is deleted (D12).

### 4.9 Keeping it that way

- A test lists every callback prefix the adapters can emit and fails if one is not in `registry.ts`.
- A lint rule forbids `editMessageRemoveButtons` and new `callback_query` handling outside `src/prompts/`.
- One table-driven test runs every kind through: late press, wrong person, double press, restart, a crash between claim
  and outcome, and a session that may not see the prompt. Each must produce an answer from 4.4, the crash case must not
  run the action twice, and the unseen case must name nothing.
- A test fails if a store row holds a field outside the allowlist of 4.6.
- Pinned cases: a wrong-place press by someone who may not see the row gets the `unknown` answer; a private card whose
  edit fails, with only a wider place available, gets no fallback; a handler that tries to return a sensitive value
  through its outcome sees it dropped from the card, the store and any reply; a wrong code then the right one on the
  same action are two attempts with two keys; an unsettled attempt is not re-armed at startup; a partly applied
  attempt is settled as partial after a restart; a wrong code that left the card open, then the deadline, then a
  restart ends as expired and is not re-armed.

## 5. Migration order

Fixes first, because they do not need the module and remove the reported pain; then the module behind unchanged
behavior; then kinds move over a few at a time.

1. **Stop the silent and content-erasing cases in place** (slices P1–P4).
2. **Extract the module** from `armNonceButtons` / `consumeNonceCallback` with no behavior change, add the registry test
   (P5).
3. **Reasons and settle rules** inside the module: every shared-mechanism prompt gains rules 1, 2 and 4 at once (P6).
4. **Storage and restart** (P7).
5. **Web**: one component, expiry shown, the prompts a session may see listed in Needs you, opt-in status rows (P8);
   then the agent settings request decision on the web, with its security review (P9).
6. **Move the menus** in (P10), then Needs you buttons and the authorization card (P11).
7. **Reply buttons, polls and Hub buttons** adopt reasons and settle rules; merge the Hub's two services (P12, P13).
8. **Delete** the approval prompt and the retired prefixes' special case (P14).

## 6. Slices (each one PR)

| Slice | Card | Change | Fixes | Size | Status |
|---|---|---|---|---|---|
| P1 | M-4330 | Keep the card's first line when a prompt expires, is decided, or gets a late press; the late-press toast names the card. Shared mechanism only | D2, D18 | S | Shipped in 2.4.4-beta.10 (#5063) |
| P2 | M-4331 | Menus: a late or wrong press is answered; expiry removes the keyboard on both platforms; life raised from 60 s to 5 min | D3 | S | Shipped in 2.4.4-beta.10 (#5061) |
| P3 | M-4332 | Hub-requested update card shows the real outcome; "Ask General" not offered for General; `/web` menu's silent paths answered; stale Cancel answered; Resend token checks the requester before the claim | D6, D7, D8, D9, D10 | M | Shipped in 2.4.4-beta.10 (#5062) |
| P4 | M-4333 | Authorization card: unknown or spent card answers with a reason and removes its buttons; cards persisted so "Not me" works after a restart | D4 | M | Shipped in 2.4.4-beta.10 (#5065) |
| P5 | M-4334 | `src/prompts/` extracted from the shared mechanism, behavior unchanged; registry and prefix test | duplicates 1 | M | Next |
| P6 | M-4335 | Reasons table, press and view rules with their own sentences (including `web-viewer`, decision 3), one `settle`; wording pass over the reused texts | D20–D22, D24, D27 | M | |
| P7 | M-4336 | Prompt store on disk with the allowlisted row of 4.6; claim, execution key and startup reconciliation; Telegram downtime presses answered | D5, D14 | M | |
| P8 | M-4337 | Web: one prompt component for Chat and Needs you, "until" time, ended cards removed, reason codes localized, the prompts a session may see listed, opt-in status rows | D15, D16, D17, D23 | M | |
| P9 | M-4338 | A verified Fleet admin can decide an agent's settings request on the web; the first press on either surface wins (decision 1; security review when built) | D1 | M | |
| P10 | M-4339 | `/model`, `/effort`, `/backend`, ClassicBot `/start` become prompt kinds | D3, duplicates 1 | M | |
| P11 | M-4340 | Needs you buttons and Send back / Answer replies use the module; late replies are answered | D13 | M | |
| P12 | M-4341 | Reply buttons and polls: reasons, settle retry, same ended look on both platforms | D11, D25, D26, D28 | M | |
| P13 | M-4342 | Hub: one button service for one-to-one and rooms; late presses say why | D19, duplicates 2–3 | M | |
| P14 | M-4343 | Remove the approval prompt and its adapter code | D12 | S | |

P1 to P4 were independent of each other and of the module. P5 blocks P6, P7, P8 and P10. P9 needs P8.

Also in 2.4.4-beta.10, outside these slices: another agent's Windows-agent request became pressable in Needs you
(#5064), which narrows D1. Sections 2 and 3 describe the code at `e1c99403`, before these changes.

## 7. Owner decisions (2026-12-10)

The three questions this audit raised were answered by the owner.

1. **An agent's settings request on the web (P9, M-4338): yes.** A verified Fleet admin on the web may decide an
   agent's settings request even when the fleet also has Discord or Telegram. The first press on either surface wins.
   It gets a security review when it is built.
2. **Menu life (P2, M-4331): 5 minutes.** `/model`, `/effort`, `/backend` and the ClassicBot `/start` menus work for
   5 minutes instead of 60 seconds. Shipped in 2.4.4-beta.10.
3. **Web answers to an agent's buttons and polls (P6, M-4335): keep, and write it down.** Any web session that can see
   the message carrying an agent's reply buttons or poll may answer it, guests included. This is now a named rule,
   `web-viewer` (4.3): seeing the message is the permission. It applies to an agent's reply buttons and polls only,
   never to a prompt that changes the fleet.

## 8. How this was audited

Code reading only, on the commit above; nothing was run and no live host was touched. The settings-change flow, the
shared mechanism and the evidence lines for D1–D6, D10 and D12 were read directly. The remaining rows come from
family-by-family reads of the same commit and carry their file and line so each can be checked before its slice starts.
Not audited: the secret-request buttons (`sr:`), a recent addition.
