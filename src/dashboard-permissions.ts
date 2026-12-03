/**
 * Which dashboard features an agent may use, on top of its tool profile (`tool_set`).
 *
 * `dashboard:` on an instance — and in `defaults:`, for every instance; the two merge key by key, so an instance sets
 * only what differs — switches whole features, the way a person thinks of them, instead of whole profiles:
 *
 * - `appearance`: its own look on the dashboard — theme, pictures, widgets, ambient;
 * - `task_board`: the task board (`task`, and `agend task …`);
 * - `web_settings`: Settings → Web appearance for the person (`get_web_settings`, `set_web_settings`);
 * - `office` (#2578), stored separately as `office_access`: its own character in Fleet → Org chart → Office — walking, a speech bubble, a pose
 *   (`office_view`, `office_set`);
 * - `office_packs` (#2692), stored separately as `office_pack_access`: the Office view's skin packs, which everyone on the
 *   fleet sees — check, upload, replace, delete and restore them, and point a stored office at one (web-office-pack-tools.ts);
 * - `scene` (#4657), stored separately as `scene_access`: act in a person's own Test Room scene (`scene_actions`,
 *   `scene_act`), and only in a turn that person started there (test-room.ts).
 *
 * Unset is allowed: a fleet that switches nothing off works as before, and the profile still decides what an agent
 * has — except for a feature in OFF_UNLESS_ON (`appearance`, `office`, `office_packs`, `scene`), which is off until a person sets it true. `false` takes the feature's tools away whatever the profile carries: refused at the fleet's checks
 * (tool-permissions.ts's sinks, read at each call — no restart) and left out of the agent's tool menu from its next
 * start (AGEND_DASHBOARD_OFF, read by mcp-server). Like a profile, policy protection for the resolved identity, not
 * isolation between same-uid agents with a shell.
 */
export const DASHBOARD_FEATURES = ["appearance", "task_board", "web_settings", "office", "office_packs", "scene"] as const;
export type DashboardFeature = typeof DASHBOARD_FEATURES[number];
/** The features a person switches on (#2578): absent (or null) is off for these, never allowed. */
// M-2133 (the user's go-ahead of 2026-11-23, inventory rec 1): `appearance` too — almost no agent uses its tools, and
// they were the largest share of every agent's tool list. A person switches it on per agent (dashboard.appearance: true).
export const OFF_UNLESS_ON: ReadonlySet<DashboardFeature> = new Set<DashboardFeature>(["appearance", "office", "office_packs", "scene"]);
/** What a feature is when nothing (not the instance, not the defaults) says: allowed, or off for OFF_UNLESS_ON. */
export const dashboardFeatureDefault = (feature: string): boolean => !OFF_UNLESS_ON.has(feature as DashboardFeature);
/** As written in fleet.yaml: each feature true (allowed), false (switched off) or absent (allowed; off for OFF_UNLESS_ON). */
export type DashboardAccess = Partial<Record<DashboardFeature, boolean>>;

// A NEW fleet.yaml says nothing about the features, so the task board is on, as it is for every older file. Until now every path
// that created the file (`agend init`, `agend quickstart`, the setup page) wrote `defaults.dashboard.task_board: false`, and a
// new user who opened the board found that comments and `#` references did nothing, with no word of why. An existing file is
// never rewritten, and an explicit `false` in it stays.

/** Each feature's tools. Every appearance tool is the caller's own (no target); tests pin the lists to the profiles'. */
export const DASHBOARD_FEATURE_TOOLS: Readonly<Record<DashboardFeature, readonly string[]>> = {
  appearance: [
    "get_web_theme", "set_web_theme", "set_web_theme_asset", "reset_web_theme",
    "get_web_appearance", "preview_web_appearance",
    "set_web_widget", "remove_web_widget",
    "set_web_ambient", "clear_web_ambient",
  ],
  task_board: ["task"],
  web_settings: ["get_web_settings", "set_web_settings"],
  office: ["office_view", "office_set"],
  // #2692: the skin packs (everyone's), and which pack a stored office is drawn in.
  office_packs: ["office_pack_check", "office_pack_upload", "office_pack_delete", "office_pack_restore", "office_pack_list", "office_set_style"],
  // #4657: the person's own Test Room scene, its own switch beside `office` (one may stay on while the other is off).
  scene: ["scene_actions", "scene_act"],
};
/**
 * The features kept beside `dashboard:`, under their own key on the defaults and on each instance (#2601): published
 * rollback validators check `dashboard` as a closed map, so a feature added after them never goes inside it.
 */
