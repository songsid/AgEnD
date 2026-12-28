# AgEnD desktop shell (3.0 prototype, M1)

A desktop window around the AgEnD daemon. It shows whether the fleet is running, starts it, stops it, and shows the
dashboard already signed in. It is a prototype on `exp/agend3`: not packaged, not signed, not published.

Plan and reasons for Electron: task board card M-5204. This folder is M1 (S-423).

## What it does

- **State.** Stopped, starting, running, stopping, a problem, "not this fleet" or "cannot confirm". The state is read
  from the daemon every time, never remembered, because the fleet outlives the shell: it may have been started in a
  terminal or by the installed service.
- **Start.** Runs AgEnD's own `fleet start` as a process of its own, on AgEnD's own Node. The shell asks the `agend`
  launcher which Node and CLI the install uses (`agend --agend-select-json`); the daemon never runs on Electron.
- **Stop.** After a confirmation, runs AgEnD's own `fleet stop` for the folder the shell is pointed at. It is offered
  only while that fleet's own process is proven (see "Which process is the fleet"), and the proof is taken again
  immediately before the command is sent.
- **Dashboard.** When the fleet is running, the dashboard opens below the bar, signed in. The shell asks the running
  fleet for a one-time code, as `agend web` does, and gives it to the dashboard's own sign-in page.
- **Closing the window** quits the shell. The fleet keeps running. Open the shell again and it finds it.

## Which process is the fleet

A process id proves nothing: after a crash, the number in a leftover `fleet.pid` can belong to any program, and
`fleet stop` signals whatever number is there. So the fleet proves who it is, and the shell checks the proof.

- **The proof.** At every look the shell sends what answers on the fleet's address a new random challenge
  (`POST /auth/fleet-identity`, in AgEnD). The answer is an HMAC keyed with the fleet's web token, over the port, the
  challenge, and the fleet's own `fleet.lock` nonce and process id. The shell reads the token, the nonce and the id
  from the fleet's folder, calculates the same, and compares. Only the process that holds this folder's lock and
  knows its token can answer; an answer fetched from a fleet on another port does not fit.
