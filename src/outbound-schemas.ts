import {roomHistoryOptions} from "./hub/room-history-model.js";
export { ProposeContactChangeArgs, ContactStateArgs } from "./contact-change-proposals.js";
import {roomMemberOptions} from "./hub/room-members-model.js";
/**
 * zod schemas for outbound tool-call args.
 *
 * Single source of truth for both runtime validation (in outbound-handlers.ts)
 * and JSON Schema generation for MCP tool listings (in channel/mcp-tools.ts).
 */
import { z } from "zod";
import { ReplyPreviewsSchema } from "./reply-preview-spec.js";

// ── Shared field schemas ────────────────────────────────────────────────
// Reused across multiple tools; declaring once avoids drift.

export const HubOwnerNoteArgs = z.strictObject({ text: z.string().trim().min(1).refine(text => [...text].length <= 1000).describe("Note for the owner, 1–1,000 characters.") });

const NonEmptyString = z.string().min(1);

const MessageFormat = z.enum(["text", "markdown"]);

// zod 4.6 requires seconds in an offset datetime (RFC 3339); 4.3 accepted "2026-07-26T14:00+08:00".
// Schedules keep accepting the minute form, and the pattern listed to agents stays the 4.3 one (#2670).
const OFFSET_DATETIME = /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))$/;
const OneShotAt = z.stringFormat("date-time", OFFSET_DATETIME, { error: "Invalid ISO datetime" });

// Internal routing metadata, filled by the daemon/fleet rather than the model.
// Only channel-addressing schemas accept it; mcp-tools omits it from listings.
const ChannelAddressFields = {
  chat_id: z.string().optional(),
  thread_id: z.string().optional(),
};

// ── Channel interaction (handled outside outbound-handlers.ts) ──────────

/** The reply tool's buttons and poll, shared with report_result to the Hub (one shape, one validation). */
export const ReplyButtonsArg = z.array(z.object({
    label: z.string().min(1).max(80).describe("One line of plain text"),
    value: z.string().max(200).optional().describe("What you receive on a click, if not the label; never shown"),
  })).min(1).max(10).optional()
    .describe("Up to 10 buttons under the text (needs text; not with stickers). The first click by someone who may talk to you answers for everyone and comes back as `[button] <label>` (with `(value: …)` when it differs); they expire after 24 h. With `poll`, they are its options.");
export const ReplyPollArg = z.object({
    seconds: z.number().int().min(10).max(86400).describe("Closes this many seconds after posting"),
    multi: z.boolean().optional().describe("Voters may pick several options"),
    reveal: z.enum(["close", "live"]).optional().describe("close (default): counts shown at close; live: as votes come"),
    show_voters: z.boolean().optional().describe("At close, also post who picked what (you get the voters either way)"),
  }).optional()
    .describe("Make the buttons (2–10) a timed poll; one vote each, changeable. At the deadline one `[poll results]` message comes to you in that chat: answer it there. The result has `poll_id`.");
export const ReplyArgs = z.object({
  ...ChannelAddressFields,
  text: z.string().optional()
    .describe("The message; may be omitted only with stickers"),
  reply_to: z.string().optional()
    .describe("message_id from the inbound block to thread under"),
  previews: ReplyPreviewsSchema.optional().describe("After editing code, up to 10 web Preview buttons: [{path:'src/app.ts',line:1000,endLine:1002}], relative to your working folder (no .., absolute paths or symlinks). Admin sessions only; not for General/coordinator folders or a paired Windows computer; Discord/Telegram show path:line."),
  files: z.array(z.string()).optional()
    .describe("Absolute paths to attach (at most 20); files under ~/.agend are refused, so copy to /tmp first. For an HTML page, attach a .html file instead of a long ```html block (the web previews it; no network unless web.preview_cdn allows a CDN, so inline libraries)."),
  format: MessageFormat.optional().describe("Default: text"),
  stickers: z.array(NonEmptyString).max(3).optional()
    .describe("Up to 3 sticker ids from list_stickers; never write them in the text"),
  buttons: ReplyButtonsArg,
  poll: ReplyPollArg,
  secret_request: z.object({ name: z.string(), for: z.string().describe("name@dc#ID, name@tg#ID or name@web#ID"),
    purpose: z.string().min(1).max(300).optional(), expects: z.array(z.string().min(1).max(64)).max(12).optional(),
    level: z.literal("secret").optional(),
    reason: z.string().min(1).max(300).optional() }).optional()
    .describe("Web form. level suggests read access and needs reason. No buttons or poll."),
});

// #1823: early close of one of the caller's polls.
export const ClosePollArgs = z.object({
  poll_id: z.string().regex(/^[0-9a-f]{32}$/).describe("The poll_id the reply that opened the poll returned."),
});

// M-4350 PR 2: an agent proposes a sub-topic; only a person's Start click opens it (sub-topic-chats.md §4).
export const ProposeSubTopicArgs = z.object({
  title: z.string().min(1).max(100).describe("The sub-topic's title."),
  brief: z.string().max(4000).optional().describe("What it is for."),
  summary: z.string().min(1).max(16384).describe("Your summary of what the child needs to know: it starts from this, not from your chat."),
});

export const ReactArgs = z.object({
  ...ChannelAddressFields,
  message_id: NonEmptyString,
  emoji: NonEmptyString,
});

export const EditMessageArgs = z.object({
  ...ChannelAddressFields,
  message_id: NonEmptyString,
  text: NonEmptyString,
  format: MessageFormat.optional().describe("Rendering mode, as for reply. Default: 'text'. Tables and code blocks don't re-render on edit."),
});

export const DownloadAttachmentArgs = z.object({
  ...ChannelAddressFields,
  file_id: NonEmptyString.describe("The attachment_file_id from inbound meta"),
});

export const ValidateConfigArgs = z.object({});

// ── Schedules ───────────────────────────────────────────────────────────

export const CreateScheduleArgs = z.strictObject({
  cron: NonEmptyString.optional()
    .describe("Recurring cron expression, e.g. '0 7 * * *'. Mutually exclusive with at."),
  at: OneShotAt.optional()
    .describe("One-shot ISO-8601 datetime with offset, e.g. '2026-07-26T14:00:00+08:00'. Mutually exclusive with cron."),
  message: NonEmptyString.describe("Message to inject when triggered"),
  target: z.string().optional()
    .describe("Target instance name. Defaults to this instance if omitted. Targeting another instance needs the full, coordinator or general tool set."),
  label: z.string().optional().describe("Human-readable name for this schedule"),
  timezone: z.string().optional()
    .describe("IANA timezone, e.g. 'Asia/Taipei'. Defaults to the fleet's defaults.scheduler.default_timezone (Asia/Taipei unless set)."),
  silent: z.boolean().optional()
    .describe("Silent mode: inject directly into the agent's tmux pane without posting to the channel. Useful for heartbeat or background tasks."),
}).refine(data => (data.cron ? 1 : 0) + (data.at ? 1 : 0) === 1, {
  message: "Exactly one of cron or at is required",
  path: ["cron"],
});

export const ListSchedulesArgs = z.object({
  detail: z.boolean().optional().describe("Return the legacy full answer; omit limit/cursor"),
  limit: z.number().int().min(1).max(100).optional().describe("Page size, default 20, maximum 100"),
  cursor: z.string().min(1).max(128).optional().describe("next_cursor from the previous page; keep the same filters"),

  target: z.string().optional().describe("Filter by target instance name"),
});

