/** Dormant web chat bridge. Only the host supplies a target, never the request.
 * Production config still rejects paired Linux and installs no bridge. */
import type { InstanceConfig } from "./types.js";
import type { LinuxPairings } from "./linux-runtime-pairing.js";
import type { LinuxSelection } from "./linux-runtime-readiness.js";
import { linuxMachineId } from "./linux-runtime-identity.js";
import { webChatReplyRef, type WebChatHistory } from "./web-chat-history.js";

export function pairedLinux(config?: { runtime?: string }): boolean {
  return config?.runtime === "linux";
}

interface ChatHost {
  history: WebChatHistory;
  emit(event: string, data: unknown): void;
  // Replace the binding on any edit, including removal and re-creation.
  binding(instance: string): Readonly<{
    config: InstanceConfig;
    machineId: string;
    selection: LinuxSelection;
  }> | undefined;
  stopping(): boolean;
}

export class FleetLinuxChat {
  constructor(private readonly host: ChatHost, private readonly linux: LinuxPairings) {}

  deliver(instance: string, config: InstanceConfig, payload: Record<string, unknown>,
    stillCurrent: () => boolean, authorityCurrent: () => boolean): boolean {
    const binding = this.host.binding(instance);
    const dispatch = this.linux.dispatch;
    const meta = payload.meta as Record<string, unknown> | undefined;
    const requestId = payload.requestId, prompt = payload.content;
    if (!binding || !dispatch || binding.config !== config || !pairedLinux(config) ||
        config.general_topic || config.native_general_binding || config.native_adapter === "pane" ||
        payload.type !== "fleet_inbound" || payload.targetSession !== instance ||
        meta?.source !== "web" || meta.web_guest || meta.from_instance || meta.is_cross_instance ||
        !linuxMachineId(requestId) || meta.message_id !== `linux:${requestId}:user` ||
        typeof prompt !== "string" || !prompt.trim() || /^\s*\//.test(prompt)) return false;
    const { machineId, selection } = binding;
    const { agentId, backend } = selection;
    const machine = this.linux.list().find(row => row.id === machineId);
    if (!machine?.online || machine.status !== "approved") return false;
    const { generation } = machine;
    const current = () => pairedLinux(config) && !this.host.stopping() && this.host.binding(instance) === binding &&
      config.machine_id === machineId && config.native_agent_id === agentId && config.backend === backend &&
      (config.native_sandbox ?? "read-only") === (selection.permission ?? "read-only") &&
      this.linux.list().some(row => row.id === machineId && row.generation === generation && row.status === "approved") &&
      authorityCurrent();
    if (!stillCurrent() || !current()) return false;

    const messageId = meta.message_id as string;
    const replyId = `linux:${requestId}:reply`;
    const chunks: string[] = [];
    // Reserving the durable ID is synchronous. A failed reservation never
    // reaches a local daemon. An uncertain send keeps the dispatch fence.
    const result = dispatch.start(machineId, generation, { agentId, requestId, selection, prompt, model: config.model },
      chunk => { chunks.push(chunk.text); });
    void result.then(receipt => {
      if (receipt.agentId !== agentId || receipt.requestId !== requestId || receipt.state === "unknown" || !current()) return;
      const user = this.host.history.findByMessageId(instance, messageId);
      if (user?.role !== "user") return;
      const delivery = receipt.state === "completed" ? "delivered" : receipt.state === "cancelled" ? "cancelled" : "failed";
      const row = this.host.history.setDelivery(instance, messageId, delivery);
      if (row) this.host.emit("delivery", { instance, messageId, delivery: row.delivery });
      if (receipt.state !== "completed" || !chunks.length || !current() ||
          this.host.history.findByMessageId(instance, replyId)) return;
      this.host.emit("message", { instance, role: "agent", sender: config.display_name || instance,
        text: chunks.join(""), ts: new Date().toISOString(), messageId: replyId, replyTo: webChatReplyRef(user) });
    }).catch(() => { /* Never retry a reserved turn on a projection failure. */ });
    return true;
  }
}
