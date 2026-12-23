# Open a chat at once from a copy kept on the device (M-5444)

Status: design only. The privacy part has been reviewed once and changed after it. No product code until the owner has decided.

## The request

When you reopen the web chat, most of all on a phone, its last messages should be there at once. New ones follow in the background.

## Short answer

- Keep the last 50 messages of the 10 agent chats you opened last, text only.
- The whole copy, with the agents' names and the times, is encrypted with a key that only the server can give, and only to the same sign-in. When that sign-in ends, it can no longer be read, even if it is still on the device.
- Never for guests, and never over a temporary public link.
- It helps most when the server is busy: 1.2 s to the first message instead of 4.3 s when the server is 3 s slow. With a quick server, opening the app is no faster than today, only going to other chats is.
- The first thing to decide is the fixed public link (see "Decisions"). For many people it is the only way their phone reaches the dashboard, so ruling out every public link would rule out the phone.

## What the wait is made of today

Opening the installed app on a phone takes these steps:

1. The page itself comes from the server, which checks the sign-in first.
2. The page's code loads, from the browser's cache after the first visit, and runs.
3. The chat's messages come from the server. Since #5760 this read starts together with step 2, not after it.

A copy on the device can only replace step 3. It does nothing for steps 1 and 2.

Inside an open page, the chats you visited already come back at once: 12 on a computer, 6 on a phone. The copy would add the first visit to each chat on that page.

## Measured

Time until a chat's first message is on screen, median of 4 runs:

| | Today | With a copy |
|---|---|---|
| **Opening the app on a chat** | | |
| quick server | 1.29 s | 1.27 s |
| server 1 s slower | 2.30 s | 1.16 s |
| server 3 s slower | 4.31 s | 1.22 s |
| **Going to a chat not yet opened on this page** | | |
| quick server | 0.64 s | 0.31 s |
| server 1 s slower | 1.66 s | 0.32 s |
| server 3 s slower | 3.63 s | 0.30 s |

- **When the server is quick, opening the app gets no faster.** Loading the page's code takes as long as reading the messages.
- **When the server is busy, the copy takes its delay out of the wait**: about 1.2 s instead of 2.3 or 4.3 s.
- **Other chats that are kept open in about 0.3 s**, however busy the server is.
- The page itself had arrived after 0.41 s. That is the earliest moment a copy could be drawn at all (alternative B).

How it was measured: Chromium as a phone (390 × 844), the processor slowed 4 times, 300 ms a round trip, 10 Mbit/s, files already in the browser's cache, 200 messages a chat. `scripts/manual/smoke/measure-m5444-first-message.mts` repeats it.

What it leaves out:
- A busy server also delays the page itself, before any copy can be read. Only the messages were delayed here, so real waits are longer in both columns.
- "With a copy" is the best case: the recorded answer is given back at once. Reading and decrypting a real copy adds a little, not measured.
- No real iPhone and no real public link.

## What is kept

| | |
|---|---|
| Chats | the 10 agent chats opened last on this device. Not Classic rooms: they hold other people's Discord and Telegram messages |
| Messages | the newest 50 of each, 7 days old at most, or less if the chat archive is kept for less |
| Per message | text, who wrote it, when, its place in the chat, and what it answers |
| Not kept | files and pictures (a line says one was there), buttons, polls, requests for a secret, contact requests, file previews, delivery ticks, and AgEnD's own messages, such as sign-in codes and approval cards |
| Size | in a sample of real chats, 50 messages with all their fields take 52 KiB at the median and 161 KiB at most, so about 0.5 MB for 10 chats. Cap: 256 KiB a chat, 2 MB in all, the oldest chat goes first |
| Where | IndexedDB, in a database of its own, so that all of it can be deleted in one step |

A secret given through **Send a secret** never enters the chat, so it is never in the copy. A secret that someone typed into a message is in the chat today, and would be in the copy too.

## Privacy

### Who can have a copy

| Sign-in | Copy |
|---|---|
| Admin, on the AgEnD computer or a private network with https | yes, if turned on |
| Admin, over the fixed public link | **to decide**, recommended: yes, if turned on |
| Anyone over a temporary public link | never. The address is new each time, so a copy could never be found again and would only be left behind |
| Guest, or a read-only session | never |
| `/view` without a sign-in | never |

The server decides this, not the page: it gives the key only to a complete admin sign-in, on this computer or over the fixed link.

### The key

- The server derives the key from the sign-in and a secret that only the server has. The page receives it with the page itself, keeps it in memory only, and imports it in a form that can't be read out again.
- Everything in the copy is encrypted with it (AES-GCM, built into browsers): the messages, and also the list of chats with its names and times. The records are named by a keyed hash, so the names of the agents don't show either. What still shows to someone who reads the browser's files: that there is a copy, how many chats it has and how big they are.
- So the order is always: the server accepts the sign-in, then the copy can be read. A signed-out or revoked device gets no key.
- The secret is a new one of its own, in a file only the owner can read. It is not `web.token`: people and tools handle that one, and a leaked token would still open old copies. `agend web-token rotate` renews this secret too, and so does turning the feature off for everyone. Old copies then become unreadable, and nothing has to be converted.
- Browsers offer this encryption only on https or on the AgEnD computer itself. On a plain `http://` address there is no copy.

### How long it lasts

The copy lasts as long as the sign-in, and starts empty after the next one. How long that is depends on the Fleet's own settings:

- On the AgEnD computer or a private network: 48 hours by default (`web.session.local`, up to 30 days).
- Over the public link: 8 hours, and only 30 minutes without use, by default. With a fixed link, `web.session.public_link` allows up to 7 days and 24 hours without use.

So with the default times, a phone on the fixed link that was put away for more than 30 minutes signs in again and finds no copy. The copy is worth having on Fleets that set longer times.

