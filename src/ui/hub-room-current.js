// M-5370: what a Hub room says must still be true. Pure. A file of its own: a tab kept open over an upgrade has the older
// hub-room-working.js and hub-room-agent-strings.js in memory, and new names in those would stop the page (M-4548).
import { HANDOFF_GRACE_MS } from "./hub-room-working.js";

/** M-5370: when a "posting too often" line is over — the minute it names; null for any other line. */
export function rateStopEnds(system) {
  return system?.kind === "agent-mention-stopped" && system.reason === "rate" && Number.isSafeInteger(system.retryAt) && system.retryAt >= 0
    ? Math.ceil(system.retryAt / 60_000) * 60_000 : null;
}

/**
 * M-5370: of the agents with an answer still to come in a group room, those really at it, by the state their Fleet reports
 * (as a 1:1 room's line does): a paused or offline one is not, nor one idle for longer than HANDOFF_GRACE_MS after its
 * question came. The assistant, and an agent the room's members do not show, stay.
 */
export function activeWorkers(workers, members, now = Date.now()) {
  const byId = new Map((Array.isArray(members) ? members : []).filter((m) => m && m.kind === "agent").map((m) => [m.id, m.presence]));
  return (Array.isArray(workers) ? workers : []).filter((w) => {
    const presence = w && w.kind === "agent" ? byId.get(w.id) : undefined;
    if (presence === "paused" || presence === "offline" || presence === "later") return false;
    return !(presence === "idle" && typeof w.at === "number" && now - w.at > HANDOFF_GRACE_MS);
  });
}
