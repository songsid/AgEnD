/**
 * The `task` tool's board actions (step 2, docs/design/task-board.md), for both of the tool's doors — the MCP tool
 * over IPC (FleetManager.handleTaskCrud) and `agend-agent task` over HTTP (handleTaskCrudHttp):
 *
 * - `mine` — the caller's work; `projects` — the board's projects; `create_project`; `move_project` — main tasks to a
 *   project (or out of one), each card on its own (#3195);
 * - `move` — a card to another status, with the reason, result or comment the move needs;
 * - `create` or `update` naming a board field (a project, a parent, a checklist, state, a log line, a comment…); a new main
 *   task's project, when none is named, is settled by `placeNewMain` (the board's only project, the one the caller leads, or
 *   a question back to the person);
 * - `get` of a card on the board — the card as text, with the comments new to its assignee.
 *
 * Everything else is the tool's own and is answered as before (undefined here). The caller is the instance the tool
 * belongs to; the board's rules (scheduler/task-board.ts) decide what it may do. Answers are plain text.
 */
import { listOptions, pageRows } from "./agent-list-output.js";
import type { SchedulerDb } from "./scheduler/db.js";
import { CARD_PRIORITIES, CARD_SIZES, CARD_STATUSES, TaskBoardError, type Actor, type Card, type CardPatch, type CardPriority, type CardSize, type CardStatus, type DispatcherInput, type NewCard, type Project, type TaskBoard } from "./scheduler/task-board.js";
import { cardLine, cardText, myWorkText, oneLine, projectsText, sizeText, writeText } from "./scheduler/task-board-text.js";
import { spanText } from "./dispatcher-liveness.js";
import { TaskFileError } from "./scheduler/task-files.js";
import { t } from "./locale.js";

/** A `create` naming one of these opens a board card; without them it is the tool's plain task. */
const BOARD_CREATE = ["project", "parent", "scope", "acceptance", "context", "needs_review", "size", "dispatcher"] as const;
/** An `update` naming one of these edits the card on the board's terms; without them it is the tool's plain update. */
const BOARD_UPDATE = ["title", "description", "scope", "context", "state", "acceptance", "check", "uncheck", "log", "comment", "reply_to", "needs_review", "size", "depends_on", "version", "dispatcher", "project", "uploads"] as const;
/**
 * The fields each action reads, through either door (this file and the plain task in fleet-manager.ts). Anything else
 * is refused by name before anything is written (#3195): a field the tool would ignore must never look like a saved
 * change.
 */
export const ACTION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  create: ["title", "description", "priority", "assignee", "depends_on", "project", "parent", "scope", "acceptance", "context", "needs_review", "size", "dispatcher"],
  update: ["id", "title", "description", "priority", "assignee", "depends_on", "result", "status", "scope", "acceptance", "check", "uncheck", "context", "state", "log", "comment", "reply_to", "needs_review", "size", "dispatcher", "version", "project", "attach"],
  // Comment threads (docs/design/task-board.md): change the words of a comment of your own (its number is the `c12` `get` shows).
  edit_comment: ["id", "comment_id", "comment"],
  move: ["id", "to", "status", "reason", "result", "comment", "version", "attach"],
  // files on a card. `attach` (paths) is read on the agent's side (task-attach-client.ts); the fleet takes `uploads`.
  attach: ["id", "attach", "comment", "version"],
  claim: ["id"],
  done: ["id", "result"],
  get: ["id", "detail"],
  list: ["filter_assignee", "filter_status", "verbose", "project", "parent", "stale", "detail", "limit", "cursor"],
  mine: [],
  projects: [],
  create_project: ["name", "description"],
  move_project: ["ids", "project"],
  watch: ["id", "watcher"],
  unwatch: ["id", "watcher"],
};
/**
 * the fleet never opens a path an agent names. `attach` (file paths) is read by the agent's own side, which stages
 * the bytes (action `upload`, an internal action no agent is told of) and sends the write with `uploads`, the ids they were
 * staged under, in its place.
 */
