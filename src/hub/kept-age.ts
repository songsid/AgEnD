/**
 * M-4143/M-4150: how long the Hub keeps a person's directory answers (eligibility on hub_people, AD group facts on
 * hub_people_groups) before it reads them again. No imports, so the HTTP core, the group policy store and the role
 * authority can all bound a kept answer's age by the same numbers.
 */
/** How long a person's directory answer is kept before the background refresh reads it again (the user: 12 hours). */
export const HUB_ELIGIBILITY_REFRESH_MS = 12 * 60 * 60_000;
/**
 * Fable R2 (#4797): the refresh is a pace, not a bound (a few people per tick). A kept answer older than this is read
 * again on its next use, so no answer outlives the refresh by more than an hour, however many people.
 */
export const HUB_ELIGIBILITY_STALE_MS = HUB_ELIGIBILITY_REFRESH_MS + 60 * 60_000;
