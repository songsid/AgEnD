// Linked only into the acceptance bundle by the test's esbuild resolver.
import { readFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { linuxServiceWorker } from "../../../src/linux-runtime-connection.js";

const file = (folder: string) => join(folder, "fixture.json");
export const installedWorker = linuxServiceWorker({
  read(folder) {
    if (!existsSync(file(folder))) return;
    return JSON.parse(readFileSync(file(folder), "utf8"));
  },
  disconnect(folder) { unlinkSync(file(folder)); },
}, (url, options) => {
  if (url.protocol !== "wss:" || url.hostname !== "127.0.0.1" || !url.port ||
      url.pathname !== "/runtime/v1/connect" || options.followRedirects !== false ||
      options.rejectUnauthorized !== true || options.maxPayload !== 160 * 1024 ||
      options.handshakeTimeout !== 10_000 || options.perMessageDeflate !== false)
    throw Error("unexpected-dial");
  // Only the fixture maps the verified connection parameters to plain loopback.
  url.protocol = "ws:";
  return new WebSocket(url, options);
});