const FLEET_FIELD: Readonly<Record<string, string>> = { attach: "uploads" };
const INTERNAL_ACTIONS: Readonly<Record<string, readonly string[]>> = { upload: ["name", "data_b64", "part"], release: ["uploads"] };

/** What to do instead, for the fields agents reach for most. */
const INSTEAD: Readonly<Record<string, string>> = {
  "update.parent": "a card's parent cannot be changed",
  "update.to": "use action \"move\" to change a card's status",
  "update.reason": "use action \"move\", which takes the reason with the status",
  "done.comment": "use action \"move\" with to: \"done\" and a comment, or comment with action \"update\"",
  // A path reaches the fleet only after the agent's own side has read the file (task-attach-client.ts); a caller that did not do that is out of date.
  "update.attach": "files are read on your side — use `agend-agent task attach`, or the task tool's attach, of this release",
  "move.attach": "files are read on your side — use `agend-agent task attach`, or the task tool's attach, of this release",
  "attach.attach": "files are read on your side — use `agend-agent task attach`, or the task tool's attach, of this release",
};

/**
 * The fields of `args` that its action does not take (any value, null included), or null when there are none. An
 * action the tool does not know is left to the tool's own error.
 */
export function unsupportedFields(args: Record<string, unknown>): string | null {
  const action = typeof args.action === "string" ? args.action : "";
  const allowed = Object.prototype.hasOwnProperty.call(INTERNAL_ACTIONS, action) ? INTERNAL_ACTIONS[action]!
    : Object.prototype.hasOwnProperty.call(ACTION_FIELDS, action) ? ACTION_FIELDS[action]!.map((f) => FLEET_FIELD[f] ?? f) : null;
  if (!allowed) return null;
  const extra = Object.keys(args).filter((k) => k !== "action" && args[k] !== undefined && !allowed.includes(k));
  if (!extra.length) return null;
  const hints = extra.map((k) => INSTEAD[`${action}.${k}`]).filter(Boolean);
  return `${action} does not take ${extra.map((k) => `"${k}"`).join(", ")}${hints.length ? ` (${hints.join("; ")})` : ""}. Nothing was changed.`
    + (allowed.length ? ` ${action} takes: ${allowed.join(", ")}.` : ` ${action} takes no other fields.`);
}

/** Words agents bring from other boards. */
const STATUS_ALIAS: Record<string, CardStatus> = { todo: "open", "to do": "open", doing: "claimed", in_progress: "claimed", "in progress": "claimed", waiting: "review" };

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strs = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined);
const nums = (v: unknown): number[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === "number") ? (v as number[]) : undefined);
const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
/** A comment's number as an agent writes it: 12, "12", "c12" or "#12" (what `get` shows is `c12`); anything else is refused by name. */
function commentNo(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  const m = typeof v === "number" ? /^(\d+)$/.exec(String(v)) : typeof v === "string" ? /^\s*[c#]?(\d{1,12})\s*$/i.exec(v) : null;
  if (!m || !Number(m[1])) throw new TaskBoardError("invalid", `"${field}" is a comment's number — the c12 that task get shows beside each comment; got ${JSON.stringify(v)}. Nothing was changed.`);
  return Number(m[1]);
}
// A dispatcher or project of null is a value (nobody / no project), not an absent field.
const has = (args: Record<string, unknown>, keys: readonly string[]) => keys.some((k) => args[k] !== undefined && (args[k] !== null || k === "dispatcher" || k === "project"));

function status(v: unknown, param = "to"): CardStatus {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  const known = (CARD_STATUSES as readonly string[]).includes(s) ? (s as CardStatus) : STATUS_ALIAS[s];
  if (!known) throw new TaskBoardError("invalid", `"${param}" is one of ${CARD_STATUSES.join(", ")}`);
  return known;
}
const priority = (v: unknown): CardPriority | undefined => ((CARD_PRIORITIES as readonly unknown[]).includes(v) ? (v as CardPriority) : undefined);
/** An instance's name; null, "" or "none": nobody. */
const dispatcher = (v: unknown): DispatcherInput | undefined => {
  if (v === undefined) return undefined;
  const name = typeof v === "string" ? v.trim() : "";
  return !name || name.toLowerCase() === "none" ? null : { kind: "instance", name };
};
const size = (v: unknown): CardSize | null | undefined => (v === null || v === "" ? null : (CARD_SIZES as readonly unknown[]).includes(v) ? (v as CardSize) : undefined);
/**
 * A main task's project, as `update` and `move_project` take it: the project's canonical id (the number `projects`
 * lists, or those digits as text), or null / "" / "none" for no project. A name is not taken: it can be renamed.
 */
function projectRef(v: unknown): number | null {
  if (v === null || v === "" || (typeof v === "string" && v.trim().toLowerCase() === "none")) return null;
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim()) && Number(v.trim()) > 0) return Number(v.trim());
  throw new TaskBoardError("invalid", `"project" takes a project's id (the number "projects" lists), or null / "none" to take the main task out of its project; got ${JSON.stringify(v)}. Nothing was changed.`);
}