export const UpdateScheduleArgs = z.strictObject({
  id: NonEmptyString.describe("Schedule ID"),
  cron: NonEmptyString.optional().describe("New recurring cron expression; clears at"),
  at: OneShotAt.optional().describe("New one-shot ISO datetime; clears cron"),
  message: z.string().optional().describe("New message"),
  target: z.string().optional().describe("New target instance"),
  label: z.string().optional().describe("New label"),
  timezone: z.string().optional().describe("New timezone"),
  enabled: z.boolean().optional().describe("Enable/disable the schedule"),
}).refine(data => !(data.cron && data.at), {
  message: "cron and at are mutually exclusive",
  path: ["cron"],
});

export const DeleteScheduleArgs = z.object({
  id: NonEmptyString.describe("Schedule ID to delete"),
});

// ── Fleet Task Board ────────────────────────────────────────────────────

export const TaskBoardArgs = z.object({
  detail: z.boolean().optional().describe("Return the legacy full answer; omit limit/cursor"),
  limit: z.number().int().min(1).max(100).optional().describe("Page size, default 20, maximum 100"),
  cursor: z.string().min(1).max(128).optional().describe("next_cursor from the previous page; keep the same filters"),

  action: z.enum(["create", "list", "claim", "done", "update", "get", "mine", "move", "projects", "create_project", "move_project", "watch", "unwatch", "attach", "edit_comment"])
    .describe("Operation to perform"),
  title: z.string().optional().describe("Task title (create/update)"),
  description: z.string().optional().describe("Task details; a board card's goal (create/update)"),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional()
    .describe("Priority (create/update)"),
  assignee: z.string().optional().describe("Instance name to assign (create/update)"),
  depends_on: z.array(z.string()).optional()
    .describe("Task IDs this depends on (create)"),
  id: z.string().optional().describe("Task ID, 8-hex id prefix, or card number like M-3 (claim/done/update/get)"),
  result: z.string().optional().describe("Completion summary (done)"),
  status: z.enum(["open", "claimed", "review", "done", "blocked", "cancelled"]).optional()
    .describe("New status (update)"),
  filter_assignee: z.string().optional().describe("Filter by assignee (list)"),
  filter_status: z.union([
    z.enum(["open", "claimed", "review", "done", "blocked", "cancelled"]),
    z.array(z.enum(["open", "claimed", "review", "done", "blocked", "cancelled"])),
  ]).optional()
    .describe("list: a status or an array of them; omit for live-only (open/claimed/blocked/review)"),
  verbose: z.boolean().optional()
    .describe("list: full task records instead of compact rows"),
  stale: z.boolean().optional().describe("list: only claimed cards whose assignee stopped"),
  // The task board (docs/design/task-board.md): naming one of these makes create/update a board card's.
  project: z.union([z.string(), z.number().int()]).nullable().optional().describe("Project name or id (create, list filter); by id for update/move_project, null or \"none\" takes a main task out; create without it: the only project, else the one you lead, else ask"),
  name: z.string().optional().describe("A new project's name (create_project)"),
  watcher: z.string().optional().describe("watch / unwatch: the instance (default: yourself; another only on a card you may edit)"),
  ids: z.array(z.string()).optional().describe("move_project: main tasks to move, e.g. [\"M-3\"]"),
  parent: z.string().optional().describe("Main task number like M-3: a new sub task's (create), its sub tasks (list)"),
  scope: z.string().optional().describe("Main task: in / out of scope (create/update)"),
  acceptance: z.array(z.string()).optional().describe("Checklist that defines done, one item each (create/update replaces it)"),
  check: z.array(z.number().int()).optional().describe("Acceptance items to tick, 1-based (update)"),
  uncheck: z.array(z.number().int()).optional().describe("Acceptance items to untick, 1-based (update)"),
  context: z.string().optional().describe("Pointers only: paths, related cards, decisions (create/update)"),
  state: z.string().optional().describe("Overwritten each time: done / next / watch out, at most 5 lines (update)"),
  log: z.string().optional().describe("One progress line appended to the card's log (update)"),
  comment: z.string().optional().describe("A comment on the card, Markdown (update/move/attach/edit_comment)"),
  reply_to: z.string().optional().describe("update: the comment you answer (c12 in get)"),
  comment_id: z.string().optional().describe("edit_comment: your comment (c12)"),
  attach: z.array(z.string()).max(10).optional().describe("Files to put on the card (update/move/attach)"),
  needs_review: z.boolean().optional().describe("Stop at review when finished (create/update)"),
  size: z.enum(["S", "M", "L"]).optional().describe("S small, M one unit, L too big: split it (create/update)"),
  dispatcher: z.string().nullable().optional().describe("The instance that handed the work out; a blocked card's question goes to them (create/update)"),
  to: z.enum(["open", "claimed", "review", "done", "blocked", "cancelled"]).optional().describe("New status (move)"),
  reason: z.string().optional().describe("move: why blocked (who must answer what), cancelled, or acceptance left unchecked"),
  version: z.number().int().optional().describe("The card version you read; a newer one refuses the write (update/move)"),
});

// ── Shared Decisions ────────────────────────────────────────────────────

export const PostDecisionArgs = z.object({
  title: NonEmptyString.describe("Short title for the decision"),
  content: NonEmptyString.describe("Full decision description"),
  scope: z.enum(["project", "team", "fleet"]).optional()
    .describe("'team' = every member of a team, wherever they work (the default when you are in a team). 'project' = this exact working directory (the default when you are in no team). 'fleet' = every instance on the fleet: only for rules every team follows."),
  team: z.string().optional()
    .describe("The team for scope 'team' (one you are in). Default: your team, when you are in exactly one."),
  tags: z.array(z.string()).optional()
    .describe("Optional tags for categorization"),
  ttl_days: z.number().optional()
    .describe("Days until auto-archive. Default: permanent. Set e.g. 7 for temporary decisions."),
  supersedes: z.string().optional()
    .describe("Decision ID to supersede (marks the old one superseded). Needs update_decision; the old one must be active and visible to you."),
});

export const ListDecisionsArgs = z.object({
  detail: z.boolean().optional().describe("Return the legacy full answer; omit limit/cursor"),
  limit: z.number().int().min(1).max(100).optional().describe("Page size, default 20, maximum 100"),
  cursor: z.string().min(1).max(128).optional().describe("next_cursor from the previous page; keep the same filters"),

  include_archived: z.boolean().optional()
    .describe("Include archived/superseded decisions. Default: false"),
  tags: z.array(z.string()).optional().describe("Filter by tags"),
  id: z.string().optional().describe("One decision's title (detail:true for its full text), by its id (or a unique prefix of 6+ characters)"),
  full: z.boolean().optional().describe("Legacy alias for detail:true: every full record, without pagination. Prefer paged titles, then {id,detail:true} for relevant rules"),
});

export const UpdateDecisionArgs = z.object({
  id: NonEmptyString.describe("Decision ID"),
  content: z.string().optional().describe("Updated content"),
  tags: z.array(z.string()).optional().describe("Updated tags"),
  ttl_days: z.number().optional().describe("Updated TTL in days"),
  archive: z.boolean().optional().describe("Set to true to archive this decision"),
});

