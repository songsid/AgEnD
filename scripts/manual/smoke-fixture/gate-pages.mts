/** The pages each page gate opens (page-gate.mts), in the design report's order; tests read them without a browser. */

/** M-5696: the ten Core pages (01 to 10), and the list of sections a phone shows first on an agent's details. */
export const CORE_PAGES = ["signin", "chat", "needs", "notices", "search", "details", "details-list", "log", "view", "windows-agent", "setup-wizard"] as const;
export type CorePage = (typeof CORE_PAGES)[number];

/** M-5698: the eight Fleet pages (24 to 31), tasks as both its overview and a project's board. */
export const FLEET_PAGES = ["tasks", "task-board", "schedules", "teams", "org", "skills", "cache", "usage", "authorizations", "host-health"] as const;
export type FleetPage = (typeof FLEET_PAGES)[number];

/** What a page gate counts and lists as known gaps, by kind. */
export const GATE_KINDS = ["overflow", "contrast", "tap", "focus"] as const;