function need(v: unknown, what: string): string {
  const s = str(v)?.trim();
  if (!s) throw new TaskBoardError("invalid", `${what} is required`);
  return s;
}

/** A project named on `create`: its id or name; "none" and null are no project (null), nothing said is undefined. */
const explicitProject = (v: unknown): string | number | null | undefined =>
  typeof v === "string" && v.trim().toLowerCase() === "none" ? null : (str(v) ?? (typeof v === "number" ? v : undefined));

/** How a new main task's project was settled when the caller named none (see placeNewMain). */
export type ProjectWhy = "only" | "lead";

/**
 * Where a new main task goes when `create` names no project: an agent used to drop it in "No
 * project" without a word, where the person never looked. Now, counting the board's projects that are not archived:
 *  - none: as before — the card is opened in no project;
 *  - one: it goes there;
 *  - several: the one the caller LEADS, when it leads exactly one of them (a project's lead is its main agent, set by a
 *    person); otherwise the person is asked — an error that lists the projects, so the agent asks and creates again.
 * Naming a project (its id or name) is taken as given; null / "none" is a deliberate "no project". A blank string is as good
 * as nothing said, so it cannot be used to slip past the question. Returns the project and why, or null for no project.
 */
export function placeNewMain(board: Pick<TaskBoard, "listProjects">, instance: string, named: unknown): { project: Project; why: ProjectWhy } | null {
  if (named !== undefined && !(typeof named === "string" && !named.trim())) return null;   // named (or "none"): the caller's own choice
  const active = board.listProjects(false);
  if (active.length === 0) return null;
  if (active.length === 1) return { project: active[0]!, why: "only" };
  const led = active.filter((p) => p.leadInstance === instance);
  if (led.length === 1) return { project: led[0]!, why: "lead" };
  const line = (p: Project) => `${p.id} ${p.name}${p.leadInstance ? ` (lead: ${p.leadInstance})` : ""}${p.description ? ` · ${oneLine(p.description, 80)}` : ""}`;
  throw new TaskBoardError("invalid", [
    `This board has ${active.length} projects and you did not say which one this card belongs to`
      + (led.length > 1 ? ` (you lead ${led.length} of them, so none is yours by default)` : "")
      + ". Ask the person which project it is for — do not guess — then create it again with project set to its id. "
      + "Use project: \"none\" only when nobody can answer now (a scheduled or automated run) or the person says it belongs to no project. Nothing was created.",
    "Projects:", ...active.map(line),
  ].join("\n"));
}

/** A new main task's answer: the card, where it is and why, and what to tell the person ("#M-3" opens the card). */
function createdText(board: Pick<TaskBoard, "getProject" | "listProjects">, card: Card, notes: string[], why: ProjectWhy | null): string {
  const head = writeText(card, notes);
  // A sub task follows its main task; a board with no project has nothing to say about one.
  if (card.kind !== "main" || (card.projectId === null && !board.listProjects(false).length)) return head;
  const project = card.projectId === null ? null : board.getProject(card.projectId);
  const where = project ? `project ${project.id} ${project.name}` : "no project (the board's 未分類 / No project)";
  const because = why === "only" ? " — the board's only project, chosen for you" : why === "lead" ? " — chosen for you: you lead this project" : "";
  // In no project on a board that has projects: the person may not know, so the answer sends the agent to ask, and to remember.
  const sort = project ? "" : " Unless they asked for none, ask which project it belongs to; once they say, move it (move_project) and add the rule to your soul.md Rules, so the next such card goes there.";
  return `${head}\nIn ${where}${because}.\nTell the person: #${card.code} (opens the card) is in ${project ? `project ${project.name}` : "no project"}.${sort}`;
}