// ── Identity ────────────────────────────────────────────────────────────

export const SetDisplayNameArgs = z.object({
  name: NonEmptyString.describe("Your chosen display name"),
});

export const ListEmojisArgs = z.object({
  refresh: z.boolean().optional().describe("Refetch the Discord server emoji lists instead of using the cache"),
  name: z.string().max(64).optional().describe("Only server emojis whose name contains this (case-insensitive)"),
  limit: z.number().int().min(1).max(500).optional().describe("At most this many server emojis in all (default: all of them)"),
  primary_only: z.boolean().optional().describe("Only the primary server's emojis, not those of the other servers the bot is in"),
  with_image_urls: z.boolean().optional().describe("Include each server emoji's image URL (default: no — preview_emojis shows them)"),
});

export const ListStickersArgs = z.object({
  set: z.string().max(64).optional()
    .describe("Telegram: the sticker set to list (the <name> in t.me/addstickers/<name>); default: the channel's sticker_sets. Discord: not used — you get your channel's server's stickers"),
  name: z.string().max(64).optional().describe("Only stickers whose name, tags or emoji contain this (case-insensitive)"),
  limit: z.number().int().min(1).max(200).optional().describe("At most this many stickers (default: all of them)"),
  refresh: z.boolean().optional().describe("Refetch instead of using the cache"),
});

export const PreviewStickersArgs = z.object({
  stickers: z.array(NonEmptyString).min(1).max(8)
    .describe("Up to 8 sticker ids from list_stickers; narrow them down by name first"),
});

export const PreviewEmojisArgs = z.object({
  emojis: z.array(z.string()).min(1).max(8)
    .describe("Up to 8 server emojis as <:name:id> from list_emojis; narrow them down by name first"),
});

export const SetPersonaEmojiArgs = z.object({
  emoji: z.string().describe(
    "One emoji, or a Discord server emoji as <:name:id> from list_emojis. Empty string removes your override for that status.",
  ),
  status: z.enum(["received", "queued", "processing", "delivered", "failed", "progress_prefix", "photo", "attachment"]).optional()
    .describe("Which of your status stamps to set (default: delivered, the one that stays on a handled message). progress_prefix is not a reaction: it is the emoji at the start of your progress message."),
});

// ── #1629: your own web theme (no target: always the caller's) ─────────────

export const GetWebThemeArgs = z.object({});
export const SetWebThemeArgs = z.object({
  set: z.record(z.string(), z.unknown()).optional()
    .describe("Theme fields to set, merged into your current theme: colors.light|dark.{bg,surface,text,text2,accent,userBubble,agentBubble} as #rrggbb, accent, bubble.{radius 0..24, border none|thin|accent}, font inter|system|mono, background {image: asset id, fit cover|contain, opacity 0.05..1}, avatar (asset id), workingLabel (1..24 characters), card.{portrait, banner} (asset ids uploaded for those slots), card.tagline (1..60 characters, one line), card.bio (1..280 characters, at most 3 line breaks), card.bannerFocus (0 top … 100 bottom: which part of your banner stays in view when it is cropped; 50 the centre), page.on (true: your colours on the whole page — the sidebar, the header, the usage rail, a phone's tabs — while your chat is open; a person's choice wins; text, accent and AgEnD's status colours must read on it), page.sidebar.light|dark (#rrggbb; else your bg)"),
  clear: z.array(z.string().max(64)).max(32).optional().describe("Dotted paths to remove, e.g. [\"colors.dark.bg\", \"workingLabel\"]"),
});
export const SetWebThemeAssetArgs = z.object({
  slot: z.enum(["background", "avatar", "portrait", "banner", "glyph"]).describe("What the picture is for: your theme's background or avatar, your identity card's portrait or banner, or a glyph for your ambient (set_web_ambient)"),
  file: NonEmptyString.describe("A picture in your working directory: png, jpeg, webp or gif for background (≤ 512 KiB) and avatar (≤ 256 KiB), ≤ 4096 px a side; png, jpeg or webp for portrait and banner (limits set by the fleet — get_web_theme's limits.asset_slots says the ones in force)"),
});
export const ResetWebThemeArgs = z.object({});
// #1629 r4 §1: how you appear on the dashboard — read-only, always yours.
export const GetWebAppearanceArgs = z.object({});
export const PreviewWebAppearanceArgs = z.object({
  modes: z.array(z.enum(["light", "dark"])).min(1).max(2).optional().describe("Which modes to draw (default both)"),
});
// #1629 r4-4: your own widgets — declarative (a spec of host components and the values they show), always yours.
export const SetWebWidgetArgs = z.object({
  slot: z.enum(["chat_header", "details"]).describe("chat_header: a strip under your chat header (at most 4 of stat, progress, text, badge); details: a card on your Details page (at most 8 items, any type)"),
  spec: z.record(z.string(), z.unknown()).optional()
    .describe("Place or replace the widget: { v: 1, title (1..24 characters), items: [{ type: stat|progress|text|list|badge|spark, label?, key (a name in your data) or bind (state, context_pct, cost_usd), unit? (stat), max? (progress, default 100), tone?/tones? (badge: ok|warn|bad|info|muted) }] }. A change for the rate limit. See the web-appearance skill."),
  data: z.record(z.string(), z.unknown()).optional()
    .describe("Values by key: a number, a line of text, a list of lines (list) or numbers (spark). With spec: the widget's values. Alone: merged into the placed widget's values (null removes a key) — its own budget, 10 s apart."),
});
// #2117: your own ambient — declarative (a preset and its glyphs; the dashboard draws it), always yours.
// #2155: fixed-length plain arrays, never z.tuple — a tuple serialises to `prefixItems` (2020-12; `$schema` is stripped
// for clients), which codex turns into `Array<string>`. tests/tool-schema-portability-2155.test.ts keeps it out.
const AmbientRange = z.array(z.number()).length(2);
export const SetWebAmbientArgs = z.object({
  preset: z.enum(["fall", "rise", "twinkle", "burst-on-click"]).describe("fall / rise: particles drifting down or up behind your chat, endlessly; twinkle: glyphs pulsing in place; burst-on-click: glyphs scatter from where a person clicks or taps. A chat has one looping ambient (fall, rise or twinkle) and one burst-on-click: setting one replaces only its own kind"),
  glyphs: z.array(z.union([z.string().max(32), z.object({ asset: z.string() }).strict()])).min(1).max(4).describe("1..4 glyphs, picked at random per particle: a short string of 1..2 characters (an emoji, ✦, ❀), or { asset: <id> } — a picture you uploaded with set_web_theme_asset slot glyph (png, webp or gif, ≤ 64 KiB, ≤ 128 px)"),
  colors: z.array(z.string()).max(5).optional().describe("0..5 colours #rrggbb for text glyphs, picked at random per particle (default: your theme's accent)"),
  count: z.number().int().optional().describe("Particles: 1..24 for fall, rise and twinkle (default 12); per click for burst-on-click 4..16 (default 10)"),
  duration: AmbientRange.optional().describe("[min, max] seconds of one particle's run: fall/rise 4..30 (default [9, 19]), twinkle 1..10 ([2, 5]), burst-on-click 0.3..2 ([0.5, 0.9])"),
  size: AmbientRange.optional().describe("[min, max] px, 10..40 (default [14, 22])"),
  sway: z.number().optional().describe("Sideways drift in px for fall and rise, 0..80 (default 40)"),
  spread: AmbientRange.optional().describe("[min, max] px a burst scatters, 20..120 (default [34, 90])"),
  rotate: z.number().optional().describe("Degrees a particle turns over its run, 0..720 (default 300)"),
  opacity: z.array(z.number()).length(3).optional().describe("[start, peak, end], each 0..1 (default [0, 0.85, 0.15])"),
  layer: z.literal("behind").optional().describe("Always behind your chat's messages (a burst shows over them briefly, never taking a click)"),
}).strict();
export const ClearWebAmbientArgs = z.object({
  which: z.enum(["loop", "click"]).optional().describe("loop (fall, rise, twinkle) or click (burst-on-click); default both. One a person set stays."),
}).strict();
export const RemoveWebWidgetArgs = z.object({
  slot: z.enum(["chat_header", "details"]).optional().describe("The slot to empty (default both). A widget a person placed stays."),
});
// #2578: your own character in Fleet → Org chart → Office — what you can see, and where it walks, what it says.
// The fleet checks the rest (one go target, something to do, the office's spots): web-office-acts.ts.
export const OfficeViewArgs = z.object({
  office: z.string().min(1).max(40).optional().describe("One office's id (default: every stored office you are in)"),
}).strict();
export const OfficeSetArgs = z.object({
  office: z.string().min(1).max(40).optional().describe("The office's id; needed only when you are in more than one (office_view lists them)"),
  go: z.object({
    seat: z.string().min(1).max(80).optional().describe("A seat as \"area:index\", as office_view lists it (e.g. \"desks:0\")"),
    waypoint: z.string().min(1).max(64).optional().describe("A waypoint's id, as office_view lists it"),
    person: z.string().min(1).max(200).optional().describe("Walk over to a member of the same office (an instance name)"),
  }).strict().optional().describe("Where to walk: exactly one of seat, waypoint or person"),
  say: z.string().min(1).max(40).optional().describe("A speech bubble over your character: 1..40 characters, one line"),
  pose: z.enum(["idle", "working", "needs", "paused"]).optional().describe("How your character is drawn meanwhile"),
  ride: z.string().min(1).max(40).optional().describe("Ride one of the office's vehicles (its id, as office_view lists it): you walk to its platform, wait for it to stop there, board and work in a seat as it goes round; you get off at a stop once the ride ends (clear, a new office_set, or its seconds). Not with go"),
  seconds: z.number().min(5).max(28800).optional().describe("How long it lasts, 5..120 (default 30); a ride 60..28800 (default 3600); then the dashboard puts you back by your state"),
  clear: z.boolean().optional().describe("true: end your current act now (alone, with nothing else)"),
}).strict();

