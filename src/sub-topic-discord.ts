import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";
import type { DiscordSubTopic, DiscordThreadTarget } from "./channel/adapters/discord-sub-topic.js";
import type { InboundMessage } from "./channel/types.js";

export interface ChildRoute extends DiscordThreadTarget {
  generation: string;
  adapter: string;
  title: string;
  reopened?: string;
  url?: string;
  port: DiscordSubTopic;
  /** Eligibility of this exact adapter and child, including its open/archived state. */
  current(): boolean;
}
interface Binding extends DiscordThreadTarget {
  generation: string;
  adapter: string;
  opening?: number;
  posting?: number;
  first?: string;
  closed?: boolean;
  reopened?: string;
  closing?: number;
  notice?: string;
  seen: string[];
}
function nonce(b: Binding, id: string) {
  return createHash("sha256").update(JSON.stringify([b.generation, b.adapter, b.guild, b.channel, id])).digest("hex").slice(0, 18);
}
function matches(b: Binding, r: ChildRoute) {
  return b.generation === r.generation && b.adapter === r.adapter && b.guild === r.guild && b.channel === r.channel;
}

/** A separate file so a Discord outage or a failed binding write cannot block a web start.
 * Only ids, never message bodies. The Fleet owns this file and serializes operations per child. */
export class SubTopicDiscord {
  private bindings = new Map<string, Binding>();
  private pending = new Map<string, Promise<void>>();
  private count = new Map<string, number>();
  private paused = new Set<string>();
  private broken = false;

  constructor(private file: string, private changed: () => void) {
    try {
      const rows: [string, Binding][] = JSON.parse(readFileSync(file, "utf8"));
      for (const [name, b] of rows) {
        if (!name || !b.generation || !b.adapter || !b.guild || !b.channel || !Array.isArray(b.seen)) throw Error("invalid binding");
        this.bindings.set(name, b);
      }
    } catch (err) {
      // A damaged ledger must not cause a second starter for every child.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.broken = true;
    }
  }

  private save() {
    try { atomicWriteFileSync(this.file, JSON.stringify([...this.bindings]), { mode: 0o600 }); }
    catch (err) { this.broken = true; throw err; }
  }

  isPaused(name: string) { return this.broken || this.paused.has(name); }

