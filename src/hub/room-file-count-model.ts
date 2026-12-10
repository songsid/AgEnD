import { z } from "zod";

/** Older peers validate message rows strictly, so the count is sent only on a bilateral link. */
export const HUB_ROOM_FILE_COUNT_CAPABILITY = "room-file-count-v1";
export const roomFileCountSchema = z.number().int().positive().optional();