/** The writes whose words the person reads on the card (a path in them is one they cannot open). */
const WORDS_ACTIONS = new Set(["create", "update", "move", "attach", "done", "edit_comment"]);

/**
 * The board's own actions and fields; the answer to a write carries one more line when the words it wrote name a path on
 * the agent's machine and brought no file (pathHint).
 */
export function boardToolAction(db: SchedulerDb, instance: string, args: Record<string, unknown>): string | undefined {
  const answer = onBoardAction(db, instance, args);
  if (typeof answer !== "string" || !WORDS_ACTIONS.has(String(args.action))) return answer;
  // Notes after a write that went through (never a refusal): a path the person cannot open; files that are not the finished thing.
  const notes = [pathHint(args), attachHint(attachedNames(db, args))].filter((n): n is string => !!n);
  return notes.length ? `${answer}\n${notes.join("\n")}` : answer;
}

/** The names of the files this write put on the card (the last ones on it), or none when it brought none. */
function attachedNames(db: SchedulerDb, args: Record<string, unknown>): string[] {
  const ids = strs(args.uploads);
  const card = ids?.length && typeof args.id === "string" ? db.board.findCard(args.id) : undefined;
  return ids && card ? db.board.attachments(card.uuid).slice(-ids.length).map((f) => f.name) : [];
}

/**
 * an agent attached every source file of a game ("a pile of parts, not something to open"). Only a reminder — the write went
 * through: more than 3 files in one write, or an `.html` with `.js` / `.css` beside it. The person wants the finished thing: one file,
 * a web prototype as ONE `.html` (CSS and JS inline); the source stays in the agent's workspace or branch, linked in the comment.
 */
export const ATTACH_FILES_MAX = 3;
export function attachHint(names: readonly string[]): string | null {
  const parts = names.some((n) => /\.html?$/i.test(n)) && names.some((n) => /\.(?:m?js|cjs|css)$/i.test(n));
  if (names.length <= ATTACH_FILES_MAX && !parts) return null;
  return `note: ${names.length} files attached${parts ? " (an .html beside its .js / .css)" : ""}. Attach only the finished thing the person will open: usually one file, at most ${ATTACH_FILES_MAX}, `
    + "never source, modules, config, logs or drafts. A web prototype is ONE .html with its CSS and JS inline; keep the source in your workspace or branch and link it in a comment.";
}

