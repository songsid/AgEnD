/**
 * The one way the shell's main process talks HTTP to the fleet: straight to 127.0.0.1, never through a proxy.
 *
 * Two of these requests carry a credential (the web token in a header, the session cookie). Node's `fetch` and its
 * global agents can be told by the environment to use a proxy (`NODE_USE_ENV_PROXY`, `HTTP_PROXY`), and the header
 * would travel with the request. So this uses `node:http` with an agent of its own that has no proxy setting, and it
 * refuses any address that is not plain `http://127.0.0.1:<port>`: a mistake in a caller cannot send a credential
 * anywhere else. Redirects are not followed; the status and body of the first answer are returned as they are.
 *
 * `timeoutMs` is a deadline for the whole exchange, headers and body: an answer that keeps trickling in is cut off
 * like one that never starts. The shell looks at the fleet through this, and a look that never ends would hold up
 * every later look and both buttons.
 */
import { Agent, request, type ClientRequest } from "node:http";

export interface LoopbackResponse {
  status: number;
  /** The body as text, at most `MAX_BODY` bytes of it. */
  text: string;
}

export interface LoopbackInit {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** A small body, sent as it is, with its length. */
  body?: string;
  timeoutMs: number;
}

export type LoopbackRequest = (url: string, init: LoopbackInit) => Promise<LoopbackResponse>;

const MAX_BODY = 256 * 1024;
/** No proxy, no connection kept: each request is its own short connection. */
const direct = new Agent({ keepAlive: false });

/** `http://127.0.0.1[:port]/path` and nothing else: no other host, no other scheme, no credentials in the address. */
export function loopbackTarget(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("not a URL");
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.username !== "" || parsed.password !== "") {
    throw new Error("not a loopback address");
  }
  return parsed;
}

export const loopbackRequest: LoopbackRequest = (url, init) => new Promise((resolve, reject) => {
  let target: URL;
  try {
    target = loopbackTarget(url);
  } catch (err) {
    reject(err as Error);
    return;
  }
  // Errors are named by class only: an error text from the network stack is never passed on.
  let settled = false;
  let deadline: NodeJS.Timeout | undefined;
  const fail = (name: string): void => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    reject(Object.assign(new Error(name), { name }));
  };
  let req: ClientRequest;
  try {
    req = request({
      agent: direct,
      host: "127.0.0.1",
      port: target.port === "" ? 80 : Number(target.port),
      path: `${target.pathname}${target.search}`,
      method: init.method ?? "GET",
      headers: { ...init.headers, ...(init.body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(init.body)) }) },
      timeout: init.timeoutMs,
    }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_BODY) chunks.push(chunk);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf-8") });
      });
      res.on("error", () => fail("ResponseError"));
    });
  } catch {
    // `request()` itself refuses some input at once, a header value with a line break for one. Nothing was sent, and
    // no timer is running yet: the deadline below is armed only once there is a request for it to end.
    fail("RequestError");
    return;
  }
  const started = req;
  deadline = setTimeout(() => {
    started.destroy();
    fail("TimeoutError");
  }, init.timeoutMs);
  try {
    req.on("timeout", () => {
      started.destroy();
      fail("TimeoutError");
    });
    req.on("error", () => fail("ConnectionError"));
    req.end(init.body);
  } catch {
    // Sending failed on the spot: end the request, and with `fail` the deadline too.
    started.destroy();
    fail("RequestError");
  }
});
