/**
 * #2056: the General instance (and a coordinator or full profile) changes Settings → Web appearance for the user — every
 * setting the page can change that does not need the person's own browser or files. One implementation: each change goes
 * through exactly what the page's route calls (the same store, the same validation, the same announcement), never a
 * copy of it. Custom CSS keeps its safe-token rules (OwnerCssStore.save → checkOwnerCss): no bypass. A tool saves CSS on
 * trial, keeps or reverts that trial, switches to an earlier saved version, or turns it off — the page's own buttons, on
 * the store's own checks (the user's decision, 2026-10-18: General may keep it; #2056 first allowed only the trial). Only
 * a version the person's store holds can be put back: every one of them passed checkOwnerCss when it was saved.
 *
 * Whose settings: the host's (the prefs every viewer of this host shares), and a person's own custom CSS — named by
 * `person` (one of get_web_settings' people; default: the host operator).
 *
 * Not here, and why (the page is the only way): choosing a file from the person's computer (a CSS asset, a card
 * picture), this browser's custom CSS switch, downloading an export, and the card upload limits (fleet configuration,
 * whose raises wait for an admin's confirmation). #2799: Canvas Worker effects, effect slots and mods are not changed
 * here (refused, as while the effects were off).
 */
import { CANVAS_WORKER_EXPERIMENTAL_MESSAGE } from "./web-experimental.js";
import type { RequestContextCallAdmission } from "./request-context-call.js";
import type { RequestContextV1 } from "./request-context-protocol.js";
import { OPERATOR, QUICK_REPLIES, QUICK_REPLIES_LIMIT, replyLimitOf } from "./web-prefs.js";
import type { WebPrefsStore } from "./web-prefs.js";
import type { OwnerCssStore } from "./web-owner-css-store.js";
import { DEFAULT_PLACEMENTS } from "./web-identity-palette.js";

export interface WebSettingsDeps {
  prefs: WebPrefsStore;
  canWriteReplies?(context: RequestContextV1): boolean;
  ownerCss: OwnerCssStore;
  /** The instances the page lists (fleet and ClassicBot rooms). */
  instances(): string[];
  /** A person's colour for one instance, as the Colour dialog reads it; and its write (the page's /api/profile path). */
  colour(instance: string): { color: string | null; show: string[] | null };
  setColour(instance: string, patch: { color?: unknown; show?: unknown }): { ok: true } | { ok: false; status: number; error: string; detail?: string };
  /** #2086: a person's banner focus for one instance (0 top … 100 bottom; null: none), and its write (Edit profile's). */
  bannerFocus(instance: string): number | null;
  setBannerFocus(instance: string, focus: unknown): { ok: true } | { ok: false; status: number; error: string; detail?: string };
  /** #2117: each chat's ambient ({ loop?, click? }: spec and who set it), and a person's write (the chat menu's route). */
  ambient(instance: string): Record<string, { spec: unknown; by: string }>;
  setAmbient(instance: string, spec: unknown, which?: unknown): Record<string, unknown>;
  /** Every page re-reads after a change (the routes' `announce`). */
  announce(): void;
}

type Result = { ok: true; [k: string]: unknown } | { ok: false; error: string; detail?: string; problems?: unknown };
const failed = (error: string, detail?: string, problems?: unknown): Result => ({ ok: false, error, ...(detail ? { detail } : {}), ...(problems ? { problems } : {}) });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The host prefs a tool may set, by their plain names, and how the page stores each (its default is stored as unset). */
const HOST = {
  themes_shown: { key: "fx.show", store: (v: unknown) => (v === true ? null : v) },
  card_size: { key: "card.size", store: (v: unknown) => (v === "m" ? null : v) },
  card_sizes: { key: "card.sizeByInstance", store: (v: unknown) => (isObj(v) && !Object.keys(v).length ? null : v) },
  page_colours: { key: "theme.pageByInstance", store: (v: unknown) => (isObj(v) && !Object.keys(v).length ? null : v) },   // #2196
  colour_places: { key: "color.show", store: (v: unknown) => (Array.isArray(v) && sameSet(v, DEFAULT_PLACEMENTS) ? null : v) },
  colours_off: { key: "color.off", store: (v: unknown) => (v === false ? null : v) },
  sidebar_widget: { key: "widget.sidebar", store: (v: unknown) => v },
} as const;
const sameSet = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && b.every((x) => a.includes(x));
/** What Restore defaults resets on the page (settings-appearance.js RestoreDefaultsCard), host prefs side. */
const RESTORED = ["fx.show", "card.size", "card.sizeByInstance", "widget.sidebar", "color.show", "color.off"] as const;