- **Nothing about the process is inspected for it,** so it is the same on Linux, macOS and Windows. The earlier
  proof read `/proc` (who owns the listening socket, a process's start tick) and existed on Linux only; it is gone,
  and with it the two cases where a reused process id could pass.
- **No credential travels with the question.** The web token and the session cookie go out, and Stop is sent, only
  after a proof taken immediately before, each with a challenge of its own.
- `src/fleet-identity-proof.ts` is AgEnD's own file, copied; a unit test keeps the two identical.

What the shell shows:

- **Starting**, without Start or Stop: a process holds the fleet's lock and nothing answers yet.
- **Not this fleet**: something answers on the fleet's address and either the folder holds no lock, or the proof it
  gave does not fit. The dashboard is not opened and no sign-in data is sent.
- **Cannot confirm**, with the reason: what answers gave no proof at all (an AgEnD older than this app cannot, and
  neither can another program), or the folder's files contradict each other. Neither Start nor Stop.
- **A leftover lock.** On Linux the shell reads the command line of the process a lock names (`/proc`, for this one
  purpose): a program that is not a fleet start has only got the id of a fleet that is gone, the files are ignored
  and Start works. Where command lines are not read (Windows), a silent lock holder is shown as starting for the
  start's allowance; then Start is offered, and AgEnD's own start decides whether a fleet is there.

**What this does not cover: a fleet inside WSL, reached from Windows.** A program on the Windows side could take the
port and pass the challenge on to the real fleet. The proof cannot see that, and no field in it would. It has to be
solved in how the app reaches a WSL fleet.

## Layout

| File | What it is |
|---|---|
| `src/main.cts` | Entry point. Synchronous: refuses unsafe switches before Chromium starts anything. |
| `src/boot.ts` | Reads the configuration and opens the window, once the app is ready. |
| `src/app.ts` | The window: the shell's own page, the dashboard view, the calls between page and main process. |
| `src/daemon-runtime.ts` | **Where the daemon runs**, as an interface. M4 adds WSL and native Windows here. |
| `src/local-runtime.ts` | The one runtime today: a process on this computer. |
| `src/controller.ts` | State, Start and Stop, from what the runtime reports. |
| `src/dashboard.ts` | Opening the dashboard signed in, without the code being shown or logged. |
| `src/loopback-http.ts` | The main process's HTTP to the fleet: 127.0.0.1 only, never through a proxy. |
| `src/view.ts` | What the bar shows and which buttons work, worked out from the state. |
| `src/policy.cts`, `src/hardening.ts` | The window's limits, as pure rules and as Electron handlers. |
| `src/secret.ts` | A wrapper that keeps a token or code out of logs and error texts. |
| `src/ui/` | The shell's own page: the bar with the state and the two buttons. |

## Which fleet

With no configuration, the person's own: the folder in `AGEND_HOME`, or `~/.agend`, and the `agend` command on PATH.
The port is `health_port` in that folder's `fleet.yaml` (19280 when it names none), read once when the shell starts.

`AGEND_DESKTOP_CONFIG=/abs/path.json` points the shell somewhere else:

```json
{ "runtime": { "kind": "local", "agendHome": "/abs/fleet/folder", "agendCommand": "agend", "env": { "PATH": "/usr/bin:/bin" } } }
```

`env`, when given, is the daemon's whole environment. A file with an unknown key or a relative path is refused; the
shell never falls back to the default fleet when its configuration is wrong.

`"node"` and `"entry"` in `runtime`, given together, name AgEnD's Node and its CLI entry outright; the `agend`
launcher is then not asked. On Windows that launcher is a `.cmd` file, which cannot be run without a shell, so there
both are needed.

### Windows

- **The first page.** On Windows the app opens on "Where should AgEnD run on this PC?": Windows itself or WSL, with
  what was found on the PC (the system, WSL 2, Chrome, AgEnD, Codex and Claude). Nothing is started or looked at
  before the choice. It is kept in the app's own folder (`install-choice.json`), and "Setup" in the bar opens the
  page again. Choosing WSL shows what the app would do; connecting to a fleet inside WSL is not built yet.
- **One folder for a test.** `node apps/desktop/scripts/make-test-folder.mjs <folder>` assembles a folder that holds
  everything the app, AgEnD and Claude Code write: AgEnD's home, the app's data and profiles, temp, a pinned Claude
  Code and its sign-in. The folder must be inside the person's own profile folder (`%USERPROFILE%`), and any other
  place is refused: the folder holds secrets, a file's mode protects nothing on Windows, and a folder on another
  drive or directly under `C:\` can usually be read by every user of the PC. (The GitHub job's scratch folder is the
  one exception.) The app's own data is named outright in the folder's settings (`dataDir`), because Electron does
  not follow a changed `APPDATA` on Windows. It writes `start-app.cmd`, `sign-in-claude.cmd` and `sign-out.cmd`. Nothing outside the
  folder is changed, and the scripts' PATH holds the folder and Windows only. Deleting the folder removes it all.
  Claude Code is pinned by content: its two archives are downloaded, their SHA-512 is compared with the values in
  the script before anything is unpacked or started, and the program is unpacked from those bytes by the script
  itself, without npm. A mismatch stops the script. The sign-in and sign-out windows speak Traditional Chinese with
  English below, printed by one small program (`scripts/test-folder-tools/claude-session.mjs`) so that they are
  readable in any command window. They say that the PC's browser stays signed in after a sign-out of Claude Code,
  recommend a private window, and end with the person's own step: signing out of claude.ai in that browser.
  **The browser that the sign-in opens gets the person's own folders, not the test folder's.** Claude Code runs with
  the folder's `APPDATA`, `LOCALAPPDATA`, `TEMP` and `TMP`, and a browser it starts would inherit them, keep its own
  data in the test folder and stand in the way of deleting it (that happened on a test PC, with Edge). So `env.cmd`
  keeps the person's own four values under other names before it changes them, and `sign-in-claude.cmd`, and only
  that script, names a program of the folder's own in `BROWSER` (`tools/open-sign-in.cmd`, two lines that start the
  folder's Node with `open-sign-in.mjs`). Claude Code 2.1.355 on Windows was measured to start that program with its
  sign-in address as one whole argument. The program opens the address the way Windows does (`rundll32.exe`, no
  shell) with the four values put back and the folder's own names taken out, and from Windows' own folder as its
  working folder: the script is started inside the test folder, and a browser that kept that as its working folder
  would keep the folder from being deleted whatever its variables say. It opens exactly one thing: an https
  address at one of Claude's sign-in hosts (`claude.com`, `claude.ai`, `platform.claude.com`,
  `console.anthropic.com`), with no user name, password or port. Anything else opens nothing, and so does a start
  where the person's own folders are not known: a kept value that is missing, has no drive or share, cannot be
  found, or is the test folder or inside it, by how it is written or by where it really is (a junction, a short
  name). It never prints or keeps the address, has no switch, and nothing waits for it: Claude Code prints its link
  either way, and the window tells the person to open that link themselves if no browser comes. `setlocal` keeps
  `BROWSER` and the folder's environment inside the sign-in script, so a command prompt it is started from is left
  as it was.
  What is not solved: the scripts' short `PATH` is not put back, so a browser that starts fresh by this sign-in
  keeps it (a browser that is already open keeps its own). Other versions of Claude Code are not measured. What
  Claude Code does when the program in `BROWSER` ends with an error, as a refusal does, was looked at once: with
  Claude Code 2.1.355 started through pipes, not in a terminal, eight seconds after that program had ended with an
  error no browser held a Claude address. A hand-over to a browser that was already open would not have been seen. Where
  the sign-in is kept is checked by presence only: the one file of Claude Code's configuration folder inside the
  test folder, which is never opened. Windows' credential store is not looked at by any of the scripts. A new
  `.claude…` name in the person's profile folder is reported by its name. The folder records the commit it was made
  from (`commit.txt`) and is made only from a checkout that is that commit's own: no uncommitted change, no file
  git does not know anywhere in it, and no ignored file inside a source folder (such a file would be compiled or
  copied like any other). The script does the build itself: it deletes AgEnD's and the app's build output and
  builds both again before it writes anything, so that what the folder runs was built from that commit. **So it
  must not be run in a checkout that a running AgEnD uses:** that AgEnD would lose its program files under it. Use
  a checkout of its own, best a fresh clone. `npm ci` in both places comes before it. The built files stay in the
  checkout and the folder only names them, so the folder also keeps a record of them (`build-record.json`: a count
  and a SHA-256 of each of the two build folders), and `start-app.cmd` compares it before it starts anything
  (`scripts/test-folder-tools/verify-build.mjs`, a program that does nothing else and says no to everything that is
  not plainly right: no record, an incomplete one, another commit than `commit.txt`, a changed build). A checkout that was built again since, at another commit or the
  same, is refused with one sentence: make the folder again. The agents' browsers are switched
  off in its settings unless it is made with `--agent-browser on`. A folder path with a `%` or a `"` is
  refused: the scripts could not be written safely.
- **Tried on Windows** only in the GitHub Windows job (`desktop-app` in `.github/workflows/native-windows-fleet.yml`,
  `test/e2e/windows-run.mjs`): the first page, Start, the dashboard signed in, the app closed with AgEnD left
  running, the app opened again, Stop.

## The window's limits

- Both pages run with `sandbox`, `contextIsolation` and without Node. Developer tools are off, and there is no menu.
- **The shell's own page** is served from the app's files over a private scheme with a strict Content-Security-Policy.
  It has five calls to the main process and takes no input from anywhere else. It never leaves its address.
- **The dashboard** is a separate view with no preload: it cannot call the shell. Its cookies are in a jar of their
  own, one per fleet folder and address, so another fleet on the same computer, or a later one on the same port, is
  never sent this one's session. Its top
  frame stays on `http://127.0.0.1:<port>`. A link elsewhere opens in the system browser. It opens no windows. It is
  given one permission, writing to the clipboard.
- **No debugging port.** The shell refuses to start with `--remote-debugging-port` (and `-pipe`, `-address`),
  `--inspect*`, `--no-sandbox`, `--disable-web-security`, `--host-rules`, `--host-resolver-rules`, `--log-net-log` or
  `--load-extension`, on the command line or in `NODE_OPTIONS`. A debugging port would let another program read and drive the signed-in dashboard. The browser
  that agents get in M2 is a separate process with its own profile for this reason.
- **The sign-in code and the web token.** The token is read from the fleet's `web.token` and sent in a request header.
  The code goes to the sign-in page in a URL fragment, by an in-process call. Neither is ever an argument of a
  command, in a log, or in an error text. The dashboard view stays hidden until its address is seen to be a dashboard
  page without a code. The requests that carry the token or the session cookie go straight to 127.0.0.1 and never
  through a proxy, whatever the environment says. Every request to the fleet has a time limit for the whole answer.

### What these limits do not do

- They do not keep out another program running as the same person. Such a program can read `web.token` from disk.
  The limits protect against web pages, mistakes and accidental exposure.
- The fleet's proof of identity needs an AgEnD that has it (`POST /auth/fleet-identity`). With an older AgEnD the
  shell shows "Cannot confirm" and opens no dashboard.
- Between the last look and `fleet stop` reading `fleet.pid` there is still a moment. It is as short as the shell
  can make it; closing it for good needs `fleet stop` itself to check the process, which is AgEnD's code, not the
  shell's.
- `--inspect` cannot be fully closed from inside the app: Node opens its inspector before any app code runs. The shell
  refuses and exits at once, with no window, no session and no token read. Closing it for good is a packaging step
  (Electron's `EnableNodeCliInspectArguments` and `RunAsNode` fuses).
- In development (`electron .`) Electron's own launcher loads the entry late, so the "port is never opened" guarantee
  for `--remote-debugging-port` holds for the packaged layout only. The end-to-end test uses that layout.
- A dashboard link to an HTML preview opens in the system browser, where the person is not signed in to the
  dashboard. Previews inside a chat work as they do in a browser.

## Agent browsers

Each agent of the fleet can have a browser of its own, which a Playwright MCP drives. It is separate from the shell
and from the person's own browser, and it is **off until a person turns it on**.

- **Where.** "Agent browsers" in the bar opens a panel in place of the dashboard: the fleet's agents, each Off or On.
  Nothing is saved: after the shell is closed and opened again, every browser is off.
- **The first On for an agent asks first**, and says what it means: the browser is the agent's way to the internet;
  the agent can already read every file the person can, and could type what it reads into a page; a page it opens
  can tell it what to do; it can use any account signed in to in that browser; and "Read only" cannot be enforced
  there. The question is asked again after the fleet was left and chosen again.
- **While it is on**, the panel shows the path of a config file, with "Copy path". The file is written into the
  fleet's own home, `<AgEnD home>/agent-browsers/<agent>/playwright-mcp.json`; the profile and the logs stay in the
  shell's data.
- **On Windows, AgEnD connects the agent by itself (S-467).** Only for an agent of this computer that runs once per
  message with Claude Code and file access "workspace-write". From its next message that agent's Claude Code is
  started with Playwright MCP as a second server; nothing is edited by hand, and Off counts from the next message
  too. The panel shows every other Windows agent without On, with the reason: read-only (a browser clicks and types
  on websites), a persistent terminal (not available yet), another CLI, another computer. How it is done:
  - **Each message starts on an empty page.** The page an agent opened in one message is closed in the next: the
    only tab is an empty one again (seen in Windows run 51381777969). The agent is told so in its message, so that
    it opens the page again instead of promising to go on where it was. Whether cookies and sign-ins of the
    browser's profile stay between messages has not been shown in a run. Keeping pages open is not built.
  - On waits until the browser shows its first page before it writes the file (up to 45 s; a first start on
    Windows took 4.5 s). Before that an agent's first message could ask a browser with no window for a tab and
    wait without end (Windows run 51377329520).
  - AgEnD looks for the file at each message, reads it as data (a door on 127.0.0.1 and its secret, not one key
    more) and writes its own copy for Playwright MCP into the message's private temp folder. The shell's file is
    never handed on: a Playwright config can name a program to start, and a file in a folder must not do that.
  - The program that is run, Playwright MCP's `cli.js`, never comes from that file. The shell names it in a variable
    when it starts AgEnD (`AGEND_AGENT_BROWSER_MCP_CLI`); Playwright MCP is one of the shell's own packages, pinned.
    A path inside the agent's work folder is refused. An AgEnD that was started another way gives no browser tools,
    and the panel does not know that: a known gap. The agent is told so in its message.
  - Sixteen browser tools are allowed by name (opening, reading, clicking, typing, tabs, screenshots). Playwright
    MCP offers nine more whatever its config says, one of which runs code with all the person's rights. Those nine
    are passed to Claude Code as denied by name (`--disallowedTools`), which takes them out of what the model is
    shown; anything on neither list is refused because this kind of run cannot ask and nothing else is named. The
    Windows run fails when the two lists together are not exactly what the pinned server offers (run 51392327861:
    they are).
  - **AgEnD reads what Claude Code reports about its own tools at the start of each such message, and ends the
    message if the report is not what it should be.** While an agent's browser is on, the worker reads Claude
    Code's start report as it comes. The message is ended at once, with the whole program tree, when the report
    names a browser tool that is not one of the sixteen (one of the nine, a tool on neither list, or a browser tool
    of any other server), when it shows the browser's server in a state that is neither connected nor failed, or
    when the model or a tool speaks before any report came. The person reads why, and the message is never run
    again by itself. A server shown as failed offers nothing, so that message runs, without a browser.
    - **Nothing of an ended message's answer stays.** Whatever text had come before the end is dropped, however the
      output was cut into pieces, and the agent's next message goes on in the conversation it had before this one.
      The reason wins over a cancel or the time limit that crossed it, and is what the chat shows, also after an
      import of the conversation.
    - **The end is called finished only when it is established: the kill of the whole tree succeeded, and the
      program's own exit was seen.** A kill that ends with an error or gives no answer is tried once more, but never
      once the program has ended (its number may be another program's by then); after that the program alone is
      ended, which leaves whatever it had started. In every other case the message is not called finished: the
      agent stays blocked until a person has looked at its Windows processes, and the turn says that first and the
      reason after it. That includes a program that ends by itself in the moment it is stopped: its own exit says
      nothing about what it had started, and neither does its closed output, because a program on pipes of its own
      (an MCP server is one) holds none of it. (A cancel and the time limit still free the agent once the program
      is gone, as before.) **After an unknown end the program may still be running:** AgEnD's worker has ended by
      then, so nothing reads that program's output any more and nothing will stop it. That is what the person looks
      for before unlocking the agent.
    - The last line of the output is judged too, when it has no line end; every line that is a JSON object is read,
      and a line longer than 256 KB before any report counts as no report, whichever way the output arrives.
    - **It acts at the start of a message, not before the model's first turn.** Claude Code prints its report only
      after it has read its prompt (with nothing on its input it prints none and gives up after 3 seconds), and it
      asks the model right after the report: about 20 ms later in the runs measured, which had no account. The
      worker ends the program on the very read that finds the problem; a tool call needs the model's whole answer
      first. That is a margin and not a rule.
    - **The guard sees the start only. After the start, the two lists in the arguments are what holds,** as before
      it. By its documentation Claude Code also takes a changed tool list during such a run, and starts a server
      again that exited.
    - **With the browser off the guard does not run.** AgEnD attached nothing then, and a Playwright that a person
      added by hand, as the `browser` skill describes, goes on working.
    - Measured on GitHub's Windows machine with Claude Code 2.1.355 and nobody signed in (run 52242439944): six
      reports in seven starts, each with the server connected and its sixteen tools; the seventh start was the one
      without input. A report waited for a server that started 8 seconds late. **Not measured:** a server that
      never comes, and a start with a signed-in account.
    - It does not cover tools that are no browser tools, a tool that a server adds after the report, or a Claude
      Code that reports one list and uses another. And "the whole tree" is what `taskkill /T` finds: it follows
      each program to the ones it started, so a program whose own parent has already ended is not found. The
      browser's server is started by Claude Code itself, so this does not concern it today.
  - **Whether this computer's Claude Code can be given a browser is read from AgEnD's kept detection of the CLIs,
    by one function that both sides use** (`agentBrowserDetection`, in the rule file the shell keeps a copy of).
    AgEnD attaches a browser only on its "yes": Claude Code could run at the last detection, is not signed out,
    and its help named every flag the browser needs. The panel offers On on the same "yes" and otherwise shows the
    agent without On, with what to do: press Detect again (Settings → Runtime, the This PC card) when nothing is
    said yet or the last check failed, update Claude Code when a check that worked did not find a flag, sign in
    when it is signed out. A kept file that is missing, cannot be understood, or lacks a field of its envelope
    counts as "not checked yet", never as a yes. **After an update to this version nothing is said yet, so Detect
    again must be pressed once.** A missing yes for the browser alone leaves an otherwise accepted message intact: it
    runs without a browser. A message that AgEnD refuses for another reason is refused as before, for example for a
    Claude Code that could not run at the last detection, which is also how a signed-out one is written down.
  - **The panel and AgEnD read two snapshots of that detection.** AgEnD keeps the last detection in memory and
    goes on with it when the file could not be written; the panel reads the file whenever it lists the agents.
    After a failed write, a file changed by hand, or one read that went wrong, the two can differ for a while. What
    a person then sees: a row with On whose agent says it has no browser tools (the panel read a yes that AgEnD
    does not have), or a row without On, with "press Detect again", although the last detection was fine (the
    panel could not read what AgEnD has). Neither gives an agent more than AgEnD's own reading allows: that
    reading decides at every message, and On is checked once more after its question. Opening the panel again
    reads the file anew. Detect again renews what AgEnD holds in memory and tries to write the file.
  - Before it attaches anything AgEnD asks the door once, without the secret. A file left by a shell that ended
    hard, with no door behind it, costs the agent nothing: the message runs without a browser.
  - An agent whose work folder is, contains or lies inside `<AgEnD home>/agent-browsers` gets no browser (links are
    resolved first, and a folder that cannot be looked at counts as one that touches): it could write its own file.
    Agents whose names differ only in capital letters get none either, whatever their kind: on Windows the two are
    one folder. The panel shows both without On and with the reason. It asks AgEnD's own rule
    (`src/agent-browser-link.ts`; the shell keeps a copy, held identical by a test), so it offers On only where
    AgEnD gives the browser.
  - One desktop app at a time holds an AgEnD home's agent browsers. Two apps with different data folders can be
    pointed at one home; the second one then removes no file there, offers no On and says why. The holder is
    whoever listens on a name made from the home's real place (a named pipe on Windows, a socket that is no file
    on Linux), which the system takes back when that app ends, however it ends. Whenever it is not clear that this
    app alone holds the home, it does not: a home whose real place cannot be found out is not held. The app sweeps
    nothing at its start but the home it holds; its own data folder is not swept (it can be another app's home).
  - **Not on macOS yet.** macOS has only names that are files, which stay behind when an app ends hard, and two
    apps that each "cleared a leftover" would both hold the home. So no agent browser is offered there, and the
    panel says so. macOS needs a way of its own to hold a home.
  - Off, or the shell going away, while a browser is still starting (On waits up to 45 s for its first page) takes
    that browser down like a started one: it is asked to quit, waited for, and ended if it stays.
  - A message that is sent again gets the sentence about its browser that it got the first time, whatever changed
    since. Which sentence that was is saved with the message.
  - A Windows agent's own name is `windows-<id>`, so its folder is plain letters whatever the person called it. The
    panel and the On question show the given name (`display_name`) with the agent's own name beside it, as in
    "小幫手 (windows-0a1b2c3d)": the given name can be changed, also at the agent's own request, the other cannot. Agents of other kinds whose names
    hold letters a folder cannot safely be made from are not listed; the panel says how many, and that they get no
    browser.
- **Everywhere else, by hand:** start that agent's Playwright MCP with `--config <that file>`. The file's content is
  new at every On, so the agent's tool must be restarted after Off and On.
- **It goes off by itself** when the fleet has stopped or another program answers on its address, when the agent is
  no longer in the fleet, when "Cannot confirm" has lasted three looks (one unreadable look takes no browser away,
  but nothing can be turned on meanwhile), and when the shell quits. When the shell is ended hard (a crash, the Task
  Manager), nothing gets to clean up: the browser ends because its only connection to the shell's helper breaks, and
  the config file stays, with a secret that opens nothing any more, until the shell starts again and deletes it.
  The GitHub Windows run ends the app that way with a browser on and looks for what is left.
- **Which browser.** The installed Chrome, with a profile folder of the agent's own under the shell's data folder.
  Without Chrome, the Chromium named by `agentBrowser.chromium` in the shell's configuration: an absolute path to an
  existing file, or the shell refuses to start and says why. Edge is not used. The person's own browser profile is
  never used: a profile path at or inside one is refused. Both that rule and the search for a Chrome installed for
  one user only read `LOCALAPPDATA` from the app's environment: started from the test folder, whose environment
  names its own folder there, the rule guards that folder and such a Chrome is not found. The agent's profile is
  under the app's own data folder in every case.
- **On a PC managed by a company,** the company's settings for Chrome apply to the agent's profile too: sign-in with
  the Windows account, single sign-on to the company's cloud accounts, extensions that are installed by force. The
  agent's browser can then be signed in as the person without anyone signing in. The first On says so. To see what
  applies, open `chrome://policy` in the person's own Chrome.

### How it is built

- One **helper process** per browser (an Electron utility process) starts the browser and holds its "door". Its
  environment is picked by name (PATH, HOME, the display, the language): no token or key that happens to be in the
  shell's environment reaches a browser. The shell's main process listens on nothing and never holds a browser's
  secret.
- The browser is started with `--remote-debugging-pipe`: it has **no debugging port** at all.
- The **door** is a WebSocket on 127.0.0.1, on a port the system picks, that passes the protocol on to the pipe. It
  wants a secret in a header, refuses anything that comes with a web page's `Origin`, serves one client at a time,
  and has no page listing. The secret is new at every On and exists in one place: the agent's config file, readable
  by its owner only, deleted at Off. It is never in a command line, a log or a message between processes.
- The panel is the shell's own page. The dashboard's page has no bridge to the shell, so it cannot turn a browser on
  and never sees a path. The shell's page can send an agent's name and "on" or "off"; whether that agent exists,
  whether its fleet is proven, and where its file is are decided in the main process. The agents' names are read
  from the fleet's `fleet.yaml` only while the shell says "Running".

### What this does and does not keep apart

**An agent that works around its tool can read and write the person's files, even with `file://` blocked.** The
browser runs as the person, and the protocol that drives it controls everything about it. The first On says so.

- **Who should get a browser:** only an agent that may already use this computer with the person's own rights. For
  an agent whose file access is limited, turning on a browser removes that limit.
- **A condition for shipping, which this prototype does not meet:** agents with limited file access get a browser
  only when it runs with fewer rights than the person (another user, a container, the system's own sandboxing).

- **Kept out:** web pages (they cannot send the header, and carry an `Origin`), other users of the computer (the
  file's mode), and the dashboard. The file's mode keeps other users out on Linux and macOS only. On Windows a mode
  protects nothing: there it rests on the permissions of the folder the file is in, which is why AgEnD's home must stay
  inside the person's profile. On Windows the agent browser has been turned on and off with the installed Chrome on
  GitHub's Windows machine, and used by a stand-in for Claude Code through AgEnD (S-467).
- **The dashboard: its session is kept out, its address is not.** The dashboard's session is in the app's own cookie
  jar, in the app's own process. An agent's browser is another program, with a profile of its own. A test in the
  container suite takes an agent's door and its secret while the app's dashboard is open and signed in, and looks,
  with the whole protocol, for three things: a page of the dashboard, a cookie with its session's name or value,
  and the app's own page. It finds none, and it finds each of them once one is put there on purpose (S-425).
  **Loopback is not closed to an agent's browser,** so the dashboard's address opens there like any site on this
  computer. It is answered there as a stranger and shown the sign-in page; a made-up cookie under the session's name
  signs nobody in. **The sign-in page is no wall** against an agent that reads the person's files: such an agent can
  read the fleet's web token from disk, as any program of that person can, and sign in with it at that address
  itself (see "What these limits do not do", above).
- **What a real Claude Code is offered has been shown once, without a sign-in.** Claude Code 2.1.355, started on
  GitHub's Windows machine with the arguments AgEnD builds for an agent with a browser, and with nobody signed in,
  reported its tools at its start: exactly the sixteen allowed browser tools, none of the nine denied ones, and
  the browser's server as connected (run 52231425515, on a side branch that holds this code unchanged; behind the
  door stood a stand-in, not a browser). It then ended with "Not logged in". What AgEnD relies on for a signed-in
  start is narrow: that the nine names it passes as `--disallowedTools` stay denied whatever an account's or an
  organisation's settings say. Claude Code's page on permissions says so, as read on 2026-12-28: "If a tool is
  denied at any level, no other level can allow it", and "`--disallowedTools` can add restrictions beyond what
  managed settings define". The page names no version, and an older Claude Code may differ. On settings that an
  organisation delivers from a server, the same page says: "Server-managed settings are a client-side control",
  and points to cases where a session does not apply them.
  **Not shown in any run:** a signed-in start, a model's own turn, the real Claude Code behind AgEnD's own worker
  (the worker's way to those arguments is shown with the stand-in, the arguments' effect with the real program,
  never the two together), and a real Claude Code using a real page.
- **Between an agent's messages nobody holds the door.** An agent that runs once per message is connected only while
  a message runs; the door refuses a second caller only then. In between, any program of this person that reads the
  file can use that browser.
- **The agent's own answer tools stay open while it browses.** A page that misleads the agent can also make it send
  messages through AgEnD.
- **Not kept apart: programs of the same person.** Anything that runs as the person, another agent included, can read
  an agent's config file and use its browser. Each agent has its own browser, profile and cookies, but that is order,
  not a wall.
- **No "Read only".** An agent with this browser can click, type and send. The tool's read-only switches are the
  agent's own to set.
- **Websites and this computer's services are reachable.** As an experiment, a guard was built that refuses private
  addresses (in the protocol relay, and with a filtering proxy for the browser's own requests). In the container test,
  nine ways of reaching a local service worked without it and none with it. That part is **not switched on** in the shell:
  agents are often meant to test a service on this computer. Whether to offer it is an open decision.
- **Local files.** Three things stand between an agent and a file on this computer, none of them a wall:
  the agent's own tool refuses `file://` addresses by default, and the shell's config file never lifts that; the
  door **always** refuses a command that carries a `file:` address in any parameter that holds an address, guard or
  no guard, reading the address as the browser reads it (tabs and line breaks dropped, control characters cut from
  both ends, any number of `view-source:` in front), and lets the commands that open a page (`Page.navigate`,
  `Target.createTarget`) open only `http:`, `https:` and `about:blank` (a new tab opened at a file's address does show its content, through a door that refuses nothing); and
  the browser itself refuses a page that tries to go to a file.
- **What that does not stop, measured in the container test** through every door, the guard included. All three
  take a file's path, not an address, so no rule about addresses sees them:
  - **Read, the file field:** `DOM.setFileInputFiles` put a file of the computer into a page's file field, and the
    page's script read its content. Playwright's own upload uses this command, so it is not refused.
  - **Read, a drag:** `Input.dispatchDragEvent` with a file's path, dropped on a page, and the page's script read it.
  - **Write, the download folder:** `Browser.setDownloadBehavior` named a folder, and a page's download was written
    there under the name the page gave it. That is how writing leads to full rights: a file placed in a folder that
    is run at sign-in runs as the person. Playwright sets this folder itself when it connects.
  One more command that takes an address, `Network.loadNetworkResource`, is refused for a `file:` address by the
  browser itself, and by the door before that.
- **What the door refuses is written down:** the command's name and the door's own sentence, never its parameters,
  in `door.log` next to the agent's config file, new at every On. A tool that hangs because the door refused
  something can be explained from it. Playwright's own tool is refused nothing in normal use; its most deeply nested
  command in the test went 32 levels deep and held 156 values (the door refuses a command above 200,000 values, and
  none for its depth).
- **What the door passes on is what it read.** Each command is taken apart, judged, and written out again before it
  goes to the browser; anything that is not a command is dropped. The browser never gets the client's own bytes, so
  it cannot read a message differently from how it was judged.

## Build and test

```sh
npm ci            # in this folder; Electron 45.8.2 is pinned
node node_modules/electron/install.js   # fetches Electron's program; electron@45 no longer does that at install
npm run build
npm test          # unit tests, no Electron and no fleet
```

The end-to-end test starts real fleets and a real Electron, so it **runs only inside a container** and refuses to run
anywhere else. It needs the repository built (`npm ci && npm run build` at the root) and Docker:

```sh
npm run test:e2e  # test/e2e/docker-run.sh; results and screenshots in out/e2e/
```

The agent-browser suite drives a real Chromium, which is not in the repository. It is the build that the pinned
Playwright MCP is made for (Chrome for Testing 159.0.8154.6, Playwright's Chromium 1255). Download it once, check
it, and unpack it into the ignored folder `.browsers/`:

```sh
curl -fL -o chrome-linux64.zip https://cdn.playwright.dev/builds/cft/159.0.8154.6/linux64/chrome-linux64.zip
echo "370601106c1b5619aae5f06f7a3fdc60836486135934779461e2a208d777f596  chrome-linux64.zip" | sha256sum -c
mkdir -p .browsers/chromium-1255 && unzip -q chrome-linux64.zip -d .browsers/chromium-1255
```

`npm run test:e2e -- shell` runs the window suite alone and needs no Chromium, but then skips the browser panel and
says so; `-- browser` runs the agent-browser suite alone; without a word, both run.

The agent-browser suite shows, with a real Chromium and a real Playwright MCP: a browser per agent with no debugging
port and its sandbox on; the door's refusals; separate cookies and tabs per agent; Off; and the address experiment.
The window suite's panel part shows: the question before the first On, On and Off in the panel, Off for one agent
leaving the other's browser running, a leaving agent, "Cannot confirm" short and lasting, and that quitting the shell
leaves no browser and no config file behind.

The container has no network but loopback and none of this computer's home. It sees only the built parts the run
reads, read-only, and can write only to `out/e2e/`. It has no capabilities and is removed when the run ends.

Its syscall filter is `test/e2e/seccomp-chromium.json`: Docker's default profile with one rule added, which allows
`clone`, `unshare` and `chroot` without container capabilities. Chromium's own sandbox is built on those three calls;
under Docker's default filter Electron runs only with `--no-sandbox`, which the shell refuses by design.

- Base: `vendor/github.com/moby/profiles/seccomp/default.json` in moby/moby at commit
  `70efc0e31da3a115fc87574d1b786fa2b867c346` (tag `docker-v29.9.3`),
  SHA-256 `785b2429264afba4d594320337cb17f144f3c7d51585f9805eef72e28f4f9334`.
- The added rule follows the one Playwright's Chromium profile adds ("Allow create user namespaces":
  `clone`, `setns`, `unshare`; `utils/docker/seccomp_profile.json` in microsoft/playwright at commit
  `ae935a43d9e376e4759548f6b3c6905c7b282333`). `setns` is left out: Chromium does not call it. `chroot` is added because
  this container drops every capability, and Docker's default allows `chroot` only with `CAP_SYS_CHROOT`. Playwright's
  file itself is not used: it is a 2020 copy of Docker's default and also allows `io_uring` and every socket family.
- To check: `diff` the base file against ours shows the one rule and nothing else. In it, two scratch fleets go through
AgEnD's scratch-run gate (`src/e2e-isolation.ts`), and the test shows: a look-alike program on the fleet's address,
with a leftover pid file whose number is a living unrelated process, is not taken for the fleet and is sent no sign-in data;
Start, state and the signed-in dashboard; closing the window leaves the fleet running; a Stop that AgEnD refuses
leaves it running, with the reason readable in a row of its own above the dashboard, also in the smallest window
with a long folder name; a new shell finds it and needs no new code; Stop
stops that fleet and not the other; the window's limits; the refused switches; and that no token or code is in any
command line, log, output or file of the shell.

## Not in M1

The install choice between WSL and native Windows (M4), writing the browser's config into an agent's CLI, packaging, signing, automatic
updates, a tray icon, and starting the fleet when the shell opens. macOS is untested: the shell has no menu, and
on macOS copy and paste shortcuts need one.