### When the copy is deleted

Two rules, instead of a list of ways out that could miss one:

- **A page that gets no key deletes the whole copy.** That covers the sign-in page, a guest's page, a guest invitation, and `/view` without a sign-in.
- **A page deletes what it can't decrypt.** That covers a new sign-in, another person, a renewed secret, a restored AgEnD home, and a damaged copy.

| What happens | Result |
|---|---|
| Sign out on this device | deleted before the page leaves, and other open tabs are told |
| The session ends or is revoked, page open | deleted as soon as the server refuses a request |
| The session ends or is revoked, page closed | nothing can run then. The copy can't be read any more, and the next visit deletes it |
| `agend web-token rotate`, or the server's secret is lost or replaced | can't be read any more. Deleted at the next visit |
| The sign-in is no longer an admin's | no key, so deleted |
| You turn it off, or an admin turns it off for everyone | deleted. For everyone: at each device's next visit |
| An agent is left out ("Don't keep this chat on devices") | that chat is deleted at the next visit. The page does this, not the server |
| An agent is removed, or a new one takes its name | that chat is deleted at the next visit: a chat's record belongs to one agent, not to a name |
| The dashboard's address changes | the browser can't reach the old copy from the new address. It stays on the device, unreadable, until the browser clears it |
| The copy's format changes in an update | deleted, and it starts again |

**Two tabs.** A tab that was open before a new sign-in still has the old key. Each sign-in therefore puts a random mark into the copy, and every write and every delete checks it first, so an old tab can neither write into the new sign-in's copy nor delete it.

### What this does not protect against

- **Someone using your unlocked phone while you are signed in.** They can already open the dashboard and read everything.
- **Harmful code running inside the dashboard page.** It could already read the chats from the server.
- **A full copy of the phone's storage together with a sign-in that still works.** That sign-in opens the dashboard itself.

The new risk is small but real: messages now exist on the device between visits. Without the encryption, anyone who can read the browser's files could read them after sign-out.

**How long a removed message can stay.** A message removed on the server stays in the copy until the device's next visit, for 7 days at most and never longer than the sign-in. While the server can't be reached, "couldn't update" may still show it.

## Keeping it right

- **The server always wins.** Its answer replaces what the copy showed. The page already does this after a lost connection, so a message that was removed or changed on the server disappears or changes here too.
- **It says so.** While only the copy is on screen, one line reads "Saved copy from 14:05 · updating…". If the server can't be reached, it reads "Saved copy from 14:05 · couldn't update" with **Try again**. (New words, to be checked.)
- **Old messages can't be acted on.** Buttons, reactions and replies on them wait for the server's answer. Writing a new message works as always.
- **Writing it down:** after the server's answer and then at most every few seconds, and once when the page goes to the background. A phone may stop the app at any time.
- **If anything fails** (no storage, storage full, a damaged copy, a browser that refuses), the page works as it does today.

## Alternatives

| | Gain | Why not, or not yet |
|---|---|---|
| **A. The app draws the copy** (this design) | replaces step 3 | |
| **B. A small script draws the copy before the app's code has run** | also hides step 2: up to about 0.8 s more, every time, by the numbers above (an estimate, not tried) | needs a second, simpler way to draw messages, and the text may jump when the real chat takes over. The natural second step, because it is what makes opening the app faster on an ordinary day |
| **C. The whole app is kept on the device and opens without the server** | hides everything | it would show messages before the server has confirmed the sign-in, so a revoked phone could still open them. It also makes updates harder |
| **D. A faster server** | helps every page | not instead of this. The pauses are measured in M-5381 |

## Settings

- **For you:** Settings → Preferences → **Keep recent chats on this device**, with one sentence about what is kept and a **Delete now** button.
- **Where the choice is kept:** on the server, with the account and the device that signed in, not on the device itself. Otherwise the next person on the same browser would inherit it. Some ways to sign in name no account (a code from `agend web`, an authenticator code). For those, the choice counts for that sign-in only.
- **For everyone:** `web.chat_copy` (default: allowed). `false` stops the server from giving keys, so every device loses its copy at its next visit.

## Decisions for the owner

1. **The fixed public link.** Allow the copy there for signed-in admins? Recommended: yes. Without it, a phone that uses the fixed link gains nothing. The security review found no reason to refuse.
2. **On or off to begin with.**
   - *On, and you can turn it off* (recommended): it works without anyone having to find a setting. On a shared computer, the copy can't be read after you sign out.
   - *Off until you turn it on:* nothing is ever kept without someone choosing it, but most people will never see the gain.
3. **How far to go.** A alone makes busy moments and changing chats fast. Only A and B together make every opening faster. Recommended: build A first, use it for a while, then decide on B with real numbers from a phone.
4. **Leaving an agent out.** Recommended for the first version: a switch per agent, "Don't keep this chat on devices", for confidential work.

## Tests a build would need

- Each row of "Who can have a copy" and "When the copy is deleted", with the server refusing the key, not only the page hiding the option.
- The database never holds the key, an agent's name or a time that can be read. Every write uses a new random value, and each record is tied to its chat and format version.
- Two tabs with different sign-ins, and a tab that was open through a sign-out.
- The new secret's file: agents can't read it, and it is handled like the other sign-in files when AgEnD's home is copied, restored or rolled back.
- A copy written by one sign-in can't be read by the next one.
- The server's answer replaces the copy, including removed and changed messages.
- No file, button, poll, secret request, contact request or message of AgEnD's own is ever in the stored data.
- Storage that refuses, is full or is damaged leaves the page as it is today.
- A real iPhone: Safari and the installed app keep separate storage, and Safari may delete a site's data after about a week without a visit.
