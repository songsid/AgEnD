/**
 * S-699: tells an agent's owner, on the owner's Fleet, that the agent keeps leaving Hub room questions unanswered. The Fleet gets
 * the whole list of its silent agents, when it connects and when the list changes, so nothing has to be taken back one by one.
 * Per agent: how many questions and since when. Never a room, an asker or a question.
 */
import { randomUUID } from "node:crypto";
import type { HubCore } from "../http/core.js";
import { personKeyString } from "../identity.js";
import { HUB_ROOM_UNANSWERED_CAPABILITY, HUB_ROOM_UNANSWERED_MAX } from "../protocol.js";
import type { HubLinkContext } from "../server.js";
import type { HubServerFrame } from "../types.js";
import { silentAgents, unansweredAnywhere } from "./unanswered.js";

/** Changes in the rooms are gathered this long, so a busy Hub reads the counts once for many of them. */
export const UNANSWERED_NOTICE_MS = 2_000;
type Agents = { exposureId: string; count: number; since: number }[];

export class HubUnansweredNotices {
  private readonly links = new Map<string, { link: HubLinkContext; sent: string }>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  constructor(private readonly core: HubCore, private readonly send: (fleetId: string, frame: HubServerFrame) => Promise<unknown> | undefined) {}

  ready(link: HubLinkContext): void {
    if (this.closed || !link.features.has(HUB_ROOM_UNANSWERED_CAPABILITY)) return;
    this.links.set(link.fleetId, { link, sent: "[]" });   // a Fleet that has just connected shows none
    this.flush([link.fleetId]);
  }
  /** Something changed in a room: a question ended, an agent answered, a member left. */
  changed(): void {
    if (this.closed || this.timer || !this.links.size) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush([...this.links.keys()]); }, UNANSWERED_NOTICE_MS);
    this.timer.unref?.();
  }
  disconnected(fleetId: string): void { this.links.delete(fleetId); }
  close(): void { this.closed = true; if (this.timer) clearTimeout(this.timer); this.timer = null; this.links.clear(); }

  private flush(fleets: string[]): void {
    if (this.closed || !this.core.live()) return;
    let lists: Map<string, Agents>;
    try {
      lists = this.core.readAtomic(db => {
        const out = new Map<string, Agents>();
        for (const agent of silentAgents(db)) {
          const at = this.links.get(agent.fleet), list = out.get(agent.fleet) ?? [];
          if (!at || !fleets.includes(agent.fleet) || personKeyString(at.link.owner) !== agent.owner || list.length >= HUB_ROOM_UNANSWERED_MAX) continue;
          const row = unansweredAnywhere(db, agent.id);
          if (row) out.set(agent.fleet, [...list, { exposureId: agent.id, ...row }]);
        }
        return out;
      });
    } catch { return; }   // the next change, or the next connection, reads them again
    for (const fleetId of fleets) {
      const at = this.links.get(fleetId), agents = lists.get(fleetId) ?? [], key = JSON.stringify(agents);
      if (!at || at.sent === key) continue;
      if (!at.link.current()) { this.links.delete(fleetId); continue; }
      at.sent = key;
      void Promise.resolve(this.send(fleetId, { v: 1, type: "room.unanswered", linkEpoch: at.link.linkEpoch, requestId: randomUUID(), payload: { agents } }))
        .catch(() => { at.sent = ""; });
    }
  }
}