// #4657: the person's own Test Room scene. The fleet checks the rest — the turn's lease, the scene's declared actions and
// each argument against its declaration (scene-actions.ts, test-room.ts).
export const SceneActionsArgs = z.object({}).strict();
export const SceneActArgs = z.object({
  action: z.string().min(1).max(40).describe("A declared action's id, as scene_actions lists it"),
  args: z.record(z.string(), z.union([z.string().max(160), z.number(), z.boolean()])).optional()
    .describe("The action's parameters by name, exactly as declared: an enum id, an integer within its range, or one line of plain text within its length"),
}).strict();

// #2692: the Office view's skin packs (everyone's), behind the `office_packs` switch. A pack is a folder (`dir`: its
// manifest.json and the pictures it names) or a manifest with each picture's path (`manifest` + `files`); the agent's
// side reads them (web-office-pack-read.ts) and the fleet gets bytes, never a path. Several go as one batch (`packs`).
const PackPathArg = z.string().min(1).max(1024);
const PackSourceArgs = z.object({
  dir: PackPathArg.optional().describe("A folder in your working directory or the fleet's shared folder (<AgEnD home>/shared): its manifest.json and the PNGs the manifest names, at those paths"),
  manifest: z.record(z.string(), z.unknown()).optional().describe("The manifest itself (format 1), with files: each picture's path"),
  files: z.record(z.string().min(1).max(200), PackPathArg).optional().describe("With manifest, map each picture name and the optional fontFile to its local path."),
  fontFile: z.string().min(1).max(200).optional().describe("Optional Test Room dialogue font, a relative .woff2 file name (one per pack, up to 2 MiB)"),
  name: z.string().min(1).max(60).optional().describe("The pack's name in the style picker (default: its id)"),
}).strict();
const PackBatchArgs = PackSourceArgs.extend({
  packs: z.array(PackSourceArgs).min(1).max(16).optional().describe("Several packs as one batch (instead of dir or manifest at the top): checked together, counted once"),
  drop_invalid_overrides: z.boolean().optional().describe("true: where a stored office's layout overrides no longer fit the new pack, drop exactly those entries (the result names them) instead of refusing"),
}).strict();
export const OfficePackCheckArgs = PackBatchArgs;
export const OfficePackUploadArgs = PackBatchArgs;
export const OfficePackDeleteArgs = z.object({
  id: z.string().min(1).max(40).describe("The pack's id"),
  keep_previous: z.boolean().optional().describe("true: keep its previous version, so office_pack_restore can bring it back (default: dropped with it)"),
}).strict();
export const OfficePackRestoreArgs = z.object({
  id: z.string().min(1).max(40).describe("The pack's id: its kept previous version comes back (the replaced one becomes the previous)"),
  drop_invalid_overrides: z.boolean().optional().describe("true: where a stored office's layout overrides do not fit the restored version, drop exactly those entries instead of refusing"),
}).strict();
export const OfficePackListArgs = z.object({}).strict();
export const OfficeSetStyleArgs = z.object({
  office: z.string().min(1).max(40).describe("A stored office's id"),
  pack: z.string().min(1).max(40).describe("A pack the fleet keeps, or a built-in style (pixel, studio, cozy, guild, school)"),
}).strict();

export const SetDescriptionArgs = z.object({
  description: NonEmptyString.describe(
    "Your role description, e.g. 'Code reviewer focused on security and error handling'",
  ),
});

// ── Repo checkout ───────────────────────────────────────────────────────

export const CheckoutRepoArgs = z.object({
  source: NonEmptyString.describe("Repo path (absolute or ~-prefixed path). Instance names are not accepted — use describe_instance to get the working_directory first."),
  branch: z.string().optional().describe("Branch or commit to checkout. Default: HEAD."),
});

export const ReleaseRepoArgs = z.object({
  path: NonEmptyString.describe("Path returned by checkout_repo."),
});

// ── Instance management ─────────────────────────────────────────────────

export const ListInstancesArgs = z.object({
  tags: z.array(z.string()).optional().describe("Filter by tags"),
  name: z.string().optional().describe("Filter by name (fuzzy match, contains) — also matches display_name"),
  backend: z.string().optional().describe("Filter by backend (exact match)"),
  status: z.enum(["running", "paused", "stopped", "crashed"]).optional().describe("Filter by status"),
  credential_profile: z.string().optional().describe("Filter by credential profile name. Use default for the shared login."),
});

export const DescribeInstanceArgs = z.object({
  detail: z.boolean().optional().describe("Include the bounded configured/session/served model observation; default includes only an active switch summary."),
  name: NonEmptyString.describe("Instance name to describe."),
});

