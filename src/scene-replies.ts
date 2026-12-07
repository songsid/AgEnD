import { randomUUID } from "node:crypto";

export type SceneReplyKind = "action" | "state";
type Request = {
  session: string;
  agent: string;
  kind: SceneReplyKind;
  current(): boolean;
  finish(result: SceneReply | null): void;
};

export type SceneReply = { kind: "action"; ok: boolean } | { kind: "state"; data: Record<string, unknown> };

/** Match sandbox acknowledgments to one host-created request, scoped to its session and operation. */
export class SceneReplies {
  private readonly pending = new Map<string, Request>();

  constructor(private readonly timeoutMs = 2_000, private readonly maxPerSession = 8) {}

  open(session: string, agent: string, kind: SceneReplyKind, current = () => true): { request: string; result: Promise<SceneReply | null> } | null {
    let count = 0;
    for (const item of this.pending.values()) {
      if (item.session !== session) continue;
      if (item.agent === agent && item.kind === kind) return null;
      count++;
    }
    if (count >= this.maxPerSession) return null;
    const request = randomUUID();
    const result = new Promise<SceneReply | null>(resolve => {
      const timer = setTimeout(() => finish(null), this.timeoutMs);
      timer.unref?.();
      const finish = (reply: SceneReply | null) => {
        clearTimeout(timer);
        this.pending.delete(request);
        resolve(reply);
      };
      this.pending.set(request, { session, agent, kind, current, finish });
    });
    return { request, result };
  }

  hasCurrent(session: string, request: string): boolean {
    const item = this.pending.get(request);
    return Boolean(item && item.session === session && item.current());
  }

  receive(session: string, request: unknown, reply: SceneReply, allowed: (agent: string) => boolean): boolean {
    const item = typeof request === "string" ? this.pending.get(request) : undefined;
    if (!item || item.session !== session || item.kind !== reply.kind || !item.current() || !allowed(item.agent)) return false;
    item.finish(reply);
    return true;
  }

  cancel(match: (session: string, agent: string, kind: SceneReplyKind) => boolean): void {
    for (const item of this.pending.values()) {
      if (match(item.session, item.agent, item.kind)) item.finish(null);
    }
  }
}