export const SEPARATE_FEATURE_KEYS: Readonly<Partial<Record<DashboardFeature, string>>> = { office: "office_access", office_packs: "office_pack_access", scene: "scene_access" };
const SEPARATE: ReadonlyArray<[DashboardFeature, string]> = Object.entries(SEPARATE_FEATURE_KEYS) as Array<[DashboardFeature, string]>;
/** The key a feature is written under: its own (SEPARATE_FEATURE_KEYS), else `dashboard.<feature>`. */
export const featureConfigKey = (feature: string): string => SEPARATE_FEATURE_KEYS[feature as DashboardFeature] ?? `dashboard.${feature}`;

const FEATURE_OF: ReadonlyMap<string, DashboardFeature> = new Map(
  DASHBOARD_FEATURES.flatMap((f) => DASHBOARD_FEATURE_TOOLS[f].map((tool) => [tool, f] as const)),
);

/** The feature a tool belongs to, or null for a tool no switch governs. */
export function dashboardFeatureOf(tool: string): DashboardFeature | null {
  return FEATURE_OF.get(tool) ?? null;
}

const isFeature = (k: string): k is DashboardFeature => (DASHBOARD_FEATURES as readonly string[]).includes(k);

/** The features switched off in an instance's `dashboard` as resolved: `false`, and an OFF_UNLESS_ON one not `true`. */
export function dashboardFeaturesOff(access: unknown): DashboardFeature[] {
  const a = access && typeof access === "object" && !Array.isArray(access) ? access as Record<string, unknown> : {};
  return DASHBOARD_FEATURES.filter((f) => (OFF_UNLESS_ON.has(f) ? a[f] !== true : a[f] === false));
}

/** The refusal for `tool` when its feature is in `off`, else null. */
function refusalFor(off: readonly DashboardFeature[], tool: string): string | null {
  const feature = dashboardFeatureOf(tool);
  if (!feature || !off.includes(feature)) return null;
  if (OFF_UNLESS_ON.has(feature)) {
    return `${tool} is not available to this instance: its dashboard feature "${feature}" is off until the person switches it on (${featureConfigKey(feature)}: true). `
      + "Do not retry it; tell the person if you need it.";
  }
  return `${tool} is not available to this instance: the person switched its dashboard feature "${feature}" off (dashboard.${feature}: false). `
    + "Do not retry it; tell the person if you need it.";
}
/** The refusal for `tool` when its feature is switched off in this resolved `dashboard` mapping, else null. */
export function dashboardRefusal(access: unknown, tool: string): string | null {
  return refusalFor(dashboardFeaturesOff(access), tool);
}
/**
 * The refusal for `tool` called by `name` under this fleet config (dashboardFeaturesOffIn: its own switches, else the
 * defaults') — what the fleet's call-time checks use, for a configured agent and for a ClassicBot identity alike (#2391
 * review: a ClassicBot room is in no `instances` entry, and its daemon runs on the defaults).
 */
export function dashboardRefusalIn(fleet: unknown, name: string, tool: string): string | null {
  return refusalFor(dashboardFeaturesOffIn(fleet, name), tool);
}

/** A tool menu without the switched-off features' tools (mcp-server, from AGEND_DASHBOARD_OFF). */
export function withoutFeatures<T extends { name: string }>(tools: readonly T[], off: readonly DashboardFeature[]): T[] {
  if (!off.length) return [...tools];
  return tools.filter((t) => { const f = dashboardFeatureOf(t.name); return !f || !off.includes(f); });
}

/** AGEND_DASHBOARD_OFF as the daemon writes it ("appearance,task_board"); unknown names are ignored. */
export function featuresOffFromEnv(value: string | undefined): DashboardFeature[] {
  return [...new Set((value ?? "").split(",").map((s) => s.trim()).filter(isFeature))];
}

/** Why a `dashboard:` value is not one (fleet.yaml validation), or null: a mapping of known features to booleans. */
export function dashboardAccessProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return `must be a mapping of ${DASHBOARD_FEATURES.join(", ")} to true or false`;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!isFeature(k)) return `unknown feature "${k}" (known: ${DASHBOARD_FEATURES.join(", ")})`;
    if (typeof v !== "boolean" && v !== null) return `${k} must be true or false`;
  }
  return null;
}