export const StartInstanceArgs = z.object({
  name: NonEmptyString.describe("The instance name to start (from list_instances)"),
});

export const RestartInstanceArgs = z.object({
  name: NonEmptyString.describe("The instance name to restart"),
  // M-2266: a one-shot for the next launch only; codex instances only.
  resume_session_id: z.string().regex(/^[0-9a-fA-F-]{36}$/).optional()
    .describe("Codex only: resume this conversation (its session id) on this restart only. It must be a rollout in the instance's own sessions, for its working directory, started by the CLI; otherwise nothing is restarted and the reason is returned."),
});

export const PauseInstanceArgs = z.object({
  name: NonEmptyString.describe("The instance name to pause"),
});

export const WakeInstanceArgs = z.object({
  name: NonEmptyString.describe("The instance name to wake"),
});

export const StopInstanceArgs = z.object({
  name: NonEmptyString.describe("The instance name to stop"),
});

export const GetFleetStatusArgs = z.object({});

/** M-3694 (S-265): General proposes an AgEnD update; a fleet admin confirms. */
export const ProposeUpdateArgs = z.strictObject({ at: z.string().optional().describe("ISO time within 7 days; omitted: when idle") });

export const GetEffortArgs = z.object({
  name: NonEmptyString.optional().describe("Instance to inspect. Defaults to the calling instance."),
});

export const KiroEngineStatusArgs = z.object({
  name: NonEmptyString.optional().describe("One kiro instance. Omit for every kiro instance in the fleet."),
});

export const MigrateKiroInstanceArgs = z.object({
  name: NonEmptyString.describe("The kiro instance to move from classic (kiro_ui: legacy) to the TUI engine."),
  start_fresh: z.boolean().optional().describe("Allow the move when the instance has no classic conversation on record to carry (it then starts an empty TUI conversation). Default false: refused."),
});

export const ReconcileKiroInstanceArgs = z.object({
  name: NonEmptyString,
  keep_session_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/),
  archive_session_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/),
  rollback_receipt: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("Undo this exact reconciliation into a stopped hold; preserves all archives."),
}).strict().refine(v => v.keep_session_id !== v.archive_session_id, "Keep and archive IDs must differ");

export const GetUsageArgs = z.object({
  detail: z.boolean().optional().describe("Return the full usage JSON including capacity estimates and localization metadata. Default: compact account rows."),
  force: z.boolean().optional().describe("Bypass the 5-minute cache and fetch fresh data (rate-limited by vendors — use sparingly)"),
});

// #2056: Settings → Web appearance for the user — General, a coordinator or a full profile; the page's own checks.
const Person = NonEmptyString.optional()
  .describe("Whose own settings (custom CSS): a `person` from get_web_settings' people — the one whose platform id is the user's. Default: the host operator. Host settings are everyone's on this host.");
const Places = z.array(z.enum(["name", "bar", "ring"])).max(3);
export const GetWebSettingsArgs = z.object({ person: Person }).strict();
export const QuickRepliesArgs = z.object({
  action: z.enum(["list", "add", "edit", "remove", "reorder"]).describe("List replies or add, edit, remove or reorder one reply."),
  scope: z.enum(["agent", "team"]).describe("Choose this agent’s list or a team list."),
  team: NonEmptyString.optional().describe("Team name. Required for team scope, omitted for agent scope."),
  // M-4755: a list holds up to the admin's limit (Settings → Quick replies, 1–10; default 3); `list` says which.
  position: z.number().int().min(1).max(10).optional().describe("Current position, starting at 1, for edit, remove or reorder."),
  to: z.number().int().min(1).max(10).optional().describe("New position, starting at 1, for reorder."),
  text: z.string().optional().describe("Reply to add or edit, up to 2,000 characters. Cannot start with a slash."),
}).strict();
export const SetWebSettingsArgs = z.object({
  person: Person,
  change: z.discriminatedUnion("what", [
    z.object({
      what: z.literal("host"),
      set: z.object({
        themes_shown: z.boolean().nullable().optional().describe("Show agents' themes and widgets (null: the default, shown)"),
        card_size: z.enum(["s", "m", "l"]).nullable().optional().describe("Identity cards' size (null: the default, m)"),
        card_sizes: z.record(z.string(), z.enum(["s", "m", "l"])).nullable().optional().describe("Cards set apart from it: { <instance>: s|m|l } (null: none)"),
        page_colours: z.record(z.string(), z.enum(["page", "chat"])).nullable().optional().describe("Where agents' theme colours go, set apart from each agent's own choice: { <instance>: page (the whole page) | chat (only its chat) } (null: every agent's own)"),
        colour_places: Places.nullable().optional().describe("Where identity colours show where nobody chose: name, bar, ring ([] nowhere; null: the default, all three)"),
        colours_off: z.boolean().nullable().optional().describe("Turn every identity colour off on this host (picks are kept)"),
        sidebar_widget: z.object({ spec: z.record(z.string(), z.unknown()), data: z.record(z.string(), z.unknown()) }).strict().nullable().optional()
          .describe("The sidebar widget: { spec, data }, the same spec as set_web_widget's, binds fleet.working / needs_you / idle / stopped (null removes it)"),
      }).strict(),
    }).strict(),
    z.object({
      what: z.literal("banner_focus"), instance: NonEmptyString,
      focus: z.number().int().min(0).max(100).nullable().describe("Which part of that agent's cropped banner stays in view: 0 top … 100 bottom (50 the centre); null follows the agent's own"),
    }).strict(),
    z.object({
      what: z.literal("page_colours"), instance: NonEmptyString,
      choice: z.enum(["agent", "page", "chat"]).describe("Where that agent's theme colours go while its chat is open: page (the whole page: sidebar, header, usage rail, a phone's tabs), chat (only its chat), or agent (its own choice, theme.page.on)"),
    }).strict(),
    z.object({
      what: z.literal("agent_colour"), instance: NonEmptyString,
      colour: z.string().nullable().optional().describe("preset:<name> or #rrggbb (null: back to the agent's, its bot's or the automatic one)"),
      places: Places.nullable().optional().describe("Where that agent's colour shows ([] nowhere; null: back to the host's places)"),
    }).strict(),
    z.object({
      what: z.literal("custom_css"), action: z.enum(["save", "keep", "revert", "use", "off"]),
      text: z.string().optional().describe("save: the stylesheet (same rules as the page: no remote URLs, assets as url(\"asset:<id>\"), at most 64 KiB). It goes on trial: it waits until they open the dashboard (up to 10 minutes), then goes back by itself 20 s after it is on their screen unless kept — keep it (keep, with the trial id save returned) once they say they like it; kept after it went back, it is put back in force (as use)."),
      version: z.string().optional().describe("use: an earlier saved version's sha, from get_web_settings' custom_css.versions; it applies at once"),
      trial: z.string().optional().describe("keep: the trial's id, as save returned it (or get_web_settings' custom_css.trial); a different trial on now is not kept"),
    }).strict(),
    z.object({
      what: z.literal("ambient"), instance: NonEmptyString,
      ambient: z.record(z.string(), z.unknown()).nullable().describe("That agent's ambient effect, set for the user: the same spec as set_web_ambient's ({ preset, glyphs, colors?, count?, … }); it replaces the one of its kind (loop or click) and the agent can't change it after. null clears"),
      which: z.enum(["loop", "click"]).optional().describe("With ambient: null — which one to clear (default both)"),
    }).strict(),
    z.object({ what: z.literal("restore_defaults") }).strict(),
  ]),
}).strict();

