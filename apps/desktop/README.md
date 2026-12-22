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
`fleet stop` signals whatever number is there. So the shell proves the fleet. All of these must hold at the moment of
the look:

- `fleet.lock` is a fleet's record (not an update's or the setup page's) and names a living process of this person;
- that process's command line is a fleet start, as AgEnD checks its own lock (`src/fleet-lock.ts`);
- `fleet.pid`, when it exists, names the same process. A pid file that names another living program, of any kind,
  contradicts the lock: that is "Cannot confirm";
- and the process is tied to this fleet: it holds the listening socket on the fleet's address, or this shell started
  it itself and it is still running. Once tied, the same lock record and the same process stay tied through a look
  that gets no answer. "The same process" is told by its identity (on Linux its start tick), never by its id alone,
  and when the shell's own child ends, everything known about it ends too.
- and the lock record is not one the shell knows to be a leftover. A record whose process was seen gone, ended as
  the shell's own child, or turned out to be another process under the same id is never proven again, not even by a
  process that holds the fleet's address: another fleet that was given the old id and the old port would pass that
  test. Only a new lock record, which every fleet start writes, can be tied afresh. Until then: "Cannot confirm".

No clock is compared: a laptop's clock jumps when it wakes up, and a proof must not fail for that. The start tick is
only ever compared with an earlier reading of itself.

The web token and the session cookie go only to an address whose listening socket that process holds, proven by a
look taken immediately before. Stop is sent only for a fleet proven this way, and the proof is taken once more right
before the command.

What the shell shows when this does not hold:

- **Starting**, without Start or Stop: a fleet process holds the lock and nothing listens yet (someone else is
  starting it).
- **Not this fleet**: something answers on the fleet's address and it is not the process that holds the lock.
- **Cannot confirm**, with the reason: something holds the folder that cannot be shown to be a fleet, or this system
  cannot tell who listens. Neither Start nor Stop, and no dashboard.
- When the leftover files clearly belong to a fleet that is gone (the id is now some other program), they are
  ignored and Start works.

What this proof cannot tell: a shell knows a lock record to be a leftover only if it was running when that fleet
ended. A shell opened afterwards has only the files. If, at that moment, another fleet of this person happens to
have the dead fleet's process id and to listen on its port, the files and the socket both fit, and the shell takes it
for this fleet. Closing that needs the fleet to prove itself with something only its own folder holds; that is
planned with the Windows work (M4) and not built here.

A second case of the same kind, found in review and left for M4 too: after the shell has verified its fleet, one
look that cannot be settled (the process's command line or identity cannot be read) clears what the shell remembered
about it. If the fleet then crashes, and another fleet gets both its process id and its port before the next look,
the shell takes that fleet for its own.

Both cases need a process id to come back, and that is less rare than chance suggests: after a restart of the
computer, services start in the same order, so the same programs tend to get the same ids again.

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
- Proving that the fleet's own process holds the listening socket works on Linux only (it reads `/proc`). On another
  system the shell shows "Cannot confirm" and opens no dashboard. M4 adds the proof for each place a daemon can run.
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

## Build and test

```sh
npm ci            # in this folder; Electron 45.8.2 is pinned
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

`npm run test:e2e -- shell` runs the window suite alone and needs no Chromium; `-- browser` runs the agent-browser
suite alone.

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
with a leftover pid file whose number is a living unrelated process, is not taken for the fleet and is sent nothing;
Start, state and the signed-in dashboard; closing the window leaves the fleet running; a Stop that AgEnD refuses
leaves it running, with the reason readable in a row of its own above the dashboard, also in the smallest window
with a long folder name; a new shell finds it and needs no new code; Stop
stops that fleet and not the other; the window's limits; the refused switches; and that no token or code is in any
command line, log, output or file of the shell.

## Not in M1

The install choice between WSL and native Windows (M4), the agent browser (M2), packaging, signing, automatic
updates, a tray icon, and starting the fleet when the shell opens. macOS is untested: the shell has no menu, and
on macOS copy and paste shortcuts need one.