/**
 * A `dashboard:` mapping with only its switches that say something (true or false). Null, or anything else, follows
 * the default — the same as absent (#2391 review: a literal `task_board: null` must not hide the default's `false`).
 */
export function dashboardSwitches(value: unknown): DashboardAccess {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: DashboardAccess = {};
  for (const f of DASHBOARD_FEATURES) { const v = (value as Record<string, unknown>)[f]; if (typeof v === "boolean") out[f] = v; }
  return out;
}

/** Office lives beside dashboard so published rollback validators never see a new feature in that closed map. */
export function officeAccessValue(config: any): unknown {
  return separateAccessValue(config, "office");
}
/** A separately kept feature's value (SEPARATE_FEATURE_KEYS): its own key, else a transitional `dashboard.<feature>`. */
export function separateAccessValue(config: any, feature: DashboardFeature): unknown {
  const key = SEPARATE_FEATURE_KEYS[feature];
  if (!key) return config?.dashboard?.[feature];
  return config && Object.hasOwn(config, key) ? config[key] : config?.dashboard?.[feature];
}
export function dashboardAccessOf(config: any): DashboardAccess {
  const access = dashboardSwitches(config?.dashboard);
  for (const [feature] of SEPARATE) {
    const value = separateAccessValue(config, feature);
    delete access[feature];
    if (typeof value === "boolean") access[feature] = value;
  }
  return access;
}
/** Transitional dashboard.<feature> input for a separate feature is accepted, but never written by a managed save. Canonical values win. */
export function normalizeOfficeStorage(fleet: any): void {
  for (const config of [fleet?.defaults, ...Object.values(fleet?.instances ?? {})]) {
    if (!config || typeof config !== "object" || Array.isArray(config)) continue;
    const item = config as Record<string, any>;
    for (const [feature, key] of SEPARATE) {
      if (!item.dashboard || typeof item.dashboard !== "object" || !Object.hasOwn(item.dashboard, feature)) continue;
      if (!Object.hasOwn(item, key) && typeof item.dashboard[feature] === "boolean") item[key] = item.dashboard[feature];
      const { [feature]: _gone, ...dashboard } = item.dashboard;
      item.dashboard = dashboard;
    }
  }
}
/** Accept an older Settings client, but project/save its Office edit using the canonical field. */
export function officeInputPatch(value: Record<string, any>): Record<string, any> {
  const result = { ...value };
  for (const [feature, key] of SEPARATE) {
    if (result.dashboard && typeof result.dashboard === "object" && !Array.isArray(result.dashboard) && Object.hasOwn(result.dashboard, feature)) {
      const { [feature]: given, ...dashboard } = result.dashboard;
      result.dashboard = dashboard;
      if (!Object.hasOwn(value, key)) result[key] = given;
    }
  }
  return result;
}
export function hasLegacyOffice(fleet: any): boolean {
  return [fleet?.defaults, ...Object.values(fleet?.instances ?? {})].some((item: any) => item?.dashboard && SEPARATE.some(([feature]) => Object.hasOwn(item.dashboard, feature)));
}

/**
 * The features switched off in a fleet config for `name`: each feature's own switch where the instance has one, else
 * the default's, else allowed (off for OFF_UNLESS_ON). `name` with no own `instances` entry (a ClassicBot identity) gets the defaults'.
 */
export function dashboardFeaturesOffIn(fleet: unknown, name: string): DashboardFeature[] {
  const f = fleet && typeof fleet === "object" ? fleet as { defaults?: { dashboard?: unknown }; instances?: Record<string, { dashboard?: unknown } | undefined> } : {};
  const instances = f.instances && typeof f.instances === "object" ? f.instances : {};
  const inst = Object.hasOwn(instances, name) ? instances[name] : undefined;            // a name is a key of its own, never an inherited one
  return dashboardFeaturesOff({ ...dashboardAccessOf(f.defaults), ...dashboardAccessOf(inst) });
}

/**
 * Whether `name` is a fleet instance (an `instances` entry of its own) with the task board switched off: the board does
 * not take it as a card's assignee and sends it no notices (TaskBoard.setBoardOff, TaskBoardWaker's boardOff). Any
 * other name — a person, a ClassicBot room — is not one.
 */
