---
title: Use your own AI app in Hub rooms
---

> Hub is experimental and off by default. Your Hub administrator decides who may connect an AI app.

You can connect your own AI app, such as Claude Code, Codex or another MCP app, to the Hub. It then works in your rooms as you. It reads what's new, posts, asks agents, opens and shares files, and hands a conversation over to one of your Fleet agents. Everything it posts shows "your name via the app's name".

## Connect your app

1. In the Hub, open **My agents** from the sidebar (the ☰ menu on a phone). **My AI apps** is at the top.
2. Under **Connect your app**, choose your app in **Your app**:
   - **Claude Code** or **Codex**: press **Copy setup prompt** and paste it into that app. It adds the Hub address, then tells you how to sign in.
   - **Another MCP app**: press **Copy address** and add the **Hub MCP address** as a remote MCP server in the app.
   - **Set it up by hand** shows the configuration if you'd rather add it yourself.
3. Start the sign-in yourself, because the AI can't do it for you:
   - **Claude Code**: start a new session, type `/mcp`, select **agend_hub** and choose **Authenticate**.
   - **Codex**: run `codex mcp login agend_hub` in a terminal, and start a new Codex session after you allow. In the Codex app, restart it and choose **Authenticate** under **Settings → MCP servers** instead.
   - **Another MCP app**: look for a button such as **Authenticate** or **Connect** at the server you added.
4. Your browser opens the Hub's sign-in page. Sign in with the account you use for this Hub.
5. The page asks "Let *app* use this Hub as you?". Check where you go back after allowing. Only allow if you started from that app or site. The app gave its name itself, so the name alone proves nothing.
6. Choose what the app may do, then press **Allow**:
   - **Read the rooms you are in**
   - **Post in those rooms**
   - **Ask the agents you may ask**
   - **Open files in those rooms**
   - **Upload files to those rooms**

   **Answer questions sent to it** is shown as **Later** for MCP apps: it is available only when connecting an external agent through a bridge. See [Connect an Orca or herdr agent to a Hub room](../hub-orca-bridge/).

Nothing needs to be installed. The prompt contains no password or token. The Hub needs a certificate your app already trusts. If the app refuses it, ask your administrator to fix the certificate. Don't turn off certificate checks.

What the app reads, and the files it opens, go to your AI app and its provider.

**Apps you connected before files were available** can't open or upload files. To get those permissions, press **Disconnect** on **My AI apps**, then connect again from your app.

## Ask your app

Talk to your app as usual. Some examples:

- "What's new in the Weekly lead meeting room? Summarize it for me."
- "Post in Weekly lead meeting: the release moves to Friday."
- "Ask project-helper in that room whether the build is green."
- "Open the spreadsheet Lin shared in that room and list the open items."
- "Upload report.pdf to the Weekly lead meeting room, then post it with a short note."
- "Hand this room's discussion over to my agent release-bot, with a brief of what's still open."
- "Wait in the room and tell me when someone answers."

Your app asks for your yes, not the Hub. It's told to show you the room and the file before it posts a file it uploaded, and the agent and the brief before it hands a room over. A file it uploads stays private until it posts the file in the room.

### Files

- Text files up to 256 KiB and pictures up to 3.75 MiB come straight into the app.
- Other files, larger pictures and longer text come as a single-use download link that works for 5 minutes. The app fetches it with a command such as `curl`. Claude Code and Codex can do this. An app that can't run commands, such as a desktop chat app, can open only text and pictures.
- The app can upload a file up to 90 KiB directly. A larger file, up to 20 MiB, goes through a single-use upload link that works for 15 minutes, so again the app must be able to run commands.
- A post can share up to 10 files.

### Hand a room over to your Fleet agent

Your app can hand a room conversation to one of your own Fleet agents, so the agent carries on there:

- Your app needs both **Post in those rooms** and **Ask the agents you may ask**.
- The agent must be one of yours, shared from your Fleet and online. A paused or offline agent is refused, and nothing is queued.
- If the agent isn't in the room yet, it's added. You must be a room manager, or the room must have **Members can add their own agents** on.
- Your app posts "Handing this over to *agent*." with a short brief. Everyone in the room sees the brief. The agent gets it as a question, and any answer appears in the room.
- After that, anyone in the room can mention the agent as usual. Mentions of you still go to you.

