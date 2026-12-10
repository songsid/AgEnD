import { EventEmitter } from "node:events";
import type { ChannelAdapter, InboundMessage, OutboundMessage, Target } from "./types.js";

export class MessageBus extends EventEmitter {
  private adapters: Map<string, ChannelAdapter> = new Map();
  private logger?: { warn(obj: unknown, msg?: string): void; error(msg: string): void };

  setLogger(logger: { warn(obj: unknown, msg?: string): void; error(msg: string): void }): void {
    this.logger = logger;
  }

  register(adapter: ChannelAdapter): void {
    this.adapters.set(adapter.id, adapter);
    adapter.on("message", (msg: InboundMessage) => this.emit("message", msg));
  }

  unregister(adapterId: string): void { this.adapters.delete(adapterId); }
  getAdapter(id: string) { return this.adapters.get(id); }
  getAllAdapters() { return [...this.adapters.values()]; }

  async send(target: Target, msg: OutboundMessage): Promise<void> {
    if (target.adapterId) {
      const adapter = this.adapters.get(target.adapterId);
      if (!adapter) throw new Error(`Adapter ${target.adapterId} not found`);
      await this.sendVia(adapter, target, msg);
    } else {
      const results = await Promise.allSettled(
        [...this.adapters.values()].map(a => this.sendVia(a, target, msg))
      );
      for (const r of results) {
        if (r.status === "rejected") {
          this.logger?.warn({ err: r.reason }, "Adapter send failed");
        }
      }
    }
  }

  private async sendVia(adapter: ChannelAdapter, target: Target, msg: OutboundMessage) {
    if (msg.filePath) {
      await adapter.sendFile(target.chatId, msg.filePath, { threadId: target.threadId });
    } else if (msg.text) {
      await adapter.sendText(target.chatId, msg.text, {
        threadId: target.threadId, replyTo: msg.replyTo, format: msg.format,
      });
    }
  }
}