export function taskBoardOffIn(fleet: unknown, name: string): boolean {
  const instances = (fleet as { instances?: unknown } | null | undefined)?.instances;
  if (!instances || typeof instances !== "object" || !Object.hasOwn(instances, name)) return false;
  return dashboardFeaturesOffIn(fleet, name).includes("task_board");
}
/** The fleet's instances with the task board switched off, by name (the dashboard's assignee pickers mark them). */
export function taskBoardOffNames(fleet: unknown): string[] {
  const instances = (fleet as { instances?: unknown } | null | undefined)?.instances;
  return instances && typeof instances === "object" ? Object.keys(instances).filter((n) => taskBoardOffIn(fleet, n)).sort() : [];
}

/**
 * (a) An agent without the task board is not told to use it: the built-in workflow's task board section ("## Progress
 * Tracking", up to the next section) leaves its instructions, and a CLI agent's `agend-agent task …` lines theirs.
 */
export function withoutTaskBoardGuidance(workflow: string): string {
  return workflow.replace(/^## Progress Tracking\b[\s\S]*?(?=^## |(?![\s\S]))/m, "");
}
export function withoutTaskCommands(cli: string): string {
  return cli.split("\n").filter((line) => !/^\s*agend-agent task\b/.test(line) && !line.includes(TASK_CARD_REF_SLOT)).join("\n");
}

/**
 * How an agent points at a card in a reply (an agent once built `http://localhost:…/ui/fleet?card=M-3` links, which do not
 * open from another machine or a phone). The web chat draws `#M-3` as a chip (src/ui/shared/chat-render.js). One sentence, written
 * here once and shown wherever the `task` tool is described, whatever the mode:
 *  - MCP mode (every runtime, a native Windows agent too): the `task` tool's description (channel/mcp-tools.ts);
 *  - CLI mode (`agent_mode: cli`, no MCP server): the Task Board section of agent-cli-instructions.md, which holds
 *    TASK_CARD_REF_SLOT in its place (withTaskCardRef fills it; withoutTaskCommands drops it with the board's commands);
 *  - an agent already running keeps the tool description it loaded: agent-whats-new.ts tells it once.
 * Each agent reads exactly one of the first two, so the steady cost is this one sentence, once.
 */
export const TASK_CARD_REF_HINT = "In a reply, write a card as #M-3, not a URL: the web chat shows it as a chip.";
/** Where agent-cli-instructions.md says it (a comment line in its Task Board commands). */
export const TASK_CARD_REF_SLOT = "{{TASK_CARD_REF_HINT}}";
export function withTaskCardRef(cli: string): string {
  return cli.replaceAll(TASK_CARD_REF_SLOT, TASK_CARD_REF_HINT);
}

/**
 * how an agent reports on a card. The person reads the CARD (its result, its timeline, its files), not the agent's chat
 * or a path on its machine — an agent once finished with "design document: /data/workspaces/planner/design.md" and the person
 * could open nothing. Written once, told once to an agent already running (agent-whats-new.ts); the rule itself is in the
 * built-in workflow's Progress Tracking, the `task-board` skill and the CLI reference's `attach` line. Not in the tool's
 * description, whose size is pinned (tests/task-card-ref-hint.test.ts).
 */
export const TASK_REPORT_HINT = "Report ON the card, not only in chat: a short Markdown `result` (what was done, how it was checked), the content as a comment (what it is, how to open it), and the finished file (`attach`: the one thing to open, not the source). A path on your machine is not delivery: the person cannot open it.";

/** (b) What an agent is told when the person switches the task board on for it (its tool list follows at once). */
export const TASK_BOARD_ON_NOTICE = "[Task board] The person switched the task board on for you: the `task` tool is in your tool list now. "
  + "Start with `task mine` (your work on the board); open a main task for multi-step work you are asked for, split it into sub tasks, "
  + "keep its state current, and finish a card with done — one that waits for confirmation goes to review: the person confirms the cards they handed out, an agent the cards it handed out. "
  + "A later [Task board] notice is news on your cards: act on it with the `task` tool.";

/** (b) The task board went from switched off to allowed between two resolved configs of one instance. */
export function taskBoardSwitchedOn(before: unknown, after: unknown): boolean {
  return dashboardFeaturesOff(before).includes("task_board") && !dashboardFeaturesOff(after).includes("task_board");
}