function onBoardAction(db: SchedulerDb, instance: string, args: Record<string, unknown>): string | undefined {
  // Before anything else, for every action and both doors: a field the action would not read is an error, not a no-op.
  const refused = unsupportedFields(args);
  if (refused) throw new TaskBoardError("invalid", refused);
  const board = db.board;
  const actor: Actor = { kind: "instance", name: instance };
  switch (args.action) {
    case "mine":
      return myWorkText(board, instance, board.myWork(instance));
    case "projects":
      return projectsText(board.listProjects(true), board.projectStats());
    case "create_project": {
      // #3195 (9af8d799): an agent creates a project; changing or archiving it stays a person's (the dashboard).
      const p = board.createProject(actor, { name: need(args.name, "name"), description: str(args.description) });
      return `ok project ${p.id} ${p.name}`;
    }
    case "move_project": {
      // Each main task on its own write, by the same rule as update's project: a refusal moves nothing of that card
      // and does not stop the others. One line per card, in the order given.
      const ids = strs(args.ids)?.map((x) => x.trim()).filter(Boolean);
      if (!ids?.length) throw new TaskBoardError("invalid", "ids lists the main tasks to move (e.g. [\"M-3\", \"M-4\"])");
      if (ids.length > 50) throw new TaskBoardError("invalid", "at most 50 cards in one move_project");
      if (args.project === undefined) throw new TaskBoardError("invalid", "project is the project's id, or null / \"none\" for no project");
      const projectId = projectRef(args.project);
      const target = projectId === null ? "no project" : `project ${projectId} ${board.getProject(projectId).name}`;
      let moved = 0;
      const lines = ids.map((id) => {
        try {
          const before = board.getCard(id);
          if (before.projectId === projectId) return `${before.code}: already in ${target}`;
          const { card } = board.updateCard(actor, id, { projectId });
          moved++;
          return `ok ${card.code} → ${target} (v${card.version})`;
        } catch (e) {
          if (!(e instanceof TaskBoardError)) throw e;
          return `${id}: not moved — ${e.message}`;
        }
      });
      const notes = board.takeNotes().filter((n) => n !== "no change");
      return [`moved ${moved} of ${ids.length} to ${target}`, ...lines, ...notes].join("\n");
    }
    case "upload": {
      // a part of a file the agent's own side read, staged until a write names it (scheduler/task-files.ts).
      const store = board.files();
      if (!store) throw new TaskBoardError("invalid", "attachments are not available here (the fleet's scheduler holds the card files)");
      try { return JSON.stringify(store.receive(instance, { name: args.name, data_b64: args.data_b64, part: args.part })); } catch (err) {
        if (err instanceof TaskFileError) throw new TaskBoardError("invalid", err.message);
        throw err;
      }
    }
    case "release": {
      // The agent's side gives back what a refused write did not use (task-attach-client.ts), so retries do not fill its room.
      const store = board.files();
      return JSON.stringify({ released: store ? store.release(instance, strs(args.uploads) ?? []) : 0 });
    }
    case "attach": {
      const uploads = strs(args.uploads);
      if (!uploads?.length) throw new TaskBoardError("invalid", "attach: name at least one file (attach: [\"./design.md\"]; agend-agent task attach M-3 ./design.md)");
      const { card, notes } = board.updateCard(actor, need(args.id, "id"), { attach: uploads, comment: str(args.comment), version: int(args.version) });
      const files = board.attachments(card.uuid).slice(-uploads.length);
      return [writeText(card, notes.filter((n) => n !== "no change")), `attached to ${card.code}: ${files.map((f) => `${f.name} (${sizeText(f.size)})`).join(", ")}`].join("\n");
    }
    case "edit_comment": {
      // Comment threads: the author changes its comment's words — an agent edits its own, never another's. Nobody is woken for the
      // edit, except an instance the new words `@`-name that the old ones did not.
      const no = commentNo(args.comment_id, "comment_id");
      if (no === undefined) throw new TaskBoardError("invalid", "edit_comment: comment_id is the comment's number (the c12 that task get shows)");
      const { card, notes, entry } = board.editComment(actor, need(args.id, "id"), no, need(args.comment, "comment"));
      return [`ok ${card.code} c${entry.id} edited`, ...notes.filter((n) => n !== "no change"), ...(notes.includes("no change") ? ["(no change: the words are the same)"] : [])].join("\n");
    }
    case "watch":
    case "unwatch": {
      // Following a card (docs/design/task-board.md): a watcher hears when the card is finished, waits for confirmation,
      // is sent back, is blocked or changes hands — itself by default; another instance only on a card the caller may edit.
      const name = str(args.watcher)?.trim() || instance;
      const { card, watchers, notes } = board.setWatchers(actor, need(args.id, "id"), args.action === "watch" ? { add: [name] } : { remove: [name] });
      const said = notes.filter((n) => n !== "no change");
      return [`ok ${card.code} watchers: ${watchers.length ? watchers.join(", ") : "none"}${notes.length > said.length ? " (no change)" : ""}`, ...said].join("\n");
    }
    case "move": {
      const id = need(args.id, "id");
      let to = status(args.to ?? args.status);
      // As the tool's `done`: finishing a card that waits for someone's confirmation hands it to them (review) — unless
      // the caller is the one who confirms it (#2434: an agent's card, by its dispatcher; nobody's, by its assignee).
      if (to === "done") { const held = board.findCard(id); if (held?.needsReview && held.status !== "review" && !board.confirms(held, actor)) to = "review"; }
      const { card, from, notes } = board.moveCard(actor, id, to, {
        reason: str(args.reason), result: str(args.result), comment: str(args.comment), version: int(args.version), attach: strs(args.uploads),
      });
      return writeText(card, notes, from);
    }
    case "create": {
      const named = has(args, BOARD_CREATE);
      const parent = str(args.parent);
      // A main task with no project named: the board's only project, the one the caller leads, or a question back (placeNewMain).
      const placed = parent ? null : placeNewMain(board, instance, args.project);
      if (!named && !placed) return undefined;
      const spec: NewCard = {
        title: need(args.title, "title"),
        goal: str(args.description),
        scope: str(args.scope),
        context: str(args.context),
        acceptance: strs(args.acceptance),
        priority: priority(args.priority),
        size: size(args.size) ?? undefined,
        dependsOn: strs(args.depends_on),
        needsReview: bool(args.needs_review),
        dispatcher: dispatcher(args.dispatcher),
        ...(parent ? { parent } : { project: placed ? placed.project.id : explicitProject(args.project) }),
        // The plain task is unassigned unless asked; a project given by default must not change that.
        ...(args.assignee !== undefined ? { assignee: str(args.assignee) ?? null } : !named ? { assignee: null } : {}),
      };
      const { cards, notes } = board.createCards(actor, { cards: [spec] });
      return createdText(board, cards[0]!, notes, placed?.why ?? null);
    }
    case "update": {
      if (!has(args, BOARD_UPDATE)) return undefined;
      const patch: CardPatch = {
        version: int(args.version),
        title: str(args.title),
        goal: str(args.description),
        scope: str(args.scope),
        context: str(args.context),
        state: str(args.state),
        result: str(args.result),
        acceptance: strs(args.acceptance),
        check: nums(args.check),
        uncheck: nums(args.uncheck),
        log: str(args.log),
        comment: str(args.comment),
        replyTo: commentNo(args.reply_to, "reply_to"),
        attach: strs(args.uploads),
        needsReview: bool(args.needs_review),
        dispatcher: dispatcher(args.dispatcher),
        size: size(args.size),
        priority: priority(args.priority),
        dependsOn: strs(args.depends_on),
        ...(args.assignee !== undefined ? { assignee: str(args.assignee) ?? null } : {}),
        // #3195: a main task's project, by its canonical id (null / "none": out of its project); sub tasks follow.
        ...(args.project !== undefined ? { projectId: projectRef(args.project) } : {}),
      };
      if (args.status === undefined) {
        const { card, notes } = board.updateCard(actor, need(args.id, "id"), patch);
        return writeText(card, notes);
      }
      // A status given with the fields: the fields, then the move as the tool's plain update makes it (the board's
      // rules, the gate) — one write, so a refused move keeps the fields unchanged too.
      const to = status(args.status, "status");
      const { card, from } = board.atomically(() => {
        const { card: edited } = board.updateCard(actor, need(args.id, "id"), patch);
        if (to !== edited.status) db.updateTask(edited.uuid, { status: to }, actor);
        return { card: board.getCard(edited.uuid), from: edited.status };
      });
      return writeText(card, board.takeNotes(), from);
    }
    case "list": {
      const paging = listOptions(args);
      // #3647: the claimed cards whose assignee stopped (the same episodes the dispatcher was told about).
      if (args.stale === true) {
        const now = Date.now();
        const lines = db.liveness.listOpen().flatMap((e) => {
          const card = board.findCard(e.cardUuid);
          if (!card || card.status !== "claimed" || (args.filter_assignee && card.assignee !== args.filter_assignee)) return [];
          return [{
            id: card.uuid, code: card.code, title: card.title, assignee: e.assignee,
            reason: t(`liveness.kind_${e.kind}`), age: spanText(now - e.since),
            line: t("liveness.stale_line", card.code, e.assignee, t(`liveness.kind_${e.kind}`), spanText(now - e.since)),
          }];
        });
        if (args.detail === true) return lines.length ? lines.map(row => row.line).join("\n") : t("liveness.stale_none");
        const { rows, ...more } = pageRows(lines, args);
        return JSON.stringify({ tasks: rows.map(({ line, ...row }) => row), ...more });
      }
      if (!has(args, ["project", "parent"])) return undefined;
      const filterStatus = args.filter_status === undefined ? undefined : (Array.isArray(args.filter_status) ? args.filter_status : [args.filter_status]).map((v) => status(v, "filter_status"));
      const project = args.project === "" || args.project === "none" || args.project === null ? null : (str(args.project) ?? (typeof args.project === "number" ? args.project : undefined));
      const filter = { project, parent: str(args.parent), assignee: str(args.filter_assignee) || undefined, status: filterStatus };
      if (args.detail !== true && args.verbose !== true) {
        const { cards } = board.listCards({ ...filter, limit: paging.limit + 1, after: paging.cursor });
        const rows = cards.slice(0, paging.limit);
        return JSON.stringify({ tasks: rows.map((c) => cardTitle(c, board)), ...(cards.length > paging.limit ? { next_cursor: rows.at(-1)!.uuid } : {}) });
      }
      const { cards, total } = board.listCards(filter);
      if (!cards.length) return "No cards match.";
      return [...cards.map((c) => cardLine(c)), ...(total > cards.length ? [`… ${total - cards.length} more: narrow with filter_status or filter_assignee`] : [])].join("\n");
    }
    case "get": {
      const card = board.findCard(need(args.id, "id"));
      listOptions(args);
      if (!card || !board.isOnBoard(card)) return undefined;
      return args.detail === true ? cardText(board, card) : JSON.stringify({
        task: cardTitle(card, board), hint: "Use detail:true for goal, acceptance, state and comments before working.",
      });
    }
    default:
      return undefined;
  }
}

