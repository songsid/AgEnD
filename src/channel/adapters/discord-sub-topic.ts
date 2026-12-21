import { ChannelType, MessageFlags, PermissionFlagsBits as P, type Client } from "discord.js";
import { splitTextFenceAware } from "../markdown-chunk.js";

export interface DiscordThreadTarget {
  guild: string;
  channel: string;
  starter?: string;
}

const quiet = { allowedMentions: { parse: [] }, flags: MessageFlags.SuppressEmbeds as const };
const view = P.ViewChannel | P.ReadMessageHistory;
const write = view | P.SendMessages | P.SendMessagesInThreads;

/** Only the linked GuildText channel and this bot's own public thread on its starter.
 * Never search a guild by name or fall back to another channel. */
export class DiscordSubTopic {
  constructor(private client: () => Promise<Client>, private guildId: string) {}

  private async parent(target: DiscordThreadTarget, create = false) {
    if (target.guild !== this.guildId) throw Error("wrong guild");
    const client = await this.client();
    const parent = await client.channels.fetch(target.channel, { force: true });
    if (!client.user || parent?.type !== ChannelType.GuildText || parent.guildId !== this.guildId ||
        parent.id !== target.channel) throw Error("wrong parent");
    const me = await parent.guild.members.fetch({ user: client.user.id, force: true });
    if (!parent.permissionsFor(me)?.has(create ? write | P.CreatePublicThreads : write)) throw Error("missing permission");
    return { client, parent, me };
  }

  async verifyRoom(target: DiscordThreadTarget): Promise<boolean> {
    try { await this.parent(target); return true; }
    catch { return false; }
  }

  async starter(target: DiscordThreadTarget, title: string, nonce: string, current: () => boolean, reserve?: () => void) {
    const { parent } = await this.parent(target, true);
    if (!current()) throw Error("stale binding");
    reserve?.();
    return (await parent.send({ ...quiet, content: title, nonce, enforceNonce: true })).id;
  }

  private async thread(target: DiscordThreadTarget, current: () => boolean, create = false, reopen = false) {
    const { parent, client, me } = await this.parent(target, create);
    const id = target.starter;
    if (!id) throw Error("missing starter");
    let thread;
    if (create) {
      const starter = await parent.messages.fetch({ message: id, force: true });
      if (starter.author.id !== me.id || starter.channelId !== parent.id || !current()) throw Error("wrong starter");
      if (!starter.hasThread) {
        thread = await starter.startThread({ name: starter.content.slice(0, 100), autoArchiveDuration: 1440 });
      }
    }
    thread ??= await client.channels.fetch(id, { force: true });
    if (thread?.type !== ChannelType.PublicThread || thread.id !== id || thread.guildId !== target.guild ||
        thread.parentId !== target.channel || thread.ownerId !== me.id || thread.locked || (thread.archived && !reopen) ||
        !thread.permissionsFor(me)?.has(view | P.SendMessagesInThreads) || !current()) throw Error("unavailable thread");
    return { thread, parent };
  }

  /** Only an explicit web reopen of a thread archived by this bridge may unarchive it. */
  async reopen(target: DiscordThreadTarget, title: string, current: () => boolean) {
    const { thread, parent } = await this.thread(target, current, false, true);
    if (!current()) throw Error("stale binding");
    if (thread.archived) await thread.setArchived(false);
    const starter = await parent.messages.fetch({ message: thread.id, force: true });
    if (starter.author.id !== thread.ownerId || !current()) throw Error("wrong starter");
    await starter.edit({ content: title, allowedMentions: { parse: [] } });
  }

  async check(target: DiscordThreadTarget, current: () => boolean) {
    await this.thread(target, current);
  }

  async open(target: DiscordThreadTarget, current: () => boolean) {
    await this.thread(target, current, true);
  }

  async admits(target: DiscordThreadTarget, user: string, current: () => boolean) {
    const { thread, parent } = await this.thread(target, current);
    const member = await parent.guild.members.fetch({ user, force: true });
    return !member.user.bot && member.id === user && !member.isCommunicationDisabled() &&
      parent.permissionsFor(member)?.has(write) && thread.permissionsFor(member)?.has(view | P.SendMessagesInThreads) && current();
  }

  async post(target: DiscordThreadTarget, text: string, nonce: string, current: () => boolean, reserve?: () => void) {
    const ids: string[] = [];
    for (const content of splitTextFenceAware(text, 2000)) {
      const { thread } = await this.thread(target, current);
      if (!current()) throw Error("stale binding");
      if (!ids.length) reserve?.();
      ids.push((await thread.send({ ...quiet, content, nonce: nonce + "-" + ids.length, enforceNonce: true })).id);
    }
    return ids;
  }

  async archive(target: DiscordThreadTarget, status: string, current: () => boolean) {
    const { thread, parent } = await this.thread(target, current);
    const starter = await parent.messages.fetch({ message: thread.id, force: true });
    if (starter.author.id !== thread.ownerId || !current()) throw Error("wrong starter");
    await starter.edit({ content: status, allowedMentions: { parse: [] } });
    if (!current()) throw Error("stale binding");
    await thread.setArchived(true);
  }
}