export class WebSettingsTools {
  constructor(private readonly deps: WebSettingsDeps) {}

  /** The people whose own settings a tool may change: the host operator, and everyone who has signed in here. */
  people(): Array<{ person: string; name: string | null }> {
    return this.deps.prefs.people();
  }
  private person(raw: unknown): string | Result {
    if (raw === undefined || raw === OPERATOR) return OPERATOR;
    if (typeof raw !== "string" || !this.people().some((p) => p.person === raw)) return failed("unknown_person", "name one of get_web_settings' people");
    return raw;
  }

  /** Everything the page shows now, in plain words and as values. */
  read(rawPerson?: unknown): Result {
    const person = this.person(rawPerson);
    if (typeof person !== "string") return person;
    const host = this.deps.prefs.read(OPERATOR).values as Record<string, unknown>;
    const own = this.deps.prefs.readForViewer(person === OPERATOR ? OPERATOR : person).values as Record<string, unknown>;
    const places = (Array.isArray(host["color.show"]) ? host["color.show"] : [...DEFAULT_PLACEMENTS]) as string[];
    const cardSize = (host["card.size"] as string | undefined) ?? "m";
    const css = this.deps.ownerCss.state(person);
    const agents = this.deps.instances().map((name) => ({ name, ...this.deps.colour(name), ambient: this.deps.ambient(name) }));
    const sizeWord = { s: "small", m: "medium", l: "large" } as Record<string, string>;
    const summary = [
      `Agents' themes, widgets: ${host["fx.show"] === false ? "hidden (every chat looks the same)" : "shown"}.`,
      `Identity colours: ${host["color.off"] === true ? "turned off on this host" : `shown on ${places.length ? places.join(", ") : "nowhere"}${host["color.show"] === undefined ? " (the default)" : ""}`}.`,
      `Agents with a person's own colour: ${agents.filter((a) => a.color || a.show).map((a) => `${a.name} (${a.color ?? "their own colour"}${a.show ? `, on ${a.show.join(", ") || "nowhere"}` : ""})`).join("; ") || "none"}.`,
      `Identity cards: ${sizeWord[cardSize] ?? cardSize}${isObj(host["card.sizeByInstance"]) && Object.keys(host["card.sizeByInstance"]).length ? `, set apart: ${Object.entries(host["card.sizeByInstance"]).map(([n, s]) => `${n} ${sizeWord[s as string] ?? s}`).join(", ")}` : ""}.`,
      `Page colours a person chose: ${isObj(host["theme.pageByInstance"]) && Object.keys(host["theme.pageByInstance"]).length ? Object.entries(host["theme.pageByInstance"]).map(([n, v]) => `${n} ${v === "page" ? "on the whole page" : "only its chat"}`).join(", ") : "none (each agent's own choice)"}.`,
      `Sidebar widget: ${isObj(host["widget.sidebar"]) ? `"${String((host["widget.sidebar"] as { spec?: { title?: unknown } }).spec?.title ?? "untitled")}"` : "none"}.`,
      `Custom CSS (${person === OPERATOR ? "the host operator" : person}): ${css.active ? `in force (version ${css.active.slice(0, 8)})` : "off"}${css.pending ? `, on trial (${Math.ceil(css.pending.remaining_ms / 1000)} s left): keep or revert it` : ""}; ${css.versions.length} saved version(s).`,
      `Ambient effects: ${agents.filter((a) => Object.keys(a.ambient).length).map((a) => `${a.name}: ${Object.values(a.ambient).map((x) => `${(x.spec as { preset?: string }).preset} (set by ${x.by === "human" ? "a person" : "the agent"})`).join(", ")}`).join("; ") || "none"}.`,
    ];
    return {
      ok: true, summary, person, people: this.people(),
      host: { themes_shown: host["fx.show"] !== false, card_size: cardSize, card_sizes: host["card.sizeByInstance"] ?? {}, page_colours: host["theme.pageByInstance"] ?? {}, colour_places: places,
        colour_places_default: host["color.show"] === undefined, colours_off: host["color.off"] === true, sidebar_widget: host["widget.sidebar"] ?? null },
      agents,
      custom_css: { active: css.active, on_trial: css.pending !== null, trial: css.pending?.id ?? null, versions: css.versions.map((v) => ({ sha: v.sha, bytes: v.bytes })) },
      page_only: ["choosing a file from the person's computer (a CSS asset, a card picture)", "this browser's custom CSS switch",
        "downloading an export", "the card upload limits"],
    };
  }

