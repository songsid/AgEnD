import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { gatewayRequestContext } from "./web-request-context.js";

type Method = "code" | "authenticator";
type Reason = "invalid" | "guest" | "paused";
type Failure = { at: number; address: string | null; publicLink: boolean; method: Method; reason: Reason };
const WEEK = 7 * 86_400_000;
const MINUTE = 60_000;

function ip(value: unknown): string | null {
  // isIP also accepts scoped IPv6. Never retain an arbitrary zone or a list of forwarded values.
  return typeof value === "string" && !value.includes("%") && isIP(value) ? value : null;
}

/** Fleet-local evidence only. Never use a forwarded address for authorization or rate limits. */
export class WebSigninFailures {
  private rows: Failure[] = [];
  private readonly groups = new Map<string, Failure & { count: number }>();
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(private readonly log: (summary: { groups: Array<Failure & { count: number }> }) => void) {}

  record(req: IncomingMessage, method: Method, reason: Reason): void {
    // Only createPublicWebGateway binds this marker, on the named or quick tunnel listener.
    const publicLink = !!gatewayRequestContext(req);
    const address = (publicLink ? ip(req.headers["cf-connecting-ip"]) : null) ?? ip(req.socket?.remoteAddress);
    const at = Date.now();
    const row = { at, address, publicLink, method, reason };
    this.rows.unshift(row);
    if (this.rows.length > 100) this.rows.pop();
    if (!this.expiry) this.scheduleExpiry();

    // A new IP cannot create a new bucket. Keep one sample per surface, method and reason.
    const key = [publicLink, method, reason].join("/");
    const group = this.groups.get(key);
    if (group) group.count++;
    else this.groups.set(key, { ...row, count: 1 });
    this.timer ??= setTimeout(() => this.flush(), MINUTE - at % MINUTE).unref();
  }

  recent(): Failure[] {
    const cutoff = Date.now() - WEEK;
    return this.rows.filter(row => row.at > cutoff);
  }

  private scheduleExpiry(): void {
    const oldest = this.rows.at(-1);
    if (!oldest) return;
    this.expiry = setTimeout(() => {
      this.expiry = undefined;
      this.rows = this.recent();
      this.scheduleExpiry();
    }, Math.max(1, oldest.at + WEEK - Date.now())).unref();
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.groups.size) return;
    const groups = [...this.groups.values()];
    this.groups.clear();
    this.log({ groups });
  }
}