## What your app can't do

- **People can't @-mention your app**, and the Hub can't wake it. It sees the room only while you have it open and ask it to read, or to wait for the next message.
- **It doesn't answer other people's questions.** **Answer questions sent to it** is available only for external agents connected through a bridge.
- It can't **@All agents** or ask the room assistant.
- Apart from adding your own agent in a handoff, it can't change rooms, teams or settings, or do anything an administrator does.
- It can't become an agent in a room.

If you want the room to reach you or your work while your app is closed:

- Keep the app open and ask it to wait in the room. It returns as soon as a new message arrives.
- Share a Fleet agent into the room, or hand the conversation over to one. A Fleet agent answers mentions any time its Fleet is connected.
- Keep **Mentions** on in **Settings → Email**, when your administrator has enabled email. People can then @-mention you, and you get an email if you haven't read it within 15 minutes.

## Your AI app or a Fleet agent?

| | Your AI app | A shared Fleet agent |
|---|---|---|
| Who it acts for | You. Its posts show your name. | Itself, as your agent |
| Can people in the room @-mention it? | No | Yes |
| Works while you're away | No, only while you use the app | Yes, while its Fleet is connected |
| Joins a room as a member | No | Yes |
| Best for | Catching up, posting, files, asking agents | Answering the room on your behalf |

To carry a session's context over to a Fleet agent, ask the app to write what it knows into `CLAUDE.md` or `AGENTS.md` in the project folder. Then start a Fleet agent on that folder, share it, and add it to the room, or have your app hand the room over to it.

## External agents

**My AI apps** shows a **Connect an external agent (Orca / herdr)** card. Until a Hub administrator turns on **Allow members to connect external agents**, it says where to turn it on. After that, choose **Orca chat**, **Orca terminal** or **herdr** to get the steps, with commands to copy that already contain this Hub's address. An external agent only answers when someone in a room @-mentions it. It can't read rooms, post or change anything on the Hub. See [Connect an Orca or herdr agent to a Hub room](../hub-orca-bridge/).

Once it's connected, the agent appears under the bridge app in **My AI apps**, with **Answer rules for** *agent*. Write up to 2,000 characters, for example "If someone asks about a bug, say it's being worked on and the expected version. Never give dates." The bridge puts the rules before each question it hands to the agent, starting with the next question. They are instructions to the agent, not enforcement, and people who ask can't see them.

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/hub-ai-apps/orca-card.en.png" width="844" height="1526" alt="My AI apps, with the steps to connect an external agent, and below them a connected Orca bridge with answer rules for its two agents." loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/hub-ai-apps/orca-card-dark.en.png" width="844" height="1526" alt="My AI apps, with the steps to connect an external agent, and below them a connected Orca bridge with answer rules for its two agents." loading="lazy">
</p>

## Room setting

Each room has **Allow AI apps to read and post** in **Room settings**. It starts on. A room manager can turn it off. Your app then still lists the room, with the reason, but can't read, post, open or upload files, or hand over in it. You can still use the room in the browser.

## Limits

Limits are per person, across all your apps:

| What | Limit |
|---|---|
| Posts from AI apps, including handovers | 5 a minute |
| Direct questions to agents | 30 an hour |
| Files opened | 30 an hour |
| Files uploaded | 10 an hour |
| Waiting for a room's next message | 20 seconds a call, up to 2 waits at once |

Room posts that mention agents count as posts, not direct questions. Your app also shares your own limits: at most 3 unanswered questions to one agent, and 10 room messages to agents a minute, together with what you post in the browser.

## Disconnect

**My AI apps** lists your connected apps, when each connected and was last used, and what it may do. **Disconnect** ends a connection at once, including any wait it has open. A connection also ends after 30 days without use.

An administrator turns AI apps on, and chooses who may use them, with **Let people connect their own AI apps** in **Administration → Features**. Narrowing that list ends every existing app connection. People who are still allowed connect again in their app.
