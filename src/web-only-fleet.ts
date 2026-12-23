/**
 * #2910 (the user, 2026-11-01): a web-only fleet — no Discord or Telegram connection at all — is used from the web
 * dashboard. What "web-only" means, and the mode its agents run in, in one place.
 */
/** The two fields that decide it (a narrow shape: every config view in the code base has them, or neither). */
type ChannelShape = { channel?: { mode?: string } | null; channels?: ReadonlyArray<{ mode?: string }> | null };

/**
 * M-5292: the chat connections a config has, as the loader reads them (config.ts): `channels` when it is a list, even an empty one,
 * else the legacy `channel`. For code that has fleet.yaml as written, where an ignored `channel` can still sit beside `channels`.
 */
export function chatConnections<T>(cfg: { channel?: T | null; channels?: readonly T[] | null } | null | undefined): readonly T[] {
  return Array.isArray(cfg?.channels) ? cfg.channels : cfg?.channel ? [cfg.channel] : [];
}

/** No chat connection of any kind: the fleet is used from the web dashboard. */
export function isWebOnlyFleetConfig(cfg: ChannelShape | null | undefined): boolean {
  return cfg != null && !chatConnections(cfg).length;
}

/**
 * Whether the fleet's agents run in topic mode — the mode in which they may message each other (send_to_instance,
 * delegate_task, report_result…): a topic-mode chat connection, or (#2910) a web-only fleet, whose agents are reached
 * from the dashboard instead of a topic. One answer for every start path (startup, restart, reload, the web's Start).
 */
export function daemonTopicMode(cfg: ChannelShape | null | undefined): boolean {
  return chatConnections(cfg).some(channel => channel?.mode === "topic") || isWebOnlyFleetConfig(cfg);
}

/**
 * #3008 G1: the agents that are the General — `general_topic` on the agent, or (not set there) in the defaults. On a
 * fleet with no chat connection there may be one (the agent its owner ticked), never two.
 */
export function generalNames(cfg: { defaults?: { general_topic?: unknown } | null; instances?: Record<string, { general_topic?: unknown } | null | undefined> | null } | null | undefined): string[] {
  const fallback = cfg?.defaults?.general_topic === true;
  // alpha.3: an agent called `general` is one too, unless unticked (general-instance.ts generalByName).
  return Object.entries(cfg?.instances ?? {})
    .filter(([name, inst]) => inst?.general_topic === true || (inst?.general_topic === undefined && (fallback || name === "general"))).map(([name]) => name);
}

/**
 * #3021 review (Prism P2): a new agent on a fleet with no chat connection would be a second General — it is ticked
 * (`entry.general_topic`), or inherits `defaults.general_topic: true` — while the fleet has one. Every door that creates
 * an agent asks this (Settings, New agent, the web-only setup, an agent's create_instance, a Windows agent).
 */
export function addsSecondGeneral(cfg: Parameters<typeof generalNames>[0] & Parameters<typeof isWebOnlyFleetConfig>[0], entry: { general_topic?: unknown } = {}): boolean {
  if (!isWebOnlyFleetConfig(cfg)) return false;
  const becomes = entry.general_topic === true || (entry.general_topic === undefined && cfg?.defaults?.general_topic === true);
  return becomes && generalNames(cfg).length >= 1;
}