  /** One change, as the page makes it. */
  change(rawPerson: unknown, change: unknown): Result {
    const person = this.person(rawPerson);
    if (typeof person !== "string") return person;
    if (!isObj(change) || typeof change.what !== "string") return failed("change", "an object with `what`");
    // #2799: Canvas Worker effects were removed, and with them the effect, effect-slot and mod changes here: refused.
    if (["effect", "effect_slot", "mod"].includes(change.what)) return failed("experimental_feature_disabled", CANVAS_WORKER_EXPERIMENTAL_MESSAGE);
    switch (change.what) {
      case "host": return this.host(change.set);
      case "agent_colour": return this.agentColour(change);
      case "page_colours": return this.pageColours(change);
      case "banner_focus": return this.bannerFocus(change);
      case "custom_css": return this.css(person, change);
      case "ambient": return this.ambient(change);
      case "restore_defaults": return this.restore(person);
      default: return failed("change", `unknown \`what\`: ${change.what}`);
    }
  }

  forgetTeamReplies(team: string): void { this.deps.prefs.forgetReplies("team:" + team); }

  quickReplies(agent: string, args: { action: string; scope: string; team?: string; position?: number; to?: number; text?: string },
    admission?: RequestContextCallAdmission): Result {
    if (admission && (admission.coverage !== "covered" || !admission.lease.current()
      || admission.lease.snapshot.context.ingress === "guest")) return failed("prefs_read_only");
    if (admission && args.action !== "list" && !this.deps.canWriteReplies?.(admission.lease.snapshot.context)) return failed("prefs_read_only");
    if (args.scope === "team" ? !args.team : args.team !== undefined) return failed("invalid_scope");
    const key = args.scope === "team" ? "team:" + args.team : "agent:" + agent;
    const view = this.deps.prefs.read();
    if (view.unreadable) return failed("prefs_unreadable");
    const replies = [...((view.values[QUICK_REPLIES] as Record<string, string[]> | undefined)?.[key] ?? [])];
    const { action, position, to, text } = args;
    const limit = replyLimitOf(view.values[QUICK_REPLIES_LIMIT]);   // M-4755: the admin's limit per list
    if (action === "list") return { ok: true, replies, limit };
    if (action === "add" && text !== undefined && replies.length >= limit) {
      return failed("quick_replies_limit", `This list holds at most ${limit} quick replies (the limit is set under Quick replies in an agent's settings). Remove or edit one instead.`);
    }
    if (action === "add" && text !== undefined) replies.push(text);
    else if (!position || position > replies.length) return failed("position");
    else if (action === "edit" && text !== undefined) replies[position - 1] = text;
    else if (action === "remove") replies.splice(position - 1, 1);
    else if (action === "reorder" && to && to <= replies.length) replies.splice(to - 1, 0, ...replies.splice(position - 1, 1));
    else return failed("invalid_arguments");
    const result = this.deps.prefs.updateReplies(key, replies);
    if (!result.ok) return failed(result.error);
    if (result.changed.length) this.deps.announce();
    return { ok: true, replies, limit };
  }

