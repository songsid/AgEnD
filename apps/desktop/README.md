# AgEnD desktop shell (3.0 prototype, M1)

A desktop window around the AgEnD daemon. It shows whether the fleet is running, starts it, stops it, and shows the
dashboard already signed in. It is a prototype on `exp/agend3`: not packaged, not signed, not published.

Plan and reasons for Electron: task board card M-5204. This folder is M1 (S-423).

## What it does

- **State.** Stopped, starting, running, stopping, a problem, or "not this fleet". The state is read from the daemon
  every time, never remembered, because the fleet outlives the shell: it may have been started in a terminal or by
  the installed service.
- **Start.** Runs AgEnD's own `fleet start` as a process of its own, on AgEnD's own Node. The shell asks the `agend`
  launcher which Node and CLI the install uses (`agend --agend-select-json`); the daemon never runs on Electron.
- **Stop.** After a confirmation, runs AgEnD's own `fleet stop` for the folder the shell is pointed at. It is offered
  only while that fleet's own process is seen alive.
- **Dashboard.** When the fleet is running, the dashboard opens below the bar, signed in. The shell asks the running
  fleet for a one-time code, as `agend web` does, and gives it to the dashboard's own sign-in page.
- **Closing the window** quits the shell. The fleet keeps running. Open the shell again and it finds it.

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
- **The dashboard** is a separate view with a session of its own and no preload: it cannot call the shell. Its top
  frame stays on `http://127.0.0.1:<port>`. A link elsewhere opens in the system browser. It opens no windows. It is
  given one permission, writing to the clipboard.
- **No debugging port.** The shell refuses to start with `--remote-debugging-port` (and `-pipe`, `-address`),
  `--inspect*`, `--no-sandbox`, `--disable-web-security`, `--log-net-log` or `--load-extension`, on the command line or
  in `NODE_OPTIONS`. A debugging port would let another program read and drive the signed-in dashboard. The browser
  that agents get in M2 is a separate process with its own profile for this reason.
- **The sign-in code and the web token.** The token is read from the fleet's `web.token` and sent in a request header.
  The code goes to the sign-in page in a URL fragment, by an in-process call. Neither is ever an argument of a
  command, in a log, or in an error text. The dashboard view stays hidden until its address no longer carries a code.

### What these limits do not do

- They do not keep out another program running as the same person. Such a program can read `web.token` from disk.
  The limits protect against web pages, mistakes and accidental exposure.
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

On the shared development host a container run waits for the coordinator's GO and runs under `agend-lock rig --`.

The container has no network but loopback and none of this computer's home. It sees only the built parts the run
reads, read-only, and can write only to `out/e2e/`. In it, two scratch fleets go through
AgEnD's scratch-run gate (`src/e2e-isolation.ts`), and the test shows: Start, state and the signed-in dashboard;
closing the window leaves the fleet running; a new shell finds it and needs no new code; Stop stops that fleet and
not the other; the window's limits; the refused switches; and that no token or code is in any command line, log,
output or file of the shell.

## Not in M1

The install choice between WSL and native Windows (M4), the agent browser (M2), packaging, signing, automatic
updates, a tray icon, and starting the fleet when the shell opens.