/**
 * a path on the agent's own machine, in words the person reads (a card's comment, result, state, log, goal),
 * is one they cannot open — an agent once wrote "設計文件路徑：/data/workspaces/…" and nothing else. Only where such files live
 * are named: `/data/…`, `/home/…`, `/Users/…` (macOS's home), `~/…` and drive paths (`C:\…`); `/tmp`, `/usr` and the like read as ordinary prose in a comment and are
 * left alone, and so is a path in code (a fence or backticks), being deliberate.
 * Deliberately only a note, never a read: a file is read only when the agent names it with `attach`.
 */
const LOCAL_PATH = /(?<![\w.:/~-])((?:~\/|\/(?:data|home|Users)\/)[^\s"'`)\]>\u3000-\u303f\uff00-\uffef]{2,}|[A-Za-z]:[\\/][^\s"'`)\]>\u3000-\u303f\uff00-\uffef]{2,})/;
const WORD_FIELDS = ["comment", "result", "state", "log", "description", "reason", "scope"] as const;
export function pathHint(args: Record<string, unknown>): string | null {
  if (strs(args.uploads)?.length || (Array.isArray(args.attach) && args.attach.length)) return null;
  for (const field of WORD_FIELDS) {
    const v = args[field];
    if (typeof v !== "string") continue;
    const plain = v.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
    const m = LOCAL_PATH.exec(plain);
    if (m) {
      return `note: your ${field} names a path on your machine (${oneLine(m[1]!, 80)}). The person cannot open it: paste the content into a comment (Markdown), and attach the file — `
        + "`agend-agent task attach M-n <file>`, or `attach: [<file>]` on update / move (the task tool's attach).";
    }
  }
  return null;
}

/** The activity log's line for a board action that changed work (as `created task:` / `claimed:` / `completed:` for plain tasks). */
export function boardActivity(args: Record<string, unknown>): string | null {
  const id = typeof args.id === "string" ? args.id : "";
  if (args.action === "create" && has(args, BOARD_CREATE) && typeof args.title === "string") return `created task: ${args.title}`;
  if (args.action === "create_project" && typeof args.name === "string") return `created project: ${args.name}`;
  if (args.action === "move_project" && Array.isArray(args.ids)) return `moved to a project: ${args.ids.join(", ")}`;
  if (args.action !== "move") return null;
  const to = typeof args.to === "string" ? args.to : typeof args.status === "string" ? args.status : "";
  return { claimed: `claimed: ${id}`, done: `completed: ${id}`, review: `submitted for review: ${id}`, blocked: `blocked: ${id}`, cancelled: `cancelled: ${id}`, open: `put back: ${id}` }[STATUS_ALIAS[to] ?? to] ?? null;
}

/**
 * #2303: how many handed-out board cards an instance may have in progress at once — its `board_cards_at_once`, else
 * 1 (the validator holds it to a whole number of at least 1; anything else here counts as 1).
 */
export function boardCardLimit(fleet: { instances?: Record<string, { board_cards_at_once?: unknown } | undefined> } | null | undefined, name: string): number {
  const own = fleet?.instances && Object.prototype.hasOwnProperty.call(fleet.instances, name) ? fleet.instances[name]?.board_cards_at_once : undefined;
  return typeof own === "number" && Number.isInteger(own) && own >= 1 ? own : 1;
}

/**
 * `defaults.task_board.comment_wakes` (default on): whether a comment wakes its card's assignee and an `@<instance>` in it
 * wakes the instance named (docs/design/task-board.md, "Comments and mentions"). Only an explicit `false` switches it off;
 * the fleet reads it at every comment, so an edit applies to the next one.
 */
export function boardCommentWakesOn(fleet: { defaults?: { task_board?: { comment_wakes?: unknown } } } | null | undefined): boolean {
  return fleet?.defaults?.task_board?.comment_wakes !== false;
}

/**
 * Following a card (docs/design/task-board.md, "Following a card"): `defaults.task_board.progress_wakes`, on unless
 * `false`; read at every write, so an edit applies to the next one.
 */
export function boardProgressWakesOn(fleet: { defaults?: { task_board?: { progress_wakes?: unknown } } } | null | undefined): boolean {
  return fleet?.defaults?.task_board?.progress_wakes !== false;
}

/**
 * `defaults.task_board.person_news` (default on): whether the person is told when a board main task finishes by itself or waits for
 * them (a Notice on a web-only fleet, a line in General on a chat fleet; docs/design/task-board.md, "The person is told"). Only an
 * explicit `false` turns it off; read at each write.
 */
export function boardPersonNewsOn(fleet: { defaults?: { task_board?: { person_news?: unknown } } } | null | undefined): boolean {
  return fleet?.defaults?.task_board?.person_news !== false;
}

/**
 * `defaults.task_board.person_confirms_main` (default off): whether every main task an instance opens waits for the person's
 * confirmation when its sub tasks are done (docs/design/task-board.md, "Main tasks the person confirms"). Only an explicit
 * `true` turns it on; the board reads it as each main task is opened.
 */
export function boardPersonConfirmsMain(fleet: { defaults?: { task_board?: { person_confirms_main?: unknown } } } | null | undefined): boolean {
  return fleet?.defaults?.task_board?.person_confirms_main === true;
}

/** `defaults.task_board.leader`: the board's leader instance, or null when none is set. */
export function boardLeader(fleet: { defaults?: { task_board?: { leader?: unknown } } } | null | undefined): string | null {
  const leader = fleet?.defaults?.task_board?.leader;
  return typeof leader === "string" && leader.trim() ? leader.trim() : null;
}

function cardTitle(card: Card, board?: TaskBoard) {
  const sub = card.subTopic && board ? board.subTopicInfo(card.subTopic, card.subTopicKey) : null;
  return {
    id: card.uuid,
    code: card.code,
    title: card.title,
    status: card.status,
    assignee: card.assignee,
    priority: card.priority,
    version: card.version,
    ...(card.subTopic ? { sub_topic: card.subTopic, ...(sub?.branch ? { branch: sub.branch } : {}) } : {}),
  };
}