  /** The page's /ui/prefs write, for these keys, with its validation (parsePatch) and its announcement. */
  private writePrefs(person: string, set: Record<string, unknown>): Result {
    const parsed = this.deps.prefs.parsePatch(set);
    if (!parsed.ok) return failed("prefs", parsed.error);
    const written = this.deps.prefs.writeForViewer(person, parsed.patch, { validateEffect: () => "effects_unavailable" });
    if (!written.ok) return failed(written.error);
    if (written.changed.length) this.deps.announce();
    return { ok: true, changed: written.changed };
  }

  private host(set: unknown): Result {
    if (!isObj(set) || !Object.keys(set).length) return failed("host", `set one or more of: ${Object.keys(HOST).join(", ")}`);
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(set)) {
      const spec = (HOST as Record<string, { key: string; store: (v: unknown) => unknown }>)[k];
      if (!spec || !Object.hasOwn(HOST, k)) return failed("host", `unknown setting: ${k} (known: ${Object.keys(HOST).join(", ")})`);
      patch[spec.key] = v === null ? null : spec.store(v);
    }
    return this.writePrefs(OPERATOR, patch);
  }

  /** #2086: which part of an agent's cropped banner stays in view — the person's choice, as Edit profile sets it. */
  private bannerFocus(c: Record<string, unknown>): Result {
    if (typeof c.instance !== "string" || !this.deps.instances().includes(c.instance)) return failed("unknown_instance");
    if (!Object.hasOwn(c, "focus")) return failed("banner_focus", "focus: 0 (top) … 100 (bottom), or null to follow the agent's");
    const w = this.deps.setBannerFocus(c.instance, c.focus);
    return w.ok ? { ok: true, instance: c.instance, focus: this.deps.bannerFocus(c.instance) } : failed(w.error, w.detail);
  }

  /**
   * #2196: where one agent's theme colours go for the people on this host — the whole page, only its chat, or the
   * agent's own choice (its theme.page.on) — as the chat's and Details' ⋯ → Page colours sets it.
   */
  private pageColours(c: Record<string, unknown>): Result {
    if (typeof c.instance !== "string" || !this.deps.instances().includes(c.instance)) return failed("unknown_instance");
    if (c.choice !== "agent" && c.choice !== "page" && c.choice !== "chat") return failed("page_colours", "choice: agent (its own), page (the whole page) or chat (only its chat)");
    const now = this.deps.prefs.read(OPERATOR).values["theme.pageByInstance"];
    const next: Record<string, unknown> = Object.create(null);
    if (isObj(now)) for (const k of Object.keys(now)) if (Object.hasOwn(now, k) && k !== c.instance) next[k] = now[k];
    if (c.choice !== "agent") next[c.instance] = c.choice;
    const w = this.writePrefs(OPERATOR, { "theme.pageByInstance": Object.keys(next).length ? { ...next } : null });
    return w.ok ? { ok: true, instance: c.instance, choice: c.choice } : w;
  }

  private agentColour(c: Record<string, unknown>): Result {
    if (typeof c.instance !== "string" || !this.deps.instances().includes(c.instance)) return failed("unknown_instance");
    const patch: { color?: unknown; show?: unknown } = {};
    if (Object.hasOwn(c, "colour")) patch.color = c.colour;
    if (Object.hasOwn(c, "places")) patch.show = c.places;
    if (!Object.keys(patch).length) return failed("agent_colour", "set colour and/or places (null resets each)");
    const w = this.deps.setColour(c.instance, patch);
    return w.ok ? { ok: true, instance: c.instance, ...this.deps.colour(c.instance) } : failed(w.error, w.detail);
  }

  private css(person: string, c: Record<string, unknown>): Result {
    const store = this.deps.ownerCss, done = (r: { ok: boolean; status?: number; error?: string; detail?: string }, body: Record<string, unknown>): Result => {
      if (!r.ok) return failed(r.error ?? "custom_css", r.detail);
      this.deps.announce();
      return { ok: true, ...body };
    };
    switch (c.action) {
      // #2198: an agent's save waits for the person's page; the 20 s keep window starts when it is on their screen.
      case "save": { const r = store.save(person, c.text, { by: "agent" }); return r.ok ? done(r, { on_trial: true, trial: r.trial, previous: r.previous, note: "on trial: it waits until they open the dashboard (up to 10 minutes), then goes back by itself 20 s after it is on their screen unless kept — by them there, or by you (keep with this trial) when they say so. Kept too late, it is put back in force (as use of this version)." }) : done(r, {}); }
      case "keep": {
        // #2198 follow-up: keep names its trial, so a newer one the person saved on their page meanwhile is never kept instead.
        const r = store.keepForAgent(person, c.trial);
        if (r.ok) return done(r, { active: r.active, ...(r.restored ? { note: "it had gone back: this version is in force again (as use)" } : {}) });
        if (r.error === "trial") return failed("trial", "keep needs trial: the id save returned (or get_web_settings' custom_css.trial for the one on trial now)");
        if (r.error === "trial_mismatch") return failed("trial_mismatch", "a different trial is on now (saved since, on their page or by another save): not kept. Ask them which they want; keep that one with its id from get_web_settings' custom_css.trial, or put yours back with use");
        return r.error === "not_on_trial" ? failed("not_on_trial", "that trial is no longer on and did not just go back: put a saved one back with use (version from get_web_settings' custom_css.versions)") : done(r, {});
      }
      case "revert": { const r = store.revertTrial(person, store.state(person).pending?.id); return r.ok ? done(r, { active: r.active }) : done(r, {}); }
      case "off": { const r = store.restore(person, null); return r.ok ? done(r, { active: r.active }) : done(r, {}); }
      case "use": { const r = store.restore(person, c.version); return r.ok ? done(r, { active: r.active }) : done(r, {}); }
      default: return failed("custom_css", "action: save (with text: on trial), keep (with trial: the id save returned), revert (the trial), use (with version: an earlier saved one) or off");
    }
  }





  /** #2117: a person's ambient for an agent — the chat menu's write (a person's wins over the agent's, and binds it). */
  private ambient(c: Record<string, unknown>): Result {
    if (typeof c.instance !== "string" || !this.deps.instances().includes(c.instance)) return failed("unknown_instance");
    if (!Object.hasOwn(c, "ambient")) return failed("ambient", "ambient: a spec (as set_web_ambient's), or null to clear (which: loop | click, default both)");
    const r = this.deps.setAmbient(c.instance, c.ambient, c.which);
    if (typeof r.error === "string") return failed(r.error, typeof r.message === "string" ? r.message : undefined);
    return { ok: true, instance: c.instance, ...r, now: this.deps.ambient(c.instance) };
  }



  /** The page's Restore defaults: the host prefs back to their defaults, and this person's custom CSS off. */
  private restore(person: string): Result {
    const prefs = this.writePrefs(OPERATOR, Object.fromEntries(RESTORED.map((k) => [k, null])));
    if (!prefs.ok) return prefs;
    const css = this.deps.ownerCss.state(person).active ? this.deps.ownerCss.restore(person, null) : { ok: true as const };
    if (!css.ok) return failed("restore_css", "the settings were restored, but custom CSS could not be turned off");
    this.deps.announce();
    return { ok: true, changed: prefs.changed, custom_css: "off", note: "a browser's own switch (custom CSS off on this device) is the person's to change on the page" };
  }
}