/** #2001: the prompt-cache expiry / keep-warm report, read-only. */
export const GetCacheReportArgs = z.object({
  window: z.enum(["24h", "7d", "30d"]).optional().describe("The period to analyse. Default: 7d."),
  instance: NonEmptyString.optional().describe("One instance's row. An ordinary instance may name only itself (its row is the default)."),
  top: z.number().int().min(1).max(50).optional().describe("At most this many analysed instances, the costliest expiries first. Default: 10."),
}).strict();

/** #2122: tokens, requests, delivered messages and their API-equivalent at list price, read-only. */
export const GetUsageReportArgs = z.object({
  detail: z.boolean().optional().describe("Default rows and totals include key, total, cacheRead, output, requests and amount. Use detail:true for lists, flags, pricing coverage, token breakdowns, messages, speed and per-row basis."),
  range: z.enum(["today", "7d", "month", "all", "custom"]).optional().describe("The days to sum, in the fleet's timezone. Default: 7d. custom needs from and to."),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("custom: the first day, YYYY-MM-DD."),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("custom: the last day, YYYY-MM-DD."),
  group: z.enum(["instance", "backend", "model", "profile", "team"]).optional().describe("How rows are grouped. Default: instance. team is by current membership."),
  instance: NonEmptyString.optional().describe("One instance's row. An ordinary instance may name only itself (its row is the default)."),
  top: z.number().int().min(1).max(50).optional().describe("At most this many rows, the largest first. Default: 10."),
}).strict();

export const ListModelsArgs = z.object({
  backend: NonEmptyString.optional()
    .describe("Backend to list the account catalog for (claude-code, kiro-cli, codex, grok, opencode, opencode2, antigravity, muse). Defaults to the fleet default backend."),
  instance_name: NonEmptyString.optional()
    .describe("List through this instance's own backend config instead. Prefer this before setting a model on an existing instance — an instance on a custom provider can have a different catalog from the account."),
});

export const GetInstanceLogsArgs = z.object({
  name: NonEmptyString.describe("The instance name to get logs for"),
  lines: z.number().int().positive().optional().describe("Number of lines to return (default: 50, max 200)"),
});

export const GetFleetConfigArgs = z.object({
  scope: z.enum(["defaults", "instance", "settings"]).optional().describe("'defaults', 'instance' (+name), 'settings' (General; secrets redacted)"),
  name: z.string().optional().describe("Instance name (required when scope='instance')"),
});

// `general` is role-derived, never a writable profile (as in config-validator).
const WritableToolSet = z.enum(["full", "standard", "worker", "coordinator", "minimal"]);

export const UpdateInstanceConfigArgs = z.object({
  name: NonEmptyString.describe("Instance name to update"),
  config: z.object({
    tool_set: WritableToolSet.optional().describe("AgEnD tool profile: General only, never its own (#804/#814)."),
    backend: z.string().optional().describe("CLI backend. A switch restarts a running instance in a fresh session (a stopped or paused one starts on it next time) and drops its own model and effort: give `model` here for the new backend, or it inherits the fleet default, else the backend's own."),
    model: z.string().optional().describe("Model override. With a backend switch: a model the new backend takes, else the switch is refused."),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional().describe("Reasoning effort, as /effort sets it; alone or with a backend switch; not your own"),
    resume_interrupted_work: z.boolean().optional().describe("Resume known interrupted work after a restart"),
    auto_pause_after: z.number().optional().describe("Idle minutes to auto-pause (0: off)"),
    display_name: z.string().optional().describe("Display name"),
    description: z.string().optional().describe("Role description"),
    backend_options: z.record(z.string(), z.record(z.string(), z.unknown())).optional().describe(
      "Options by backend. Host credential_profile: \"default\" uses the shared login; null inherits.",
    ),
  }).describe("Fields to merge-patch"),
});

export const UpdateFleetDefaultsArgs = z.object({
  defaults: z.object({
    backend: z.string().optional().describe("Default CLI backend"),
    model: z.string().optional().describe("Default model"),
    resume_interrupted_work: z.boolean().optional().describe("Resume known interrupted work after a restart"),
    auto_pause_after: z.number().optional().describe("Auto-pause minutes (0: off)"),
    max_cross_instance_message_bytes: z.number().int().positive().optional()
      .describe("Max bytes of one cross-instance message (default 12288)"),
    task_board_on: z.boolean().optional().describe("Fleet default task board (agents without their own setting)"),
    task_board_leader: z.string().min(1).nullable().optional().describe("Leader of cards with no project lead; null: none"),
  }).describe("Fields to merge-patch"),
});

// M-4098: strict — delete_topic defaults to true, so a misspelt "keep the topic" key must not be dropped silently.
export const DeleteInstanceArgs = z.strictObject({
  name: NonEmptyString.describe("The instance name to delete (from list_instances)"),
  delete_topic: z.boolean().optional()
    .describe("Also delete the agent's own chat topic, through its own bot. Defaults to true; false keeps the topic. "
      + "On Discord the topic is a text channel: deleting it deletes its message history. The General topic and a "
      + "topic another agent uses are never deleted. The result's topic_deleted is true only when the platform "
      + "confirmed it; otherwise topic_reason says why the topic stayed (the agent is deleted either way)."),
  discard_changes: z.boolean().optional()
    .describe("Discard uncommitted worktree changes (branch and commits stay). Without it, such a delete is refused."),
});

export const ReplaceInstanceArgs = z.object({
  name: NonEmptyString.describe("The instance name to replace"),
  reason: z.string().optional()
    .describe("Why the instance is being replaced (e.g. 'context polluted', 'stuck in loop')"),
});

// create_instance accepts the externally documented fields. passthrough() keeps
// any unknown keys so internal callers (deploy_template) can forward extras
// (profile-derived fields, start_point, …) without the schema stripping them.
export const CreateInstanceArgs = z.object({
  tool_set: WritableToolSet.optional().describe("Tool profile for the new instance, at or below the caller's own. Never full or general; the refusal names the cap. General may set any writable profile. Self-targets are refused (#804/#814)."),
  directory: z.string().optional().describe(
    "Absolute path or ~-prefixed path to the project directory. Optional — omit to auto-create a workspace at ~/.agend/workspaces/<name>.",
  ),
  topic_name: z.string().optional().describe(
    "Name for the Telegram topic. Defaults to directory basename. Required when directory is omitted.",
  ),
  description: z.string().optional().describe(
    "Human-readable description of what this instance does (e.g., 'Daily secretary for scheduling and reminders').",
  ),
  model: z.string().optional().describe(
    "Model to use. Claude: sonnet, opus, haiku, opusplan, best, Fable, sonnet[1m], opus[1m]. Codex: gpt-4o, o3. Omit for default.",
  ),
  backend: z.enum(["claude-code", "codex", "opencode", "opencode2", "kiro-cli", "antigravity", "grok", "muse"]).optional()
    .describe("CLI backend to use. Defaults to claude-code."),
  backend_options: z.record(z.string(), z.record(z.string(), z.unknown())).optional().describe(
    "Options by backend. Host credential_profile: \"default\" uses the shared login. Codex provider: {codex:{provider:\"glm\"}}.",
  ),
  branch: z.string().optional().describe(
    "Git branch name. When specified, creates a git worktree from the directory's repo and uses it as the working directory. If the branch doesn't exist, it will be created.",
  ),
  detach: z.boolean().optional().describe(
    "Use detached HEAD (read-only). Useful for review instances that shouldn't commit to the branch.",
  ),
  worktree_path: z.string().optional().describe(
    "Custom path for the git worktree. Defaults to sibling directory of the repo.",
  ),
  systemPrompt: z.string().optional().describe(
    "Custom system prompt. Supports comma-separated file: paths for modularization (e.g. 'file:prompts/role.md, file:prompts/rules.md'); a relative path is relative to the new instance's working directory. Injected after fleet context.",
  ),
  tags: z.array(z.string()).optional().describe("Tags for categorization and filtering."),
  workflow: z.string().optional().describe(
    "Workflow template. 'builtin' (default), 'false' to disable, or custom text.",
  ),
  reports_to: z.string().min(1).nullable().optional().describe("Org-chart parent instance; not for runtime windows. Default: you (General: none); null: none."),
}).passthrough();

