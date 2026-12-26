/** The pages each page gate opens (page-gate.mts), in the design report's order; tests read them without a browser. */

/** M-5696: the ten Core pages (01 to 10). */
export const CORE_PAGES = ["signin", "chat", "needs", "notices", "search", "details", "log", "view", "windows-agent", "setup-wizard"] as const;
export type CorePage = (typeof CORE_PAGES)[number];

/** What a page gate counts and lists as known gaps, by kind. */
export const GATE_KINDS = ["overflow", "contrast", "tap", "focus"] as const;
