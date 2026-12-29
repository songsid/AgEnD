/** Pure Settings policy: importing this while Hub membership is off mounts no Hub code. */
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** M-5890: `hub_member.room_history` defaults to true (omitted or true = on; false = off). */
export function hubRoomHistorySettings(raw: unknown): { enabled: boolean } {
  if (!object(raw)) throw Error("invalid_hub_room_history");
  const member = Object.hasOwn(raw, "hub_member") ? raw.hub_member : undefined;
  if (member === undefined) return { enabled: true };
  if (!object(member)) throw Error("invalid_hub_room_history");
  const value = Object.hasOwn(member, "room_history") ? member.room_history : undefined;
  if (value !== undefined && typeof value !== "boolean") throw Error("invalid_hub_room_history");
  return { enabled: value !== false };
}

export function parseHubRoomHistory(input: unknown): { enabled: boolean } {
  if (!object(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, "enabled") || typeof input.enabled !== "boolean") {
    throw Error("invalid_hub_room_history");
  }
  return { enabled: input.enabled };
}