  /** Observe the existing start event without issuing another Discord request. */
  async threadReady(name: string, route: ChildRoute): Promise<boolean> {
    const pending = this.pending.get(name);
    if (pending) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([pending, new Promise<void>(resolve => { timeout = setTimeout(resolve, 8000); })]);
      } finally { clearTimeout(timeout); }
    }
    const b = this.bindings.get(name);
    return !!b?.first && matches(b, route) && !b.closed && !b.closing && !this.isPaused(name) && route.current();
  }

  private queue(name: string, work: () => Promise<void>) {
    if ((this.count.get(name) ?? 0) >= 64) {
      this.paused.add(name);
      this.changed();
      return Promise.resolve();
    }
    this.count.set(name, (this.count.get(name) ?? 0) + 1);
    const next = (this.pending.get(name) ?? Promise.resolve()).then(async () => {
      if (!this.broken) await work();
    }).catch(() => {
      this.paused.add(name);
      this.changed();
    }).finally(() => {
      if (this.pending.get(name) === next) {
        this.pending.delete(name);
        this.count.delete(name);
      } else this.count.set(name, this.count.get(name)! - 1);
    });
    this.pending.set(name, next);
    return next;
  }

  /** A nonce only suppresses duplicates briefly. An older uncertain POST needs review,
   * never a blind retry. Discord itself allows just one thread on the starter. */
  private claim(b: Binding, phase: "opening" | "posting" | "closing") {
    const now = Date.now();
    const at = b[phase];
    if (at !== undefined && (now < at || now - at >= 60_000)) throw Error("uncertain Discord post");
    b[phase] ??= now;
    this.save();
  }

  link(name: string, route: ChildRoute) {
    return this.queue(name, async () => {
      if (!route.current()) return;
      let b = this.bindings.get(name);
      if (!b || b.generation !== route.generation) {
        b = { generation: route.generation, adapter: route.adapter, guild: route.guild, channel: route.channel, seen: [] };
        this.bindings.set(name, b);
      }
      // Never transplant old history on a parent move or silently revive a closed thread.
      if (!matches(b, route)) throw Error("detached");
      if (b.closed && route.reopened && route.reopened !== b.reopened) {
        await route.port.reopen(b, route.title, route.current);
        b.closed = false;
        delete b.closing;
        delete b.notice;
        b.reopened = route.reopened;
        this.save();
      }
      if (b.closed || b.closing) throw Error("detached");
      if (!b.starter) {
        b.starter = await route.port.starter(b, route.title, nonce(b, "starter"), route.current, () => this.claim(b!, "opening"));
        this.save();
      }
      if (!route.current()) return;
      if (!b.first) {
        await route.port.open(b, route.current);
        if (!route.current()) return;
        const first = route.url ? route.title + "\n" + route.url : route.title;
        const [id] = await route.port.post(b, first, nonce(b, "first"), route.current, () => this.claim(b!, "posting"));
        if (!id) throw Error("missing receipt");
        b.first = id;
        this.save();
      } else await route.port.check(b, route.current);
      if (this.paused.delete(name)) this.changed();
    });
  }

  /** Reserve before dispatch. A crash cannot deliver the same inbound question twice. */
  private take(b: Binding, key: string) {
    if (b.seen.includes(key)) return false;
    b.seen = [...b.seen.slice(-255), key];
    this.save();
    return true;
  }

  echo(name: string, route: ChildRoute, id: string, text: string) {
    return this.queue(name, async () => {
      const b = this.bindings.get(name);
      if (!route.current() || !b?.first || b.closed || b.closing || !matches(b, route) || !this.take(b, "web:" + id)) return;
      await route.port.post(b, text, nonce(b, "web:" + id), route.current);
    });
  }

  /** M-5028: the open child whose sub-topic thread this is, for a slash command typed in it. A closed or closing thread has none. */
  childOfThread(threadId: string, adapterId?: string): string | undefined {
    for (const [name, b] of this.bindings) {
      if (b.starter === threadId && (adapterId === undefined || b.adapter === adapterId) && !b.closed && !b.closing) return name;
    }
    return undefined;
  }

  /** #5733: the child's live thread (its starter), when this binding still owns it on this route. */
  threadOf(name: string, route: ChildRoute): string | undefined {
    const b = this.bindings.get(name);
    return b?.starter && this.ownsThread(name, route, b.starter) ? b.starter : undefined;
  }

  ownsThread(name: string, route: ChildRoute, id: string): boolean {
    const b = this.bindings.get(name);
    return !!b && b.starter === id && !!b.first && !b.closed && !b.closing && matches(b, route) && route.current();
  }

  /** Even a stale binding consumes the route. It must never fall through to General or Classic. */
  receive(msg: InboundMessage, resolve: (name: string) => ChildRoute | undefined,
    deliver: (name: string, current: () => boolean, recheck: () => Promise<boolean>) => Promise<void>): Promise<void> | undefined {
    if (msg.source !== "discord" || !msg.threadId) return;
    for (const [name, b] of this.bindings) {
      if (b.starter !== msg.threadId) continue;
      return this.queue(name, async () => {
        const route = resolve(name);
        if (!route || !matches(b, route) || this.bindings.get(name) !== b || !b.first || b.closed || b.closing ||
            b.guild !== msg.chatId || b.adapter !== msg.adapterId || !msg.discordThreadText || !msg.humanOrigin || msg.isBotMessage ||
            !msg.humanOriginalBody?.trim() || !/^\d+$/.test(msg.messageId) || BigInt(msg.messageId) <= BigInt(b.first) ||
            !route.current() || !await route.port.admits(b, msg.userId, route.current) || !route.current()) return;
        if (this.take(b, "dc:" + msg.messageId)) await deliver(name, route.current, async () => !!await route.port.admits(b, msg.userId, route.current));
      });
    }
  }

  close(name: string, route: ChildRoute, status: string) {
    return this.queue(name, async () => {
      const b = this.bindings.get(name);
      if (!b?.starter || b.closed || !matches(b, route) || !route.current()) return;
      if (!b.notice) {
        [b.notice] = await route.port.post(b, status, nonce(b, "closed:" + (route.reopened ?? "")), route.current, () => this.claim(b, "closing"));
        this.save();
      }
      await route.port.archive(b, status, route.current);
      b.closed = true;
      b.reopened = route.reopened;
      this.save();
    });
  }

  forget(name: string) {
    return this.queue(name, async () => {
      this.paused.delete(name);
      if (this.bindings.delete(name)) this.save();
    });
  }
}
