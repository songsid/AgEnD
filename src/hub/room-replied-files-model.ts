/**
 * M-5375 (#5824): a person who replies to a message and @mentions a Fleet agent also passes on that one message's files.
 * Live-link presentation data, like the file counts: worked out at each dispatch, never saved and outside the signed base ask,
 * so a deleted message or a changed membership counts at once. Older peers validate strictly and never get it.
 */
export const HUB_ROOM_REPLIED_FILES_CAPABILITY = "room-replied-files-v1";
/** `omitted`: names that did not fit the per-question limits. `unavailable`: the replied-to message is deleted or not visible to both. */
export interface HubRoomRepliedFiles { files?: import("./types.js").HubAttachmentRef[]; omitted?: string[]; unavailable?: true }