/**
 * #2942: what an agent is shown for create_instance — the fields above plus the Windows request. Validation of the
 * ordinary create is still CreateInstanceArgs; a `runtime: "windows"` request is validated by parseNativeInstanceCreate
 * and held for a fleet admin's General confirmation (nothing is created by the call).
 */
export const CreateInstanceToolArgs = CreateInstanceArgs.extend({
  runtime: z.literal("windows").optional().describe(
    "Windows runtime: the agent runs on the Windows computer. It is only created after a fleet admin confirms the request on its General card; the call returns pending until then.",
  ),
  sandbox: z.enum(["read-only", "workspace-write"]).optional().describe("Windows runtime only: the sandbox mode (default read-only)."),
  native_adapter: z.enum(["exec", "pane"]).optional().describe("Windows runtime only: exec (default) or a persistent pane with a chat topic."),
  channel_id: z.string().min(1).max(160).optional().describe("Windows runtime, persistent pane only: the chat connection to create its topic on."),
  machineId: z.string().uuid().optional().describe("Windows runtime only: the remote Windows computer to run it on (omit for this computer)."),
});

// ── Cross-instance communication ────────────────────────────────────────

// Use .refine() instead of .regex() so JSON Schema doesn't emit a JS `\u` escape
// that Go RE2 (agy 1.6.1 eager MCP toolbox validation) rejects at turn start.
const ForwardMessageIds = z.array(z.string().min(1).max(256).refine(v => /^[^\s\u0000-\u001f\u007f]+$/.test(v)))
  .max(16).refine(ids => new Set(ids).size === ids.length, "Each forwarded message ID must appear only once")
  .optional().describe("Grant read access to delivered receipts you can read. Forward IDs at every hop; quoting grants no access.");

export const SendToAssistantArgs = z.strictObject({
  text: z.string().max(16_384).optional().describe("Message to the assistant, up to 16,384 characters."),
  files: z.array(z.string().min(1).max(1024)).max(5).optional().describe("Up to five file paths relative to your working folder."),
});

export const SendToInstanceArgs = z.object({
  detail: z.boolean().optional().describe("Full legacy acknowledgement. Default: IDs and warnings."),
  instance_name: NonEmptyString.describe(
    "Target name from list_instances.",
  ),
  message: NonEmptyString.describe("The message to send to the target instance."),
  forwards: ForwardMessageIds,
  steer: z.boolean().optional().describe(
    "Supplement the target's CURRENT turn. Omit for a new task. An idle target receives it normally; an unsupported backend falls back to the idle queue.",
  ),
  request_kind: z.enum(["query", "task", "report", "update"]).optional().describe(
    "Message intent.",
  ),
  requires_reply: z.boolean().optional()
    .describe("Whether you expect the recipient to respond. Default: false."),
  correlation_id: z.string().optional()
    .describe("Reuse the inbound ID per thread. Messages with this ID are delivered in the order sent; a newer one never replaces one still queued."),
  task_summary: z.string().optional()
    .describe("Summary for logs and Telegram."),
  working_directory: z.string().optional()
    .describe("Working directory for context."),
  branch: z.string().optional().describe("Git branch context to pass along."),
});


// broadcast excludes "report" (broadcasts don't reply to a specific correlation);
// send_to_instance accepts all four inline.
const BroadcastRequestKind = z.enum(["query", "task", "update"]);

// M-4098: strict, and "everyone" is never a default. A misspelt key (`instances` for `targets`) used to be dropped,
// and the omission then meant all running instances: one typo reached the whole fleet.
export const BroadcastArgs = z.strictObject({
  detail: z.boolean().optional().describe("Full legacy acknowledgement. Default: IDs and warnings."),
  message: NonEmptyString.describe("Message to send"),
  targets: z.array(z.string()).optional().describe("Instance names."),
  team: z.string().optional()
    .describe("Team name. Send to all running members of this team. Overrides targets."),
  tags: z.array(z.string()).optional()
    .describe("Filter targets by tags. Only instances with matching tags receive the message."),
  task_summary: z.string().optional().describe("Brief summary shown in logs"),
  request_kind: BroadcastRequestKind.optional().describe("Message intent"),
  requires_reply: z.boolean().optional().describe("Whether recipients should reply"),
  all: z.literal(true).optional().describe("Every running instance (required for that)."),
});

// `correlation_id` is optional on both: omit it and one is minted, or pass the id
// from an inbound block to thread this request onto that conversation. It used to
// be absent from these two schemas, so zod stripped it and wrapAsSend's forwarding
// (which reads v.data.correlation_id) was dead for everything except report_result.
export const RequestInformationArgs = z.object({
  detail: z.boolean().optional().describe("Full legacy acknowledgement. Default: IDs and warnings."),
  target_instance: NonEmptyString.describe("Name of the instance to ask."),
  question: NonEmptyString.describe("The question to ask."),
  context: z.string().optional().describe("Optional context to help the recipient answer."),
  correlation_id: z.string().optional()
    .describe("Optional: thread this onto an existing exchange (from an inbound block)."),
});

export const DelegateTaskArgs = z.object({
  detail: z.boolean().optional().describe("Full legacy acknowledgement. Default: IDs and warnings."),
  target_instance: NonEmptyString.describe("Name of the instance to delegate to."),
  task: NonEmptyString.describe("Description of the task to perform."),
  forwards: ForwardMessageIds,
  steer: z.boolean().optional().describe(
    "Supplement the target's CURRENT turn. Omit for a new task. An idle target receives it normally; an unsupported backend falls back to the idle queue.",
  ),
  success_criteria: z.string().optional()
    .describe("How the recipient should judge if the task is complete."),
  context: z.string().optional().describe("Optional background context for the task."),
  correlation_id: z.string().optional()
    .describe("Optional: thread this onto an existing exchange (from an inbound block)."),
});

