/** Hub-only receiver offer; no member hello slot and no marker on an older Hub. */
export const HUB_ROOM_ANSWER_STATUS_CAPABILITY="room-answer-status-v1";
/** S-678: this Hub also takes `cannot-answer`: the agent can take no Hub question at all, so the question ends for good. Offered like the one above. */
export const HUB_ROOM_CANNOT_ANSWER_CAPABILITY="room-cannot-answer-v1";
export type RoomNotAnswered="finished-without-answer"|"cannot-answer";
