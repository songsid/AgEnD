/** #5422. Resolve only Fleet-owned destinations. A direct post never enters
 * agent delivery. A turn has app provenance and no human approval receipt. */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { classicWebEchoOn } from "../classic-channel-manager.js";
import type { FleetManager } from "../fleet-manager.js";
import { isGeneralInstance } from "../general-instance.js";
import { getLocale } from "../locale.js";
import type { MuseDoorTokenRecord } from "../muse-door-tokens.js";
import { neutralizeWebEchoText, WEB_ECHO_PREFIX } from "../web-channel-echo.js";
import type { WebEchoCopy } from "../web-reactions.js";
import { attachmentDelivery, publicAttachment, sniffUpload, uploadLimits, type UploadEntry } from "../web-upload.js";
import type { AssistantRequest, AssistantMailbox } from "./assistant-messages.js";

const ASSISTANT_PREFIX = "[via assistant]";

function resolveRoute(host: FleetManager, req: AssistantRequest) {
  const config = host.fleetConfig;
  if (!config) return;
  const match = /^(web|room|topic):([^:]+)$/.exec(req.target);
  const kind = req.type === "send_message" ? "agent" : req.target === "general" ? "general" : match?.[1];
  const generals = Object.keys(config.instances).filter(n => isGeneralInstance(config, n));
  const name = kind === "agent" ? req.target : kind === "general" && generals.length === 1 ? generals[0] : match?.[2];
  if (!kind || !name || name === "." || name === ".." || /[/\\\0]/.test(name)) return;
  const agent = Object.hasOwn(config.instances, name) ? config.instances[name] : undefined;
  const rooms = host.classicChannels?.getAll().filter(c => c.instanceName === name) ?? [];
  if (rooms.length > 1 || (!!agent === !!rooms.length)) return;
  const room = rooms[0];
  const binding = agent ?? room;
  if (kind === "web") return { config, name, binding };
  if (kind === "agent") {
    if (!agent || (req.files.length && (agent.machine_id || agent.runtime === "windows" || agent.native_adapter))) return;
    return { config, name, binding, agent };
  }
  if (kind === "room" ? !room : !agent) return;
  const echo = config.web?.echo_to_channel;
  if (room ? !classicWebEchoOn(room.webEcho, echo) : echo === false) return;
  const adapterId = room ? room.adapterId : host.getInstanceAdapterId(name);
  const adapter = adapterId ? host.worlds.get(adapterId)?.adapter : host.adapter;
  const chatId = room ? room.channelId : host.getGroupIdForInstance(name);
  const threadId = room ? undefined : String(agent?.topic_id ?? "");
  if (!chatId || (!room && !threadId) || !adapter || !["discord","telegram"].includes(adapter.type)) return;
  return { config, name, binding, channel: { adapter, adapterId, chatId, threadId } };
}

function inbox(root: string, name: string) {
  let dir = realpathSync(root);
  for (const part of ["workspaces", name, "inbox"]) {
    dir = join(dir, part);
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw Error("inbox");
  }
  return dir;
}

export async function deliverAssistantRequest(host: FleetManager, owner: MuseDoorTokenRecord,
  req: AssistantRequest, current: () => boolean): ReturnType<AssistantMailbox["receive"]> {
  const route = resolveRoute(host, req);
  if (!route || !current()) return "refused";
  const { name, channel, agent, config } = route;
  const live = () => {
    if (!current()) return false;
    const r = resolveRoute(host, req);
    return r?.config === config && r.binding === route.binding && r.channel?.adapter === channel?.adapter &&
      r.channel?.adapterId === channel?.adapterId && r.channel?.chatId === channel?.chatId && r.channel?.threadId === channel?.threadId;
  };
  const label = owner.personLabel.slice(0, 64);
  const sender = getLocale() === "zh-TW" ? label + "（透過個人助理）" : label + " (via personal assistant)";
  const caption = WEB_ECHO_PREFIX + ASSISTANT_PREFIX + " " + neutralizeWebEchoText(label);
  const body = caption + ": " + neutralizeWebEchoText(req.text);
  const limits = uploadLimits(config.web, { publicLink: true });
  const discord = channel?.adapter.type === "discord";
  if (channel && (body.length > (discord ? 1800 : 4096) || (req.files.length && !channel.adapter.sendAssistantFile))) return "refused";
  if (req.files.length > limits.maxFiles || req.files.some(f => f.data.length > limits.maxFileBytes ||
      (discord && f.data.length > 10 * 1024 * 1024)) ||
      req.files.reduce((n,f) => n + f.data.length, 0) > limits.maxTotalBytes) return "refused";

  const entries: UploadEntry[] = [];
  const copies: WebEchoCopy[] = [];
  const messageId = "assistant-" + randomUUID(), ts = new Date().toISOString();
  let handedOff = false;
  try {
    if (req.files.length) {
      const inboxDir = inbox(host.dataDir, name);
      for (const file of req.files) {
        const type = sniffUpload(file.data, file.name);
        if (!type) return "refused";
        entries.push(host.webFiles.storeUpload({ instance: name, inboxDir, bytes: file.data, name: file.name, type }));
      }
      if (!host.webFiles.takeForMessage(name, entries.map(e => e.id)).ok) return "refused";
    }
    if (!live()) return "refused";
    if (agent) {
      const delivery = attachmentDelivery(req.text, entries);
      handedOff = true;
      const ok = await host.deliverHumanToInstance(name, { type: "fleet_inbound", targetSession: name, content: delivery.text,
        meta: { ...delivery.meta, chat_id: String(host.getGroupIdForInstance(name) ?? ""), thread_id: String(agent.topic_id ?? ""),
          message_id: messageId, user: sender, user_id: "muse-door:" + owner.id, source: "muse-door",
          adapter_id: host.getInstanceAdapterId(name), ts } }, undefined, req.text, { stillCurrent: live, authorityCurrent: live });
      if (ok === false) { handedOff = false; return "refused"; }
    } else if (channel) {
      const { adapter, chatId, threadId } = channel;
      handedOff = true;
      if (req.text.trim()) {
        const sent = await adapter.sendText(chatId, body, { threadId, format: "text", allowedMentions: { parse: [] }, disablePreview: true });
        copies.push({ ...channel, messageId: sent.messageId });
      }
      for (const [i, entry] of entries.entries()) {
        if (!live()) return "uncertain";
        const sent = await adapter.sendAssistantFile!(chatId, threadId, caption, req.files[i].data, entry.name);
        copies.push({ ...channel, messageId: sent.messageId });
      }
    }
    if (!live()) return "uncertain";
    handedOff = true;
    host.emitSseEvent("message", { instance: name, sender, role: "user", text: req.text, messageId, ts,
      attachments: entries.map(publicAttachment) });
    if (copies.length) host.webMessageInChannel(name, messageId, copies);
    return "accepted";
  } catch { return handedOff ? "uncertain" : "refused"; }
  finally {
    if (handedOff) host.webFiles.commit(entries);
    else host.webFiles.discardUnsent(entries);
  }
}
