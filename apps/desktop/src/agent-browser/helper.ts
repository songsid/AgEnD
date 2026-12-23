/**
 * The helper process of one agent's browser. The shell starts one of these per agent that is turned on, and it is
 * here, not in the shell's main process, that the browser is started, its pipe is held and the door listens. The
 * shell's main process therefore listens on nothing and never holds a way into any browser: it only sends this
 * process "start" and "stop", and hears "started", "failed" or "ended".
 *
 * Nothing secret crosses that channel in either direction: the helper reports the path of the agent's config file,
 * never the secret in it.
 *
 * It runs as an Electron utility process in the shell (messages on `process.parentPort`), and as a plain Node child
 * in the tests (`process.send`). When its parent goes away it stops the browser and exits: an agent's browser never
 * outlives the shell.
 */
import { homedir } from "node:os";
import type { BrowserChoice } from "./browser-path.js";
import type { FilterOptions } from "./cdp-filter.js";
import { AgentBrowserSession } from "./session.js";

export interface StartMessage {
  type: "start";
  agent: string;
  dataDir: string;
  /** S-467: where the config file goes instead, in AgEnD's home. */
  linkDir?: string;
  browser: BrowserChoice;
  guardPrivate?: FilterOptions;
}
export type ToHelper = StartMessage | { type: "stop" };
export type FromHelper =
  | { type: "started"; agent: string; configPath: string; profileDir: string }
  /** `message` is written in this app: it never quotes a path, an address or a secret it was not given by the shell. */
  | { type: "failed"; agent: string; message: string }
  | { type: "ended"; agent: string };

interface Channel {
  send(message: FromHelper): void;
  onMessage(listener: (message: unknown) => void): void;
  onParentGone(listener: () => void): void;
}

interface ParentPort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { data: unknown }) => void): void;
}

function channel(): Channel {
  const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
  if (port !== undefined) {
    return {
      send: message => port.postMessage(message),
      onMessage: listener => port.on("message", event => listener(event.data)),
      // A utility process is ended by Electron with its parent; the exit handlers below still run on SIGTERM.
      onParentGone: listener => { process.once("SIGTERM", listener); },
    };
  }
  return {
    send: message => { if (process.connected) process.send?.(message); },
    onMessage: listener => { process.on("message", listener); },
    onParentGone: listener => { process.once("disconnect", listener); process.once("SIGTERM", listener); },
  };
}

function isStart(message: unknown): message is StartMessage {
  const fields = message as Partial<StartMessage> | null;
  return typeof fields === "object" && fields !== null && fields.type === "start" && typeof fields.agent === "string" && typeof fields.dataDir === "string" && (fields.linkDir === undefined || typeof fields.linkDir === "string")
    && typeof fields.browser === "object" && fields.browser !== null && typeof fields.browser.path === "string" && (fields.browser.kind === "chrome" || fields.browser.kind === "chromium");
}

export function runHelper(): void {
  const link = channel();
  let session: AgentBrowserSession | null = null;
  let agent = "";
  let ending = false;
  /** A start that is still under way: the browser is running, and the session does not exist yet. */
  let starting: Promise<void> | null = null;
  const cancelStart = new AbortController();

  const end = async (): Promise<void> => {
    if (ending) return;
    ending = true;
    // A browser that is still starting is a running browser. Its start is cancelled and waited for: the start takes
    // the browser down in the usual order (asked to quit, waited for, ended) before it gives up. Only then is
    // "ended" true. Leaving at once would leave the browser to notice by itself that nobody is there.
    cancelStart.abort();
    await starting?.catch(() => undefined);
    await session?.stop().catch(() => undefined);
    link.send({ type: "ended", agent });
    process.exit(0);
  };

  link.onParentGone(() => { void end(); });
  link.onMessage(message => {
    if (typeof message === "object" && message !== null && (message as { type?: unknown }).type === "stop") {
      void end();
      return;
    }
    if (!isStart(message) || session !== null || agent !== "") return;       // one browser per helper, started once
    agent = message.agent;
    starting = AgentBrowserSession.start({
      cancel: cancelStart.signal,
      agent: message.agent,
      dataDir: message.dataDir,
      ...(message.linkDir === undefined ? {} : { linkDir: message.linkDir }),
      browser: message.browser,
      host: { platform: process.platform, env: process.env, homedir: homedir() },
      ...(message.guardPrivate === undefined ? {} : { guardPrivate: message.guardPrivate }),
    }).then(started => {
      session = started;
      // The person closed the browser's window, or it crashed: the session is over, and so is this helper.
      started.onEnd = () => { void end(); };
      if (ending) return;                                   // `end` waits for this start, and stops the session itself
      link.send({ type: "started", agent, configPath: started.configPath, profileDir: started.profileDir });
    }, (err: unknown) => {
      if (ending) return;                                   // cancelled by `end`, which reports "ended"
      // Only this app's own words for the known refusals; anything else could quote what it was given.
      const text = err instanceof Error ? err.message : "";
      const known = /^(not an agent name|The browser did not show a page|an agent's browser profile cannot be one of the person's own browser profiles|the data folder must be an absolute, normalised path)$/.test(text);
      link.send({ type: "failed", agent, message: known ? text : "The browser could not be started" });
      process.exit(1);
    });
  });
}

// Started as a process of its own, never imported for its side effect by accident.
if (process.argv.includes("--agend-agent-browser-helper")) runHelper();
