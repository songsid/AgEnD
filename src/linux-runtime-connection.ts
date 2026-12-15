/** Target-side foreground lifecycle. Only an installed, local pairing source
 * can supply the endpoint, identity and CLI policy. Nothing here enrolls a
 * user or starts a listener. A service run owns one journal across reconnects. */
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket, type ClientOptions } from "ws";
import { RUNTIME_CONNECT_PATH } from "./runtime-protocol.js";
import { linuxMachineId } from "./linux-runtime-identity.js";
import { launcherIssue } from "./linux-runtime-launcher.js";
import type { LinuxPolicy } from "./linux-runtime-readiness.js";
import type { LinuxServiceEnv } from "./linux-runtime-service.js";
import { LinuxTurns } from "./linux-runtime-turns.js";
import { LinuxTurnWorker } from "./linux-runtime-worker.js";

interface Pairing {
  origin: string;
  credential: string;
  policy: LinuxPolicy;
}

interface LocalBinding {
  read(folder: string): Pairing | undefined;
  disconnect(folder: string): void;
}

type Dial = (url: URL, options: ClientOptions) => WebSocket;

function endpoint(pair: Pairing) {
  const url = new URL(pair.origin);
  if (url.protocol !== "https:" || url.username || url.password ||
      (pair.origin !== url.origin && pair.origin !== url.origin + "/") ||
      !/^[a-f0-9]{64}$/.test(pair.credential) || !linuxMachineId(pair.policy.machineId))
    throw Error("unavailable");
  url.protocol = "wss:";
  url.pathname = RUNTIME_CONNECT_PATH;
  return url;
}

// An old worker displaced by another instance also receives 1008. Stop it
// without destroying the local pairing or trying to replace its successor.
function session(worker: LinuxTurnWorker, pair: Pairing, environment: "native" | "wsl2",
  signal: AbortSignal, dial: Dial) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = dial(endpoint(pair), {
      headers: { Authorization: "Bearer linux." + pair.credential },
      followRedirects: false, rejectUnauthorized: true, handshakeTimeout: 10_000,
      maxPayload: 160 * 1024, perMessageDeflate: false,
    });
    let refused = false;
    let detach: (() => void) | undefined;
    const stop = () => {
      detach?.();
      socket.terminate();
    };
    // Fleet pings every 15 seconds. A half-open link must eventually drop,
    // even when a suspended target misses the TCP close.
    const watchdog = setTimeout(stop, 45_000);
    socket.on("ping", () => watchdog.refresh());
    socket.on("error", stop);
    socket.once("unexpected-response", (_, response) => {
      const status = response.statusCode ?? 0;
      refused = status === 401 || status === 403 || (status >= 300 && status < 400);
      response.destroy();
      stop();
    });
    socket.once("open", () => {
      if (signal.aborted) return stop();
      try { detach = worker.attach(socket, environment); }
      catch { refused = true; stop(); }
    });
    socket.once("close", code => {
      clearTimeout(watchdog);
      signal.removeEventListener("abort", stop);
      detach?.();
      if (signal.aborted) resolve(false);
      else if (refused || code === 1008) reject(Error("unavailable"));
      else resolve(true);
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}

export function linuxServiceWorker(binding: LocalBinding,
  dial: Dial = (url, options) => new WebSocket(url, options)): NonNullable<LinuxServiceEnv["worker"]> {
  return {
    diagnose(folder) {
      const accounts = binding.read(folder)?.policy.accounts ?? [];
      return accounts.flatMap(account => {
        const reason = launcherIssue(account, "doctor");
        return reason ? [{ backend: account.backend, reason }] : [];
      });
    },
    ready(folder) {
      const pair = binding.read(folder);
      if (!pair) return false;
      endpoint(pair);
      return true;
    },
    disconnect(folder) { binding.disconnect(folder); },
    async run(folder, environment) {
      const pair = binding.read(folder);
      if (!pair) throw Error("unavailable");
      endpoint(pair);
      const turns = new LinuxTurns(folder, pair.policy.machineId);
      const worker = new LinuxTurnWorker(turns, pair.policy);
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        let backoff = 1000;
        while (!controller.signal.aborted) {
          const since = performance.now();
          if (!await session(worker, pair, environment, controller.signal, dial)) break;
          if (performance.now() - since >= 60_000) backoff = 1000;
          try { await delay(backoff, undefined, { signal: controller.signal }); }
          catch (error) { if (!controller.signal.aborted) throw error; }
          backoff = Math.min(30_000, backoff * 2);
        }
      } finally {
        await worker.drain();
        turns.close();
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    },
  };
}