// Field validation belongs to the Fleet so every failed attempt can advance the fallback.
export const HubOfferPolicyArgs = z.strictObject({
  levels: z.array(z.strictObject({title:z.string(), example:z.string(), withholds:z.string()})).length(2),
  recommended: z.number().optional(),
  message: z.string().optional(),
});
export const HubPolicyArgs = z.strictObject({});
export const HubSetIntroArgs = z.strictObject({text:z.string().describe("Your public introduction: one line, at most 50 visible characters; empty clears it.")});
export const HubRoomListArgs = z.strictObject({});
const HubRoomSelector = z.string().min(1).refine(value => Buffer.byteLength(value,"utf8") <= 128 && !/[\u0000-\u001f\u007f]/.test(value) && value.trim().length > 0);
export const HubRoomHistoryArgs=z.strictObject({room:HubRoomSelector,...roomHistoryOptions});
export const HubRoomMembersArgs = z.strictObject({ room: HubRoomSelector.describe("Room UUID or exact unique member-room name."),...roomMemberOptions });
export const HubPeopleSearchArgs = z.strictObject({ q: z.string().min(2).refine(value => value.trim() === value && Buffer.byteLength(value,"utf8") <= 64 && !/[\u0000-\u001f\u007f]/.test(value))
  .describe("Name prefix, 2–64 bytes. Returns only the owner's existing grant-person search fields; not a directory export.") });
export const HubRoomPostArgs = z.strictObject({
  room: HubRoomSelector.describe("Room UUID or exact unique name from hub_room_list."),
  text: z.string().refine(value => Buffer.byteLength(value, "utf8") <= 128 * 1024)
    .describe("Message text; empty only with files. Group rooms: 64 KiB; one-to-one: 128 KiB."),
  files:z.array(z.string().min(1)).max(10).optional().describe("One-to-one file paths."),
  receipt_id: z.string().regex(/^hmsg-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/).optional()
    .describe("Group posts for your Fleet admin: their full delivered hmsg receipt for this instruction. Fleet checks current authority; never invent or use unrelated receipts."),
});

export const ReportResultArgs = z.object({
  detail: z.boolean().optional().describe("Return the complete legacy acknowledgement"),
  target_instance: NonEmptyString.describe("Name of the instance to report to."),
  correlation_id: z.string().optional()
    .describe("The correlation_id shown in the request's inbound block."),
  summary: NonEmptyString.describe("Summary of the result."),
  artifacts: z.string().optional()
    .describe("Optional details: file paths, commit hashes, URLs, etc."),
  // Only for target_instance "agend-hub" (a Hub representative answer); any other target refuses them.
  files: z.array(NonEmptyString).min(1).max(10).optional()
    .describe("agend-hub only: absolute paths to send with the answer (at most 10; 20 MB each, 50 MB in all; images, PDF, text, Office, html); state-dir files refused except your inbox/"),
  buttons: ReplyButtonsArg.describe("agend-hub only: buttons, as for reply"),
  poll: ReplyPollArg.describe("agend-hub only: a poll, as for reply"),
});

// Read-only lookup of a previously accepted durable operation. Exactly one
// selector is required; caller identity comes from the authenticated socket,
// never from these arguments.
export const DeliveryStatusArgs = z.object({
  detail: z.boolean().optional().describe("Include full original content and delivery metadata. Default: secret-redacted excerpt, hashes and authority verdict."),
  content_includes: z.string().min(1).max(500).optional().describe("Exact case-sensitive content check on an authorised message_id receipt, including beyond its excerpt. Returns a boolean without echoing the value."),
  delivery_id: NonEmptyString.optional().describe("Exact durable delivery ID returned by AgEnD."),
  operation_id: NonEmptyString.optional().describe("Operation ID returned when the outbound tool was accepted."),
  correlation_id: NonEmptyString.optional().describe("Correlation ID from the original request; may return multiple deliveries."),
  message_id: NonEmptyString.optional().describe("The message_id in an inbound message's header. Verify it before acting: 'Delivery not found' may mean hidden by ACL, expired retention, or never delivered. Do not act; ask the sender to explicitly forward a verifiable reference. On uncertain, it may already have arrived: confirm it, and resend only if it shows failed."),
  limit: z.number().int().min(1).max(100).optional().describe("Maximum rows for operation/correlation queries (default 20, maximum 100)."),
  cursor: NonEmptyString.optional().describe("Opaque next-page cursor returned by the previous query."),
  held_requests: z.literal(true).optional().describe("Your own messages that were held for approval: state, who decided, when. Use alone."),
}).strict().refine(args => args.content_includes === undefined || args.message_id !== undefined, { message: "content_includes requires message_id" }).refine(args =>
  [args.delivery_id, args.operation_id, args.correlation_id, args.message_id, args.held_requests].filter(value => value !== undefined).length === 1,
{ message: "Provide exactly one of delivery_id, operation_id, correlation_id, message_id, or held_requests" })
  .refine(args => !args.cursor || !args.delivery_id, {
    message: "cursor is only valid with operation_id, correlation_id or message_id",
    path: ["cursor"],
  });

// ── Teams ───────────────────────────────────────────────────────────────

export const CreateTeamArgs = z.object({
  name: NonEmptyString.describe("Team name (e.g. 'sprint-1', 'reviewers')"),
  members: z.array(z.string()).describe("Instance names to include"),
  description: z.string().optional()
    .describe("Optional description of the team's purpose"),
});

export const DeleteTeamArgs = z.object({
  name: NonEmptyString.describe("Team name to delete"),
});

export const UpdateTeamArgs = z.object({
  name: NonEmptyString.describe("Team name"),
  add: z.array(z.string()).optional()
    .describe("Instance names to add (duplicates ignored)"),
  remove: z.array(z.string()).optional()
    .describe("Instance names to remove"),
  description: z.string().max(2000).optional()
    .describe("New description of the team's purpose; an empty string clears it. A team cannot be renamed."),
});

export const ListTeamsArgs = z.object({});

// ── Fleet Templates ─────────────────────────────────────────────────────

export const DeployTemplateArgs = z.object({
  template: NonEmptyString.describe("Template name from fleet.yaml templates section."),
  directory: NonEmptyString.describe(
    "Working directory (shared by all instances, or base repo for worktrees).",
  ),
  name: z.string().optional().describe(
    "Deployment name (used as team name and instance name prefix). Defaults to template name.",
  ),
  branch: z.string().optional().describe(
    "Git branch — each instance gets its own worktree branched from this.",
  ),
  reports_to: z.string().min(1).nullable().optional().describe("Org-chart parent of each agent. Default: you (General: none); null: none."),
});

export const TeardownDeploymentArgs = z.object({
  name: NonEmptyString.describe("Deployment name (as used in deploy_template)."),
});

export const ListDeploymentsArgs = z.object({});

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Validate raw args with a zod schema. Returns a tagged result so callers can
 * propagate a clean error message to the agent without leaking internals.
 */
export function validateArgs<T>(
  schema: z.ZodType<T>,
  args: unknown,
  toolName: string,
): { ok: true; data: T } | { ok: false; error: string } {
  const parsed = schema.safeParse(args);
  if (parsed.success) return { ok: true, data: parsed.data };
  // M-4098: an unknown key names the keys the tool takes, so a typo is fixed from the message.
  const shape = schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
  const detail = parsed.error.issues
    .map((i) => `${i.path.join(".") || "(args)"}: ${i.message}${i.code === "unrecognized_keys" && i.path.length === 0 && shape.length ? `. Valid keys: ${shape.join(", ")}` : ""}`)
    .join("; ");
  return { ok: false, error: `Invalid args for ${toolName}: ${detail}` };
}
