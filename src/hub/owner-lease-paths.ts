/** These names are kernel-lock storage. In-process walkers must skip them before opening any descriptor. */
export const HUB_OWNER_LEASE_FILE = ".hub-owner.sqlite";
export const HUB_OWNER_LEASE_FILES = [HUB_OWNER_LEASE_FILE, `${HUB_OWNER_LEASE_FILE}-journal`] as const;
