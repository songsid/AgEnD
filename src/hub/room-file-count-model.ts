import { z } from "zod";

/** Older peers validate message rows strictly, so the count is sent only on a bilateral link. */
export const HUB_ROOM_FILE_COUNT_CAPABILITY = "room-file-count-v1";
export const roomFileCountSchema = z.number().int().positive().optional();

export function sameRoomAskReplay<Ask extends { context: readonly { fileCount?: number }[] }>(saved: Ask, incoming: Ask): boolean {
  // Count presence can change after negotiation. Everything else, including two supplied counts, must agree.
  for (const [i, row] of saved.context.entries()) {
    const count = incoming.context[i]?.fileCount;
    if (row.fileCount !== undefined && count !== undefined && row.fileCount !== count) return false;
  }
  const withoutCounts = (ask: Ask) => ({ ...ask, context: ask.context.map(({ fileCount, ...row }) => row) });
  return JSON.stringify(withoutCounts(saved)) === JSON.stringify(withoutCounts(incoming));
}
