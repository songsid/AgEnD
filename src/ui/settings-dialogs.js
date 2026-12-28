// #1408 step 3: Settings' form pieces and its edit dialogs. One dialog edits one object, and closing it with "Stage
// change" stages — it never writes (the panel's Apply does, through the app's runner, settings-apply.js). The writes
// that were direct on the old page stay direct (a connection's new binding, a new connection, removing one, a
// provider key): each goes through confirmedWrite, so a change an admin must confirm waits for it (#1423).
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { t } from "/assets/app-i18n.js";
import { recordEdit } from "/assets/text-undo.js";
import { useLease } from "/assets/app-ctx.js";
import * as paneState from "/assets/app-ctx.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api, confirmedWrite, newKey } from "./settings-confirm.js";
import { adminUserIdError, adminUserIdPattern, botHandle, TokenEnvNote, TokenField, verifyBotToken } from "./settings-token.js";
import { DiscordServerPicker } from "./settings-discord.js";
import { startOperation } from "./settings-apply.js";
import { goToTarget } from "./settings-registry.js";
import { sectionPath } from "/assets/app-route.js";
import { backendLabel } from "/assets/instance-nav.js";
import {AgentRuntimeSettings} from "./agent-runtime-settings.js";
import { AgentConnectorsRow } from "./agent-connectors-row.js";
import { SoulReminderField, soulReminderSuggested } from "./agent-soul-reminder.js";   // M-4553: a new module
import { isGeneralForm, reportsToChoices, rt } from "./reports-to-field.js";   // M-4329: a new module (never a stale named import)
import { AgentSecrets, sx } from "./agent-secrets.js";
import "./settings-strings.js";
import "./settings-default-model-strings.js";   // its words, wherever a picker of this file is used (#2072: Fleet's create dialog too)
import "./settings-shared-strings.js";
import { pt } from "./agent-page-strings.js";
import { ew } from "./effort-field-strings.js";   // the effort field's words: lazy and fixed (a retained old agent-page-strings lacks them)
import { InfoTip } from "./settings-shared.js";
import { INSTRUCTIONS_MAX_CHARS, InstructionsField } from "./agent-instructions-field.js";
import { AgentTemplateTools } from "./agent-export-dialog.js";
import { backendChoices, groupModelOptions, modelChoices, OTHER_MODEL, useBackendRows } from "./settings-catalog.js";
import {
  ACCESS_MODES, AGENT_MODES, CH_TYPES, DASHBOARD_CHOICES, DASHBOARD_FEATURES, HANG_TIMEOUT_DEFAULT_MINUTES, LOG_LEVELS, TOOL_PROGRESS, TOOL_SETS,
  VISIBILITY_MODES, accessConfirmations, agentForm, agentPatch, backendOptions, changedFields, channelId, channelsOf,
  chLabel, dashboardDefault, hasOwn, impactOf, newConnectionImpact, nonNegative, nonNegativeInteger, positive, replyGuardSupported, sameValue, visibilityDefault,
  classicWebEchoEffective, shortName, toolSetDefault, worstImpact,
} from "./settings-model.js";
import { ModelRefresh, useRefreshableModels, mw } from "./model-picker.js";
import { ExecutionModeFields, adaptersOf, effectiveMode } from "./adapter-mode.js";
import "./settings-codex-copy.js";   // M-2446: the Speed field's words (a retained old settings-strings lacks them)
import { AccountSelect } from "./accounts-view.js";   // #3212: the Account field (a new module: never a stale named import)
import { capsOf } from "./cli-caps.js";
/** M-2446: Codex speed choices (backend_options.codex.speed); "" = unset. Local, not imported: a stale tab may keep an
 *  older settings-model.js, and a new named import would fail this module's load. */
const CODEX_SPEED_CHOICES = ["", "standard", "fast"];
/** #2342: a field by id, for recordEdit before a pick or a reset writes it. */
const byId = (id) => (typeof document !== "undefined" ? document.getElementById(id) : null);

const tn = (k, ...v) => t(`settings.${k}`, ...v);
// A cached older dictionary keeps the old alias label until reload, never a missing translation key.
const legacyPairingLabel = () => { const label = tn("legacyPairing"); return label === "settings.legacyPairing" ? "pairing" : label; };
export const impactText = (kind) => tn(kind === "now" ? "impactNow" : kind === "fleet" ? "impactFleet" : "impactAgent");
/** Ask in the app's own dialog (#1408 step 5): resolves true for the confirm button, false otherwise. */
export const ask = (message, opts = {}) => confirmDialog({ message, ...opts });

// ── Form pieces ──

/**
 * M-2733: a select whose values are config words (tool_progress off/standard/verbose, cross_instance_visibility
 * full/summary/hidden) shows the words Shared agent settings' segments say (settings.seg_*); the value saved is the
 * config word. A value with no words (a newer host's, or a stale strings file) shows as itself.
 */
export const CHOICE_FIELDS = ["tool_progress", "cross_instance_visibility"];
const SEG_KIND = { tool_progress: "tool_progress", cross_instance_visibility: "visibility" };
export function choiceLabel(field, value) {
  const key = `settings.seg_${SEG_KIND[field] || field}_${value}`, said = t(key);
  return said === key ? String(value) : said;
}
export const choiceOptions = (field, values) => values.map((v) => ({ value: v, label: choiceLabel(field, v) }));

export function Select({ value, options, onChange, disabled, id, label }) {
  const opts = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  return html`<select id=${id} value=${value} disabled=${disabled} aria-label=${label} onChange=${(e) => onChange(e.target.value)}>
    ${opts.map((o) => html`<option key=${o.value} value=${o.value} disabled=${o.disabled}>${o.label}</option>`)}</select>`;
}
/**
 * #2072: a backend field shows every backend with what this host says about it — one it cannot run is disabled with
 * why (not installed, not signed in, too old); one not checked yet stays selectable; the current value always can be.
 */
export function BackendSelect({ value, onChange, disabled, id, hostOnly }) {
  const rows = useBackendRows();
  const known = backendOptions(value).filter((o) => !o.unavailable).map((o) => o.value);
  const opts = backendChoices(known, rows || [], value, {
    notInstalled: tn(hostOnly ? "backendNotInstalledHost" : "backendNotInstalled"), notSignedIn: tn("backendNotSignedIn"), tooOld: (v) => tn("backendTooOld", v),
    unchecked: tn("backendUnchecked"), removed: (v) => tn("backendUnavailable", v), name: backendLabel,
  });
  return html`<select id=${id} value=${value} disabled=${disabled} onChange=${(e) => onChange(e.target.value)}>
    ${opts.map((o) => html`<option key=${o.value} value=${o.value} disabled=${o.disabled}>${o.label}</option>`)}</select>`;
}
/**
 * #2072: a model field is a list — that backend's models for this account (cached; never a probe), the current one
 * first and marked when the CLI does not list it, and "Other…" for a name it does not list (a text box opens with
 * the current value in it: choosing "Other…" alone changes nothing — emptying the box is what inherits, #2098 review).
 * `inherit`: the label of the empty choice (inherit / none), or omit it when the field has none.
 */
/** The heading of each model group the daemon names (web-model-groups.ts); an unknown one reads as "more". */
const MODEL_GROUP_LABEL = { common: "modelGroupCommon", more: "modelGroupMore", oneMillion: "modelGroupOneMillion", unverified: "modelGroupUnverified" };
export function ModelSelect({ value, onChange, disabled, id, backend, instance, runtime, machineId, inherit, catalogOverride, profile }) {
  const state = useRefreshableModels(catalogOverride === undefined ? backend : null, instance, { runtime, machineId, profile });
  const catalog = catalogOverride === undefined ? state.models : catalogOverride;
  const [typing, setTyping] = useState(false);
  useEffect(() => { setTyping(false); }, [backend, instance, runtime, machineId, profile]);
  const opts = modelChoices(catalog || [], value, { notListed: tn("modelNotListed"), other: tn("modelOther") }, inherit);
  const managed = catalogOverride === undefined && !!backend;
  const sourceNote = state.source === "account-api" ? mw("accountSource") : tn(state.source === "cli-list" ? "modelCatalogCliList" : state.source === "cli-cache" ? "modelCatalogCliCache"
    : ["documented", "official-catalog", "cli-alias"].includes(state.source) ? "modelCatalogOfficial" : "modelCatalogCached");
  const note = state.loading ? tn("modelCatalogLoading") : !catalog?.length ? tn("modelCatalogEmpty") : sourceNote;
  return html`<div class="model-pick">
    <select id=${id} value=${typing ? OTHER_MODEL : value} disabled=${disabled} aria-busy=${managed && state.loading ? "true" : undefined}
      onChange=${(e) => { const v = e.target.value; if (v === OTHER_MODEL) setTyping(true); else { setTyping(false); onChange(v); } }}>
      ${groupModelOptions(opts).map((run) => run.group ? html`<optgroup key=${run.group} label=${tn(MODEL_GROUP_LABEL[run.group] || "modelGroupMore")}>${run.options.map((o) => html`<option key=${o.value} value=${o.value}>${o.label}</option>`)}</optgroup>`
        : run.options.map((o) => html`<option key=${o.value} value=${o.value}>${o.label}</option>`))}</select>
    ${typing ? html`<input type="text" aria-label=${tn("modelOtherLabel")} placeholder=${tn("modelOtherPlaceholder")} disabled=${disabled}
      value=${value} onInput=${(e) => onChange(e.target.value)} />` : null}
    ${managed ? html`${state.phase !== "load_error" ? html`<div class="model-catalog-status"><span class="note" role="status" aria-live="polite">${note}</span></div>` : null}<${ModelRefresh} state=${state} disabled=${disabled} initialFailure=${tn("modelCatalogFailed")} />` : null}</div>`;
}
/** The effort field takes effect at once (like the chat chip's), so its label says so: "now". */
const EFFORT_SCHEMA = { impacts: { "instance.effort": "now" } };
/**
 * The agent's reasoning effort, under its model. One value with the chat header's effort chip: the choices are what the
 * model in the field takes (read from the daemon as the model changes, never listed here), and a choice goes through
 * the chip's own /effort — applied to a running agent at once, not staged. "Model default" is the unset state: it is
 * not written, so it is the first choice and cannot be picked once an effort is set (/effort has no way back to it).
 * Nothing shows for an agent, CLI or model without an effort setting. While the model field holds an unsaved change
 * the choices are the new model's but disabled: an effort applies to the model that runs.
 */
export function EffortField({ m, id = "ag-effort" }) {
  const { name, inst, f, ctx } = m;
  const windows = inst.runtime === "windows";
  const model = (f.model || "").trim();
  const [state, setState] = useState(null), [busy, setBusy] = useState(false), [rev, setRev] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (windows) return undefined;
    let live = true;
    api(`/ui/effort-options?${new URLSearchParams({ instance: name, ...(model ? { model } : {}) })}`)
      .then((r) => { if (live) setState(r.ok && r.body && Array.isArray(r.body.levels) ? r.body : { levels: [], effort: null }); },
        () => { if (live) setState({ levels: [], effort: null }); });
    return () => { live = false; };
  }, [name, model, inst.model || "", rev, windows]);
  if (windows || !state || !state.levels.length) return null;
  const { levels, effort } = state;
  // `inst.model` is the staged one once a model is chosen: the saved model is the daemon's word.
  const unsavedModel = typeof state.model === "string" && model !== state.model.trim();
  const pick = async (e) => {
    const level = e.target.value;
    if (!level || level === effort || busy) return;
    setBusy(true);
    try {
      const r = await api("/ui/command", { method: "POST", body: JSON.stringify({ instance: name, command: "effort", args: level }) });
      if (!r.ok) toast((r.body && r.body.error) || ew("failed"), false);
      else if (r.body && r.body.text) toast(r.body.text);
    } catch { toast(ew("failed"), false); }
    if (!alive.current) return;
    setBusy(false); setRev((x) => x + 1);
    if (ctx.reloadLive) await ctx.reloadLive();
  };
  // M-4466: none set, and the running CLI reports its level: "Default (high)" (the account's saved setting, not the model's).
  const options = [{ value: "", label: !effort && !unsavedModel && typeof state.observed === "string" && state.observed ? ew("modelDefaultNow", state.observed) : ew("modelDefault"), disabled: !!effort }, ...levels.map((l) => ({ value: l, label: l })),
    ...(effort && !levels.includes(effort) ? [{ value: effort, label: ew("notOffered", effort), disabled: true }] : [])];
  return html`<div class="field"><${Label} text=${ew("label")} schema=${EFFORT_SCHEMA} field="instance.effort" htmlFor=${id} tip=${ew("tip")} />
    <select key=${`${effort || ""}:${rev}`} id=${id} value=${effort || ""} disabled=${busy || unsavedModel} aria-busy=${busy ? "true" : undefined} onChange=${pick}>
      ${options.map((o) => html`<option key=${o.value} value=${o.value} disabled=${o.disabled}>${o.label}</option>`)}</select>
    ${unsavedModel ? html`<p class="note">${ew("saveModelFirst")}</p>` : null}</div>`;
}
export function Impact({ schema, field }) { return html`<span class="impact">${impactText(impactOf(schema, field))}</span>`; }
export function Label({ text, schema, field, htmlFor, mark, tip }) {
  // with an ⓘ the label, the ⓘ and the timing sit in one header (the ⓘ is a button, never inside a label).
  if (tip) return html`<div class="s-lab"><label for=${htmlFor}>${text}</label>${mark ? html`${mark}` : null}<${InfoTip} text=${tip} name=${text} />${field ? html`<${Impact} schema=${schema} field=${field} />` : null}</div>`;
  return html`<label for=${htmlFor}>${text}${mark ? html` ${mark}` : null}${field ? html` <${Impact} schema=${schema} field=${field} />` : null}</label>`;
}
/** #2347 §10: the mark of a value nobody set — what is in effect is the built-in default. */
export function DefaultMark({ tip }) {
  return html`<span class="tag s-default" title=${tip || undefined}>${tn("defaultMark")}</span>`;
}
/** #2347 §10: what an empty field means — the value in effect, in plain text, and where it comes from (the mark, or why). */
export function InEffect({ text, why, tip }) {
  return html`<p class="s-effect">${tn("inEffect", text)} ${why ? html`<span class="tag">${why}</span>` : html`<${DefaultMark} tip=${tip} />`}</p>`;
}
/**
 * #2347 §10: what an inherited field inherits — its value, marked "default" when nobody set it there either — and a
 * link to where it is set (Agent defaults; ClassicBot defaults for a room). `from`: { section, target, label }.
 */
export function Inherited({ text, builtin, from }) {
  const go = (e) => { e.preventDefault(); goToTarget(from.section, from.target); };
  return html`<p class="s-inherited">${tn("inheritedValue", text)}${builtin ? html` <${DefaultMark} />` : null}${from
    ? html` · <a href=${`${sectionPath(from.section)}${from.target || ""}`} onClick=${go}>${tn(from.label)}</a>` : null}</p>`;
}
/** A value as the inherited line says it: on/off, minutes (0 = off), a backend's name; anything else as it is. */
export function valueText(v, kind) {
  if (typeof v === "boolean") return tn(v ? "valueOn" : "valueOff");
  if (CHOICE_FIELDS.includes(kind)) return choiceLabel(kind, v);
  if (kind === "minutes") return Number(v) === 0 ? tn("valueOff") : tn("minutesValue", v);
  if (kind === "backend") return backendLabel(v);
  return String(v);
}
/** Where an agent's inherited setting is set: Agent defaults, at its field. */
export const inAgentDefaults = (target) => ({ section: "agent-defaults", target, label: "changeInDefaults" });
export function Feedback({ error, warning }) {
  if (!error && !warning) return null;
  return html`<p class=${`feedback${error ? " error" : " warning"}`} role=${error ? "alert" : undefined}>${error ? tn(error) : tn(warning)}</p>`;
}
/** An override of a default: the control, and "Inherit from defaults" beside it (on: the control shows the default). */
export function Override({ inherit, onInherit, schema, field, inherited, children }) {
  return html`<div class="override">${children}
    <label class="check inherit-row"><input type="checkbox" checked=${inherit} onChange=${(e) => onInherit(e.target.checked)} /><span>${tn("inheritDefault")}</span>
      ${field ? html`<${Impact} schema=${schema} field=${field} />` : null}</label>
    ${inherit && inherited ? html`<${Inherited} ...${inherited} />` : null}</div>`;
}
export function Drawer({ title, children, open = false }) {
  return html`<details class="drawer" open=${open}><summary>${title}</summary><div class="drawer-body">${children}</div></details>`;
}
/** A list of values (user ids, tags): chips with ×, and an input that adds on Enter or Add. Numbers stay numbers. */
export function ChipList({ items, onChange, placeholder, label, id }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = draft.trim();
    if (!v) return;
    onChange([...items, /^-?\d+$/.test(v) ? Number(v) : v]);
    setDraft("");
  };
  return html`<div class="chips-box">
    ${items.length ? html`<div class="chips">${items.map((v, i) => html`<span key=${`${i}:${v}`} class="chip">${String(v)}
      <button type="button" class="chip-x" aria-label=${tn("removeItem", String(v))} title=${tn("removeItem", String(v))}
        onClick=${() => onChange(items.filter((_, j) => j !== i))}><${Icon} name="close" size=${12} /></button></span>`)}</div>` : null}
    <div class="field-row"><input id=${id} type="text" value=${draft} placeholder=${placeholder} aria-label=${label || placeholder}
      onInput=${(e) => setDraft(e.target.value)} onKeyDown=${(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
      <button type="button" class="btn btn-sm" onClick=${add}><${Icon} name="plus" size=${14} />${tn("add")}</button></div>
  </div>`;
}

const replyHint = (backend, mode, kiroUi) => (replyGuardSupported(backend, mode, kiroUi) ? tn("replyGuardSupported") : tn("replyGuardUnsupported", backend, mode));

/** The dialog every editor uses: Cancel / Stage change; the footer says what the changes made so far will cost (#2346: only the fields that changed). */
function EditDialog({ title, subtitle, onClose, onStage, impacts, schema, children, ready = true, wide = true, drawer = false }) {
  const kinds = [...new Set((impacts || []).map((f) => impactOf(schema, f)))];
  return html`<${Dialog} title=${title} label=${subtitle ? `${title} — ${subtitle}` : title} onClose=${onClose} wide=${wide} drawer=${drawer}
    actions=${html`${kinds.length ? html`<span class="note dlg-impact">${kinds.map(impactText).join(" · ")}</span>` : null}
      <button type="button" class="btn" onClick=${onClose}>${tn("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${!ready} onClick=${onStage}>${tn("modalDone")}</button>`}>
    ${subtitle ? html`<p class="note">${subtitle}</p>` : null}
    <div class="form">${children}</div></${Dialog}>`;
}

// ── Status emojis (#1005): the preview is resolved by AgEnD exactly as the bots react ──

let catalog = null;
async function loadCatalog() {
  if (catalog) return catalog;
  const r = await api("/api/settings/status-emojis").catch(() => null);
  catalog = r && r.ok && r.body ? r.body : { keys: [], builtins: {}, telegram_allowed: [], suggestions: [] };
  return catalog;
}
const guildLists = new Map();
function guildEmojis(channel, refresh) {
  if (refresh || !guildLists.has(channel)) {
    guildLists.set(channel, api(`/api/settings/status-emojis/guild-emojis?channel=${encodeURIComponent(channel)}${refresh ? "&refresh=1" : ""}`)
      .then((r) => (r.ok ? r.body : { error: (r.body && r.body.error) || `HTTP ${r.status}` }), () => ({ error: "network" })));
  }
  return guildLists.get(channel);
}
/** Keys in catalog order, blanks dropped — so an unchanged map compares equal. */
export function orderedStatusMap(map, keys) {
  const out = {};
  for (const key of keys) { const v = map && map[key]; if (typeof v === "string" && v.trim()) out[key] = v.trim(); }
  return Object.keys(out).length ? out : null;
}
// #1630: from the dashboard's own route (/ui/img/emoji/<id>). An emoji the fleet's servers do not have is not served
// there: then its :name: as text, never a broken image.
const EmojiImg = ({ url, alt }) => {
  const [broken, setBroken] = useState("");
  return broken === url ? html`<span class="se-alt">${alt}</span>`
    : html`<img src=${url} alt=${alt} referrerpolicy="no-referrer" loading="lazy" onError=${() => setBroken(url)} />`;
};

/**
 * One status_emojis map. `platform` and `channel` say where it applies; `previewBody(map)` is what the preview resolves.
 * `onChange({ value, baseline })` reports the map (null when empty) and what it was.
 * An optional pane draft restores the edited map while keeping the saved baseline; ordinary editors still seed from own.
 */
export function StatusEmojiEditor({ own, platform, channel, previewBody, onChange, idPrefix = "", draft }) {
  const fieldId = key => `${idPrefix}se-${key}`;
  const lease = useLease("status-emojis");
  const [cat, setCat] = useState(catalog);
  const baseline = useRef(draft === undefined ? own : draft.baseline);
  const [values, setValues] = useState({ ...((draft === undefined ? own : draft.value) || {}) });
  const [preview, setPreview] = useState(null);
  const [picker, setPicker] = useState(null);
  const seq = useRef(0), timer = useRef(null);
  useEffect(() => { (async () => { const c = await loadCatalog(); if (lease.current()) setCat(c); })(); }, [lease]);
  const keys = cat ? cat.keys : [];
  useEffect(() => { if (cat) onChange({ value: orderedStatusMap(values, keys), baseline: orderedStatusMap(draft === undefined ? own : baseline.current, keys) }); }, [cat, values]);
  useEffect(() => {
    if (!cat) return;
    lease.clear(timer.current);
    timer.current = lease.timeout(async () => {
      const mine = ++seq.current;
      let r;
      try { r = await api("/api/settings/status-emojis/preview", { method: "POST", body: JSON.stringify(previewBody(orderedStatusMap(values, keys) || {})) }); }
      catch { r = { ok: false, body: { error: "network" } }; }
      if (!lease.current() || mine !== seq.current) return;
      setPreview(r.ok ? { entries: r.body.entries || [], problems: r.body.problems || [] } : { error: (r.body && r.body.error) || "preview failed" });
    }, 150);
  }, [cat, values, platform, channel]);
  if (!cat) return html`<p class="note">…</p>`;
  const builtins = cat.builtins[platform === "telegram" ? "telegram" : "discord"] || {};
  const set = (key, v) => setValues((x) => ({ ...x, [key]: v }));
  return html`<div class="se">
    <div class="se-preview">${preview && preview.entries ? preview.entries.map((e) => html`<span key=${e.key} class="se-item" title=${`${e.key}: ${e.value}`}>
        <span class="se-glyph">${e.image_url ? html`<${EmojiImg} url=${e.image_url} alt=${e.display} />` : e.value}</span>
        <span>${tn(`se_${e.key}`)}</span><span class=${`tag${e.source === "builtin" ? " se-default" : ""}`}>${tn(`se_src_${e.source}`)}</span></span>`) : html`<span class="note">…</span>`}</div>
    ${preview && preview.error ? html`<p class="feedback error">${preview.error}</p>` : null}
    ${preview && preview.problems && preview.problems.length ? html`<p class="feedback error">${preview.problems.map((p) => `${tn(`se_${p.key}`)}: ${p.problem} — ${tn("se_fallback")}`).join("  ")}</p>` : null}
    <div class="se-rows">${keys.map((key) => html`<div key=${key} class="se-row">
      <label for=${fieldId(key)}>${tn(`se_${key}`)}</label>
      <input id=${fieldId(key)} type="text" autocomplete="off" value=${values[key] || ""} placeholder=${builtins[key] || ""} onInput=${(e) => set(key, e.target.value)} />
      <button type="button" class="btn btn-sm" onClick=${() => setPicker(picker === key ? null : key)} aria-expanded=${picker === key ? "true" : "false"}>${tn("se_pick")}</button>
      <button type="button" class="icon-btn" aria-label=${tn("se_useDefault")} title=${tn("se_useDefault")} onClick=${() => { recordEdit(byId(fieldId(key))); set(key, ""); }}><${Icon} name="close" size=${14} /></button>
      ${picker === key ? html`<${EmojiPicker} cat=${cat} keyName=${key} platform=${platform} channel=${channel}
        onPick=${(v) => { recordEdit(byId(fieldId(key))); set(key, v); setPicker(null); }} onClose=${() => setPicker(null)} />` : null}
    </div>`)}</div>
    <p class="note">${tn("se_hint")}</p>
  </div>`;
}

function EmojiPicker({ cat, keyName, platform, channel, onPick, onClose }) {
  const lease = useLease(`picker:${keyName}`);
  const [list, setList] = useState(null);
  // progress_prefix is message text, so Telegram's reaction set does not bind it.
  const telegramOnly = platform === "telegram" && keyName !== "progress_prefix";
  const load = async (refresh) => {
    setList(null);
    const l = await guildEmojis(channel, refresh);
    if (lease.current()) setList(l);
  };
  useEffect(() => { if (platform === "discord" && channel) load(false); }, [lease]);
  return html`<div class="se-picker">
    <p class="note">${telegramOnly ? tn("se_telegramOnly") : tn("se_unicode")}</p>
    <div class="se-grid">${(telegramOnly ? cat.telegram_allowed : cat.suggestions).map((e) => html`<button key=${e} type="button" class="btn btn-sm" title=${e} onClick=${() => onPick(e)}>${e}</button>`)}</div>
    ${platform === "discord" && channel ? html`<div class="se-guilds">
      <p class="note u-row">${tn("se_serverEmojis")} <button type="button" class="icon-btn" aria-label=${tn("refresh")} title=${tn("refresh")} onClick=${() => load(true)}><${Icon} name="restart" size=${14} /></button></p>
      ${!list ? html`<p class="note">…</p>` : list.error ? html`<p class="feedback error">${list.error}</p>` : html`
        ${list.guilds.length > 1 ? html`<p class="note">${tn("se_externalEmojiHint")}</p>` : null}
        ${list.guilds.map((g) => html`<div key=${g.id}>
          ${list.guilds.length > 1 ? html`<p class="note se-guild">${g.name || g.id}${g.primary ? html` <span class="tag">${tn("se_primaryServer")}</span>` : null}</p>` : null}
          ${g.error ? html`<p class="feedback error">${g.error}</p>` : !g.emojis.length ? html`<p class="note">${tn("se_noServerEmojis")}</p>`
            // An unavailable emoji (the server lost the Boost tier it needs) cannot be reacted with: shown, not pickable.
            : html`<div class="se-grid">${g.emojis.map((e) => html`<button key=${e.value} type="button" class=${`btn btn-sm${e.available ? "" : " off"}`} disabled=${!e.available}
                title=${`:${e.name}:${e.available ? "" : ` (${tn("se_unavailable")})`}`} onClick=${() => { if (e.available) onPick(e.value); }}><${EmojiImg} url=${e.image_url} alt=${`:${e.name}:`} /></button>`)}</div>`}
        </div>`)}`}
    </div>` : null}
    <div class="dlg-inline-actions"><button type="button" class="btn btn-sm btn-ghost" onClick=${onClose}>${tn("close")}</button></div>
  </div>`;
}

// ── Agent ──

/**
 * one agent's form — its draft, validation and patch — shared by the Settings dialog (AgentDialog) and the
 * Details & settings page (agent-details-settings.js). Nothing here writes: `stage()` hands the patch to ctx.stageAgent.
 */
export function useAgentForm({ name, inst, ctx }) {
  const { fleet, schema } = ctx;
  const defaults = fleet.defaults || {};
  const state = (key, initial) => paneState.usePaneState ? paneState.usePaneState(ctx.formMemory, key, initial) : useState(initial);
  const [f, setF] = state("agent", () => agentForm(inst, defaults, name));
  const [emojis, setEmojis] = state("emojis", { value: inst.status_emojis || null, baseline: inst.status_emojis || null });
  // #1302: the baseline is what the picker shows before anyone touches it.
  const visibilityBaseline = useMemo(() => (hasOwn(inst, "cross_instance_visibility") ? (VISIBILITY_MODES.includes(inst.cross_instance_visibility) ? inst.cross_instance_visibility : VISIBILITY_MODES[0]) : null), []);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setInherit = (k) => (on) => setF((x) => ({ ...x, inherit: { ...x.inherit, [k]: on } }));
  const ids = channelsOf(fleet).map(channelId);
  const kiroUi = inst.kiro_ui ?? defaults.kiro_ui ?? "legacy";
  const errors = {
    auto: f.inherit.auto_pause_after ? "" : nonNegative(f.auto_pause_after),
    hang: f.inherit.hang ? "" : positive(f.hang),
    // Agent instructions (systemPrompt) over the editor's limit: only a text being edited — one already saved that is longer stays as it is.
    instructions: (f.systemPrompt || "").length > INSTRUCTIONS_MAX_CHARS && f.systemPrompt !== (inst.systemPrompt || "") ? "instrTooLong" : "",
    cards: Number.isInteger(Number(f.board_cards_at_once)) && Number(f.board_cards_at_once) >= 1 && String(f.board_cards_at_once).trim() !== "" ? "" : "mustBePositiveInteger",
  };
  // #3008 G1: a fleet with no chat connection has one General at most — ticking a second says which one it is, right
  // by the checkbox (kept ticked, Save waits), by the name the chat list shows (the leader's string 18).
  const otherGeneral = !channelsOf(fleet).length && f.general_topic && !inst.general_topic
    ? Object.entries(fleet.instances || {}).find(([other, c]) => other !== name && c && (c.general_topic === true || (other === "general" && c.general_topic !== false))) : null;
  const generalError = otherGeneral ? tn("oneGeneral", ctx.shortName(otherGeneral[0], otherGeneral[1])) : "";
  const failoverWarn = !f.inherit.model_failover && !f.model_failover.trim() ? "failoverEmpty" : "";
  const ready = !errors.auto && !errors.hang && !errors.cards && !errors.instructions && !generalError;
  // #3212: the agent's own credential profile for its CLI ("" = none: it follows the fleet default). Host agents only.
  const acctBackend = f.backend || defaults.backend || "claude-code";
  const ownAccount = (inst.backend_options && inst.backend_options[acctBackend] && inst.backend_options[acctBackend].credential_profile) || "";
  const [acct, setAcct] = state("account", ownAccount);
  // #3731: the modes the chosen backend can run. Until the host's list is read, what the agent has now stays as it is (a
  // staged change never turns an ACP agent back to the terminal because a list was slow).
  const backendRows = useBackendRows();
  const adapters = backendRows ? adaptersOf(backendRows, f.backend) : (f.cli_adapter === "acp" ? ["tmux", "acp"] : ["tmux"]);
  const mode = effectiveMode(f.cli_adapter, adapters);
  const pending = () => {
    const patch = agentPatch({ ...f, cli_adapter: mode, status_emojis: emojis.value }, inst, defaults, visibilityBaseline, emojis.baseline);
    if (inst.runtime === "windows" || acct === ownAccount) return patch;
    const opts = { ...(patch.backend_options || {}) };
    opts[acctBackend] = { ...(opts[acctBackend] || {}), credential_profile: acct || null };
    return { ...patch, backend_options: opts };
  };
  const stage = (done) => {
    if (!ready) return;
    const patch = pending();
    // A mode change restarts the agent (a terminal appears or goes): the Save asks (stageAgent adds the question), once, for every way in.
    if (Object.keys(patch).length) ctx.stageAgent(name, inst, patch);
    if (done) done();
  };
  // What an override shows while it inherits: the default.
  const shown = (k, own, dflt) => (f.inherit[k] ? dflt : own);
  // #2347 §10: …and says so — the value, "default" when Agent defaults do not set it either, and where it is set.
  const dh = defaults.hang_detector || {};
  const inh = (k, value, target, kind, set = hasOwn(defaults, k)) => ({ text: valueText(value, kind), builtin: !set, from: target ? inAgentDefaults(target) : null });
  const inheritedBackend = !inst.backend && f.backend === (defaults.backend || "claude-code");
  const L = (text, field, id, tip) => html`<${Label} text=${text} schema=${schema} field=${field} htmlFor=${id} tip=${tip} />`;
  return { name, inst, ctx, fleet, schema, defaults, f, setF, set, setInherit, emojis, setEmojis, ids, kiroUi, errors, generalError, failoverWarn, ready,
    acctBackend, acct, setAcct, adapters, mode, pending, stage, shown, dh, inh, inheritedBackend, L };
}

/** The agent dialog's categories, in order (the Details & settings page lists the same ones, with Overview before them). */
export const AGENT_CATEGORIES = ["basic", "runtime", "work", "channel", "adv"];

/** A card of a category: its title, and what is in it (`span`: across both columns of a wide page). */
const Card = ({ title, span, cls = "", children }) => html`<section class=${`card${span ? " ap-span2" : ""}${cls ? ` ${cls}` : ""}`}><h3>${title}</h3>${children}</section>`;
/** A note under a setting: an ⓘ line in the page's words. */
const Info = ({ children }) => html`<p class="s-info"><span aria-hidden="true">ⓘ</span><span>${children}</span></p>`;

/**
 * the fields of one category of a fleet agent (the same fields, ids and patch the dialog always had, grouped by what they
 * do and each with its ⓘ). `m`: useAgentForm's result. `onDelete`: the page's "Delete agent…" (the dialog has none).
 */
export function AgentFields({ m, cat, onDelete, idPrefix = "" }) {
  const { f, set, setInherit, schema, defaults, inst, name, ctx, errors, shown, inh, L: originalLabel, ids, kiroUi, acct, acctBackend, setAcct, adapters, inheritedBackend, generalError, failoverWarn, setF, emojis, setEmojis } = m;
  const fieldId = key => key == null ? key : `${idPrefix}${key}`;
  const L = (text, field, key, tip) => originalLabel(text, field, fieldId(key), tip);
  const windows = inst.runtime === "windows";
  if (cat === "basic") return html`<div class="ap-grid"><${Card} title=${pt("cardName")} span=${true}>
      <div class="grid2">
        <div class="field">${L(tn("displayName"), "instance.display_name", "ag-dn", pt("tip_displayName"))}
          <${Override} inherit=${f.inherit.display_name} onInherit=${setInherit("display_name")} inherited=${inh("display_name", defaults.display_name || name, null, "", !!defaults.display_name)}>
            <input id=${fieldId("ag-dn")} type="text" placeholder=${name} disabled=${f.inherit.display_name} value=${shown("display_name", f.display_name, defaults.display_name || "")} onInput=${(e) => set("display_name")(e.target.value)} /></${Override}></div>
        <div class="field">${L(tn("tags"), "instance.tags", undefined, pt("tip_tags"))}<${ChipList} items=${f.tags} onChange=${set("tags")} placeholder=${tn("tagPlaceholder")} label=${tn("tags")} /></div>
      </div>
      <div class="field">${L(tn("description"), "instance.description", "ag-desc", pt("tip_description"))}<input id=${fieldId("ag-desc")} type="text" value=${f.description} onInput=${(e) => set("description")(e.target.value)} />
        <p class="note">${pt("note_description")}</p></div></${Card}>
    ${windows ? null : html`<${Card} title=${pt("cardInstructions")} span=${true}>
      <div class="field">${L(pt("lbl_instructions"), "instance.systemPrompt", "ag-sys", pt("tip_instructions"))}<${InstructionsField} id=${fieldId("ag-sys")} value=${f.systemPrompt} saved=${inst.systemPrompt || ""} onChange=${set("systemPrompt")} />
        <p class="note">${pt("note_instructions")}</p></div>
      <div class="field">${L(pt("lbl_operations"), "instance.operations", "ag-ops", pt("tip_operations"))}<textarea id=${fieldId("ag-ops")} rows="4" maxLength=${2000} placeholder=${pt("ph_operations")} value=${f.operations} onInput=${(e) => set("operations")(e.target.value)} />
        <p class="note">${pt("note_operations")}</p></div>
      <${AgentTemplateTools} idPrefix=${idPrefix} name=${name} m=${m} /></${Card}>`}</div>`;
  if (cat === "runtime") return html`<div class="ap-grid">
    <${Card} title=${pt("cardRuntime")}>
      ${inst.workspace_read_only === true && html`<div class="field"><strong>${pt("workspaceReadOnly")}</strong>
        <p class="note">${pt("workspaceReadOnlyHint")}</p></div>`}
      ${windows ? null : html`<${ExecutionModeFields} id=${fieldId("ag-mode")} adapters=${adapters} mode=${f.cli_adapter} skip=${f.skipPermissions}
        onMode=${set("cli_adapter")} onSkip=${set("skipPermissions")} impact=${html`<${Impact} schema=${schema} field="instance.cli_adapter" />`} />`}
      <${AgentRuntimeSettings} idPrefix=${idPrefix} name=${name} inst=${{ ...inst, backend: f.backend }} inherited=${inheritedBackend ? html`<${Inherited} ...${inh("backend", f.backend, "#g-be", "backend")} />` : null} disabled=${Object.keys(m.pending()).length > 0 || ctx.staged?.size > 0} onChanged=${() => { ctx.reload(); if (m.onChanged) m.onChanged(); }} />
      ${!windows && capsOf(acctBackend)?.namedAccounts ? html`<${AccountSelect} id=${fieldId("ag-account")} backend=${acctBackend} value=${acct} onChange=${setAcct} />` : null}
    </${Card}>
    <${Card} title=${pt("cardModel")}>
      <div class="field">${L(tn("model"), "instance.model", "ag-model", pt("tip_model"))}<${ModelSelect} id=${fieldId("ag-model")} value=${f.model} onChange=${set("model")}
        backend=${acctBackend} instance=${name} profile=${windows ? undefined : acct} inherit=${tn("inheritValue", (!windows && acctBackend === (defaults.backend || "claude-code") && defaults.model) || tn("modelCliDefault"))} /></div>
      <${EffortField} m=${m} id=${fieldId("ag-effort")} />
      ${acctBackend === "codex" && !windows ? html`<div class="field codex-speed">${L(tn("codexSpeed"), "instance.backend_options", "ag-speed", pt("tip_codexSpeed"))}
        <${Select} id=${fieldId("ag-speed")} value=${f.codex_speed} onChange=${set("codex_speed")}
          options=${CODEX_SPEED_CHOICES.map((v) => ({ value: v, label: tn(v === "fast" ? "codexSpeedFast" : v === "standard" ? "codexSpeedStandard" : "codexSpeedDefault") }))} />
        <p class="note">${tn("codexSpeedHint")}</p></div>` : null}
      <div class="field">${L(tn("modelFailover"), "instance.model_failover", "ag-fo", pt("tip_failover"))}
        <${Override} inherit=${f.inherit.model_failover} onInherit=${setInherit("model_failover")}
          inherited=${inh("model_failover", (defaults.model_failover && defaults.model_failover[0]) || tn("modelNone"), null, "", !!(defaults.model_failover && defaults.model_failover.length))}>
          <${ModelSelect} id=${fieldId("ag-fo")} disabled=${f.inherit.model_failover} backend=${acctBackend} instance=${name} profile=${windows ? undefined : acct} inherit=${tn("modelNone")}
            value=${shown("model_failover", f.model_failover, (defaults.model_failover && defaults.model_failover[0]) || "")} onChange=${set("model_failover")} /></${Override}>
        <${Feedback} warning=${failoverWarn} /></div>
    </${Card}></div>`;
  if (cat === "work") return html`<div class="ap-grid">
    <${Card} title=${pt("cardWorkdir")}>
      <div class="field">${L(tn("workingDir"), "instance.working_directory", "ag-wd", pt("tip_workingDir"))}<input id=${fieldId("ag-wd")} type="text" value=${f.working_directory} onInput=${(e) => set("working_directory")(e.target.value)} /></div>
      <${Info}>${pt("note_workdir")}</${Info}></${Card}>
    <${Card} title=${pt("cardIdle")}>
      <div class="field">${L(`${tn("autoPause")} (${tn("minutes")})`, "instance.auto_pause_after", "ag-auto", pt("tip_autoPause"))}
        <${Override} inherit=${f.inherit.auto_pause_after} onInherit=${setInherit("auto_pause_after")} inherited=${inh("auto_pause_after", defaults.auto_pause_after ?? 0, "#g-auto", "minutes")}>
          <input id=${fieldId("ag-auto")} type="number" min="0" step="1" placeholder=${tn("zeroDisabled")} class=${errors.auto ? "invalid" : ""} disabled=${f.inherit.auto_pause_after}
            value=${shown("auto_pause_after", f.auto_pause_after, String(defaults.auto_pause_after ?? 0))} onInput=${(e) => set("auto_pause_after")(e.target.value)} /></${Override}>
        <${Feedback} error=${errors.auto} /></div>
      <div class="field">${L(`${tn("hangTimeout")} (${tn("minutes")})`, "instance.hang_detector", "ag-hang", pt("tip_hang"))}
        <${Override} inherit=${f.inherit.hang} onInherit=${setInherit("hang")}
          inherited=${inh("hang", m.dh.timeout_minutes ?? HANG_TIMEOUT_DEFAULT_MINUTES, "#g-hang", "minutes", hasOwn(m.dh, "timeout_minutes"))}>
          <input id=${fieldId("ag-hang")} type="number" min="0.1" step="0.5" class=${errors.hang ? "invalid" : ""} disabled=${f.inherit.hang}
            value=${shown("hang", f.hang, String((defaults.hang_detector && defaults.hang_detector.timeout_minutes) ?? HANG_TIMEOUT_DEFAULT_MINUTES))} onInput=${(e) => set("hang")(e.target.value)} /></${Override}>
        <${Feedback} error=${errors.hang} /></div></${Card}>
    <${Card} title=${pt("cardTools")} span=${true}><div class="grid2">
      ${[["agent_mode", "agentMode", AGENT_MODES, defaults.agent_mode || "mcp", "#g-am", "tip_agentMode"], ["tool_set", "toolSet", TOOL_SETS, toolSetDefault(defaults, inst, name), "#g-ts", "tip_toolSet"]].map(([k, label, opts, dflt, target, tip]) => html`<div key=${k} class="field">
        ${L(tn(label), `instance.${k}`, `ag-${k}`, pt(tip))}
        <${Override} inherit=${f.inherit[k]} onInherit=${setInherit(k)} inherited=${inh(k, dflt, target, "", hasOwn(defaults, k))}>
          <${Select} id=${fieldId(`ag-${k}`)} value=${shown(k, f[k], dflt)} disabled=${f.inherit[k]} onChange=${set(k)}
            options=${opts.includes(shown(k, f[k], dflt)) ? opts : [shown(k, f[k], dflt), ...opts]} /></${Override}></div>`)}
      <div class="field">${L(tn("replyCompletionGuard"), "instance.reply_completion_guard", undefined, pt("tip_replyGuard"))}
        <${Override} inherit=${f.inherit.reply_completion_guard} onInherit=${setInherit("reply_completion_guard")} inherited=${inh("reply_completion_guard", defaults.reply_completion_guard ?? true, "#g-reply")}>
          <label class="check"><input aria-label=${tn("replyCompletionGuard")} type="checkbox" disabled=${f.inherit.reply_completion_guard} checked=${shown("reply_completion_guard", f.reply_completion_guard, defaults.reply_completion_guard ?? true)}
            onChange=${(e) => set("reply_completion_guard")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></${Override}>
        <p class="note">${replyHint(f.backend, f.inherit.agent_mode ? defaults.agent_mode || "mcp" : f.agent_mode, kiroUi)}</p></div>
      <div class="field">${L(tn("lightweight"), "instance.lightweight", undefined, pt("tip_lightweight"))}
        <${Override} inherit=${f.inherit.lightweight} onInherit=${setInherit("lightweight")} inherited=${inh("lightweight", defaults.lightweight ?? false, null)}>
          <label class="check"><input aria-label=${tn("lightweight")} type="checkbox" disabled=${f.inherit.lightweight} checked=${shown("lightweight", f.lightweight, defaults.lightweight ?? false)}
            onChange=${(e) => set("lightweight")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></${Override}></div>
      ${windows ? null : html`<${SoulReminderField} f=${f} set=${set} backend=${f.backend || defaults.backend || "claude-code"} idPrefix=${idPrefix}
        suggested=${soulReminderSuggested(ctx.fleet, name, isGeneralForm(name, f.general_topic, inst))} />`}
    </div>${windows ? null : html`<${AgentConnectorsRow} fleet=${ctx.fleet} inst=${inst} f=${f} set=${set} live=${ctx.live && ctx.live[name]} idPrefix=${idPrefix} />`}</${Card}>
    ${/* M-4302: the agent's secrets — their own reads and writes, not this form's. */ ""}
    ${windows || inst.machine_id ? null : html`<${Card} title=${sx("title")} span=${true}><${AgentSecrets} name=${name} /></${Card}>`}</div>`;
  if (cat === "channel") {
    const channel = f.channel_id || ids[0] || null;
    return html`<div class="ap-grid">
    <${Card} title=${pt("cardChannel")}>
      <div class="field">${L(tn("channelBinding"), "instance.topic_id", "ag-ch", pt("tip_channel"))}<${Select} id=${fieldId("ag-ch")} value=${f.channel_id} onChange=${set("channel_id")} options=${["", ...ids]} /></div>
      <div class="field">${L(tn("generalTopicField"), "instance.general_topic", undefined, pt("tip_general"))}
        <label class="check"><input aria-label=${tn("generalTopicField")} id=${fieldId("ag-general")} type="checkbox" checked=${f.general_topic} onChange=${(e) => set("general_topic")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></div>
      ${generalError ? html`<p class="feedback error" role="alert" id=${fieldId("ag-general-one")}>${generalError}</p>` : null}
      ${[["tool_progress", "toolProgress", TOOL_PROGRESS, defaults.tool_progress ?? "off", "#g-tp", "tip_toolProgress"], ["cross_instance_visibility", "crossInstanceVisibility", VISIBILITY_MODES, visibilityDefault(defaults), "#g-vis", "tip_visibility"]].map(([k, label, opts, dflt, target, tip]) => html`<div key=${k} class="field">
        ${L(tn(label), `instance.${k}`, `ag-${k}`, pt(tip))}
        <${Override} inherit=${f.inherit[k]} onInherit=${setInherit(k)}
          inherited=${inh(k, dflt, target, k, k === "cross_instance_visibility" ? VISIBILITY_MODES.includes(defaults[k]) : hasOwn(defaults, k))}>
          <${Select} id=${fieldId(`ag-${k}`)} value=${shown(k, f[k], dflt)} disabled=${f.inherit[k]} onChange=${set(k)}
            options=${choiceOptions(k, opts.includes(shown(k, f[k], dflt)) || k === "cross_instance_visibility" ? opts : [shown(k, f[k], dflt), ...opts])} /></${Override}>
        ${k === "cross_instance_visibility" ? html`<p class="note">${tn("crossInstanceVisibilityHint")}</p>` : null}</div>`)}
    </${Card}>
    <${Card} title=${html`${pt("cardEmojis")} <${InfoTip} text=${pt("tip_emojis")} name=${pt("cardEmojis")} /> <${Impact} schema=${schema} field="instance.status_emojis" />`}>
      <${Info}>${pt("emojisWhat")}</${Info}>
      <p class="note">${tn("statusEmojisInstance")}</p>
      <${StatusEmojiEditor} own=${inst.status_emojis} draft=${ctx.formMemory ? emojis : undefined} platform=${ctx.channelType(channel)} channel=${channel} idPrefix=${idPrefix}
        previewBody=${(map) => ({ channel_id: channel, instance_config: map })} onChange=${setEmojis} />
    </${Card}></div>`;
  }
  // adv
  return html`<div class="ap-grid">
    ${windows ? html`<${Card} title=${pt("cardSystemPrompt")} span=${true}>
      <div class="field">${L(tn("systemPrompt"), "instance.systemPrompt", "ag-sys", pt("tip_systemPrompt"))}<input id=${fieldId("ag-sys")} type="text" placeholder="e.g. file:prompts/dev.md" value=${f.systemPrompt} onInput=${(e) => set("systemPrompt")(e.target.value)} /></div>
      <p class="note">${pt("note_systemPrompt")}</p></${Card}>` : null}
    <${Card} title=${pt("cardLogging")}>
      <div class="field">${L(tn("logLevel"), "instance.log_level", "ag-log_level", pt("tip_logLevel"))}
        <${Override} inherit=${f.inherit.log_level} onInherit=${setInherit("log_level")} inherited=${inh("log_level", defaults.log_level || "info", "#g-ll", "", hasOwn(defaults, "log_level"))}>
          <${Select} id=${fieldId("ag-log_level")} value=${shown("log_level", f.log_level, defaults.log_level || "info")} disabled=${f.inherit.log_level} onChange=${set("log_level")}
            options=${LOG_LEVELS.includes(shown("log_level", f.log_level, defaults.log_level || "info")) ? LOG_LEVELS : [shown("log_level", f.log_level, defaults.log_level || "info"), ...LOG_LEVELS]} /></${Override}></div>
      <div class="field">${L(pt("lbl_resumeWork"), "instance.resume_interrupted_work", undefined, pt("tip_resumeWork"))}
        <label class="check"><input aria-label=${pt("lbl_resumeWork")} id=${fieldId("ag-resume")} type="checkbox" checked=${f.resume_interrupted_work} onChange=${(e) => set("resume_interrupted_work")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></div>
      <div class="field">${L(pt("lbl_mcpProxy"), "instance.mcp_proxy_reply", undefined, pt("tip_mcpProxy"))}
        <label class="check"><input aria-label=${pt("lbl_mcpProxy")} id=${fieldId("ag-mcp-proxy")} type="checkbox" checked=${f.mcp_proxy_reply} onChange=${(e) => set("mcp_proxy_reply")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></div></${Card}>
    <${Card} title=${pt("cardBoard")}>
      <div class="field">${L(pt("lbl_boardCards"), "instance.board_cards_at_once", "ag-cards", pt("tip_boardCards"))}
        <input id=${fieldId("ag-cards")} type="number" min="1" step="1" class=${errors.cards ? "invalid" : ""} value=${f.board_cards_at_once} onInput=${(e) => set("board_cards_at_once")(e.target.value)} />
        ${errors.cards ? html`<p class="feedback error" role="alert">${pt(errors.cards)}</p>` : null}</div></${Card}>
    ${windows ? null : html`<${ReportsToCard} m=${m} id=${fieldId("ag-reports-to")} label=${L} />`}
    <${Card} title=${pt("cardDashboard")} span=${true}>
      <fieldset class="field dash-perms"><legend>${L(tn("dashboardAccess"), "instance.dashboard")}</legend>
        <p class="note">${tn("dashboardAccessHint")}</p>
        <div class="grid2">${DASHBOARD_FEATURES.map((feature) => html`<div key=${feature} class="field">
          <label for=${fieldId(`ag-dash-${feature}`)}>${tn(`dashboard_${feature}`)}</label>
          <select id=${fieldId(`ag-dash-${feature}`)} value=${f.dashboard[feature]} onChange=${(e) => setF((x) => ({ ...x, dashboard: { ...x.dashboard, [feature]: e.target.value } }))}>
            ${DASHBOARD_CHOICES.map((c) => html`<option key=${c} value=${c}>${c === "inherit"
              ? tn("dashboardInherit", tn(dashboardDefault(defaults, feature) ? "dashboardOn" : "dashboardOff")) : tn(c === "on" ? "dashboardOn" : "dashboardOff")}</option>`)}
          </select></div>`)}</div>
      </fieldset></${Card}>
    ${onDelete ? html`<${Card} title=${pt("cardElsewhere")} span=${true}><${Info}>${pt("elsewhere")}</${Info}></${Card}>
    <${Card} title=${pt("cardDanger")} span=${true} cls="ap-danger"><div class="field-row"><button type="button" class="btn btn-danger btn-sm" onClick=${onDelete}>${pt("deleteAgent")}</button>
      <span class="note">${pt("deleteNote")}</span></div></${Card}>` : null}
  </div>`;
}
AgentFields.paneIds = true;

/**
 * M-4329: the org chart's "Reports to" (`reports_to`, #5058): any other agent of this fleet that is not already under
 * this one, or nobody. General is always a root, so its picker is off with a note; ticking the General box clears the
 * parent in the same save (agentPatch). A saved parent this fleet no longer has stays shown, so saving changes nothing.
 */
export function ReportsToCard({ m, id, label: L }) {
  const { f, set, ctx, name, inst } = m;
  const instances = (ctx.fleet && ctx.fleet.instances) || {};
  const general = isGeneralForm(name, f.general_topic, inst);
  const value = general ? "" : f.reports_to || "";
  const choices = reportsToChoices(instances, name);
  const options = [{ value: "", label: rt("none") },
    ...(value && !choices.includes(value) ? [{ value, label: rt("unknown", value) }] : []),
    ...choices.map((n) => ({ value: n, label: shortName(n, instances[n] || {}) }))];
  return html`<${Card} title=${rt("card")}>
    <div class="field">${L(rt("label"), "instance.reports_to", "ag-reports-to", rt("tip"))}
      <${Select} id=${id} value=${value} disabled=${general} onChange=${set("reports_to")} options=${options} />
      ${general ? html`<p class="note">${rt("generalNote")}</p>` : null}</div></${Card}>`;
}

export function AgentDialog({ name, inst, ctx, onClose }) {
  const m = useAgentForm({ name, inst, ctx });
  m.onChanged = () => onClose();
  return html`<${EditDialog} title=${ctx.shortName(name, inst)} subtitle=${tn("idLine", name)} onClose=${onClose} onStage=${() => m.stage(onClose)} ready=${m.ready} drawer=${true} impacts=${Object.keys(m.pending()).map((k) => `instance.${k}`)} schema=${m.schema}>
    <${AgentFields} m=${m} cat="basic" />
    <${AgentFields} m=${m} cat="runtime" />
    <${AgentFields} m=${m} cat="work" />
    <${Drawer} title=${pt("cat_channel")}><${AgentFields} m=${m} cat="channel" /></${Drawer}>
    <${Drawer} title=${pt("cat_adv")}><${AgentFields} m=${m} cat="adv" /></${Drawer}>
  </${EditDialog}>`;
}

// ── Connection (bot) ──

/** Rebind a connection: the provider proves the target first, the person confirms it, then the binding job runs. */
/**
 * `alive()` is the dialog's lease: once the dialog is gone, a verification that answers late asks nothing and writes
 * nothing (#1453 review). A write already sent is still followed to its end.
 */
async function rebind(connection, groupId, generalChannelId, say, alive) {
  const key = newKey("binding");
  const binding = { group_id: String(groupId).trim(), general_channel_id: String(generalChannelId || "").trim() || null };
  const base = `/api/settings/connections/${encodeURIComponent(connection)}/binding`;
  say({ text: tn("bindingVerifying") });
  let verified;
  try { verified = await api(`${base}/verify`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ ...binding, idempotency_key: key }) }); }
  catch { say({ error: tn("failed") }); return false; }
  if (!alive()) return false;
  if (!verified.ok) { say({ error: (verified.body && verified.body.error) || tn("bindingVerifyFailed") }); return false; }
  const probe = (verified.body && verified.body.probe) || {};
  const target = [probe.group_name || binding.group_id, probe.channel_name || probe.channel_id].filter(Boolean).join(" / ");
  const perms = [probe.can_view ? "view" : null, probe.can_send ? "send" : null, probe.can_manage_topics ? "topics" : null].filter(Boolean).join(", ");
  say({ text: tn("bindingVerified", `${target}${perms ? ` (${perms})` : ""}`) });
  if (!(await ask(tn("bindingConfirm", target || binding.group_id), { confirmLabel: tn("bindingApplyButton") }))) { if (alive()) say({ text: tn("bindingNotApplied") }); return false; }
  if (!alive()) return false;
  say({ text: tn("bindingApplying") });
  const applied = await confirmedWrite(`${base}/apply`, { method: "POST", key, label: tn("bindingLabel", connection),
    body: { verification_id: verified.body && verified.body.verification_id, idempotency_key: key } }).catch(() => ({ ok: false, body: { error: tn("failed") } }));
  if (!applied.ok && applied.status !== 409) { say({ error: (applied.body && applied.body.error) || tn("bindingApplyFailed") }); return false; }
  let result = applied.body || {};
  for (let n = 0; result.job_id && result.result === "applying" && n < 60; n++) {
    await new Promise((r) => setTimeout(r, 250));
    const status = await api(`${base}/apply/${encodeURIComponent(result.job_id)}`).catch(() => null);
    if (status && status.ok) result = status.body || result;
  }
  const labels = { applied: "bindingApplied", rolled_back: "bindingRolledBack", rollback_failed: "bindingRollbackFailed", applying: "stillApplying" };
  const ok = result.result === "applied";
  say(ok ? { text: tn(labels.applied) } : { error: tn(labels[result.result] || "bindingUnknown") });
  return ok;
}

/**
 * One connection, named by its id — never by its place in the list: a reload after another connection was added or
 * removed must not point this dialog (and a token typed into it) at a different connection (#1453 review). If the
 * connection is gone, the dialog closes and its draft goes with it.
 */
export function BotDialog({ id, ctx, onClose }) {
  const { fleet, schema } = ctx;
  const chs = channelsOf(fleet);
  const index = chs.findIndex((c, i) => channelId(c, i) === id);
  const ch = index >= 0 ? chs[index] : null;
  const type = (ch && ch.type) || "telegram";
  // The moment its connection is gone (this render), nothing started here may ask or write any more — not one frame
  // later, when the close below has run (#1453 review). Revocation is for good: every disappearance starts a new epoch,
  // and a flow belongs to the epoch it began in, so the same id coming back does not revive it.
  const epoch = useRef(0), present = useRef(!!ch);
  const latest = useRef(ctx);
  latest.current = ctx;
  if (present.current && !ch) epoch.current++;
  present.current = !!ch;
  useEffect(() => { if (!ch) onClose(); }, [!ch]);
  const previousAccess = useMemo(() => structuredClone((ch && ch.access) || { mode: "locked", allowed_users: [] }), []);
  const [mode, setMode] = useState(previousAccess.mode || "locked");
  const [users, setUsers] = useState([...(previousAccess.allowed_users || [])]);
  const [group, setGroup] = useState(ch && ch.group_id != null ? String(ch.group_id) : "");
  const [general, setGeneral] = useState(ch && ch.options && ch.options.general_channel_id != null ? String(ch.options.general_channel_id) : "");
  const [binding, setBinding] = useState(null);
  const [bindBusy, setBindBusy] = useState(false);
  const [token, setToken] = useState("");
  const [tokenNote, setTokenNote] = useState(null);
  // Replace token (#1519 P1): the field opens on Replace, and a token is staged only once the platform has named its bot.
  const [replacing, setReplacing] = useState(false);
  const [tokenId, setTokenId] = useState(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const status = (ctx.connections || []).find((c) => c && c.id === id) || {};
  const [emojis, setEmojis] = useState({ value: null, baseline: null });
  const lease = useLease("bot-dialog");
  const accessWarn = mode === "locked" && users.length === 0 ? "accessLockedEmpty" : "";
  // The token's revision (#1529 review): typing moves it, and a Verify for an older value is dropped when it lands.
  const tokenRev = useRef(0);
  const verifyToken = async () => {
    setTokenBusy(true);
    const mine = epoch.current, at = tokenRev.current;
    const identity = await verifyBotToken(type, token);
    if (!lease.current() || epoch.current !== mine) return;
    setTokenBusy(false);
    if (tokenRev.current === at) setTokenId(identity);
  };
  const stageToken = () => {
    if (!ch) return;
    if (!token) { setTokenNote({ error: tn("tokenRequired") }); return; }
    if (!tokenId || !tokenId.valid) { setTokenNote({ error: tn("wizardNeedVerify") }); return; }
    // The token goes into the staged change and nowhere else: not a label, not the URL, not storage.
    ctx.stage(`secret:${id}`, { label: tn("rotateToken", type), impact: schema.order[0], connectionSecret: { id, secret: token } });
    setToken(""); setTokenId(null); setReplacing(false);
    setTokenNote({ text: tn("tokenQueued") });
  };
  /** The connections with this dialog's edits, and which parts changed. */
  const pending = () => {
    const original = structuredClone(chs);
    const next = structuredClone(original);
    next[index] = { ...next[index], access: { ...(next[index].access || {}), mode, allowed_users: [...users] } };
    const accessChanged = !sameValue(next, original);
    const emojisChanged = !sameValue(emojis.value, emojis.baseline);
    if (emojisChanged) {
      const options = { ...(next[index].options || {}) };
      if (emojis.value) options.status_emojis = emojis.value; else delete options.status_emojis;
      next[index] = { ...next[index], options };
    }
    return { next, accessChanged, emojisChanged };
  };
  const pendingImpacts = () => {
    if (!ch) return [];
    const p = pending();
    return [...(p.accessChanged ? ["fleet.channels"] : []), ...(p.emojisChanged ? ["fleet.channel.options.status_emojis"] : [])];
  };
  const stage = () => {
    if (!ch) return;
    const { next, accessChanged, emojisChanged } = pending();
    if (accessChanged || emojisChanged) {
      ctx.stageChannels(`connections:${ch.id || chLabel(index)}`, next, {
        label: tn(accessChanged && emojisChanged ? "updateAccessEmojis" : accessChanged ? "updateAccess" : "updateEmojis", ch.id || chLabel(index)),
        impact: impactOf(schema, accessChanged ? "fleet.channels" : "fleet.channel.options.status_emojis"),
        // Confirmed at Apply, against this snapshot — not the live form, which may change again before then.
        confirms: accessChanged ? accessConfirmations(previousAccess, mode, users) : [],
      });
    }
    onClose();
  };
  const remove = async () => {
    if (!ch) return;
    const asked = epoch.current;
    if (!(await ask(tn("removeBot", `${type} (${chLabel(index)})`), { confirmLabel: tn("deleteBot"), danger: true }))) return;
    if (!lease.current() || !present.current || epoch.current !== asked) return;
    // The list as it is now (a reload may have changed it while the question was open): only this connection goes.
    const now = channelsOf(latest.current.fleet);
    if (!now.some((c, j) => channelId(c, j) === id)) return;
    const next = now.filter((c, j) => channelId(c, j) !== id);
    const res = await confirmedWrite("/api/settings/fleet/channels", { method: "PUT", body: next, label: tn("removeBotLabel", id) }).catch(() => ({ ok: false, body: {} }));
    if (!res.ok) { toast((res.body && res.body.error) || tn("failed"), false); return; }
    toast(tn("saved"));
    ctx.reload();
    if (lease.current()) onClose();
  };
  const L = (text, field, htmlFor) => html`<${Label} text=${text} schema=${schema} field=${field} htmlFor=${htmlFor} />`;
  if (!ch) return null;
  return html`<${EditDialog} title=${type === "telegram" ? "Telegram" : "Discord"} subtitle=${id} onClose=${onClose} onStage=${stage} impacts=${pendingImpacts()} schema=${schema}>
    <div class="grid2">
      <div class="field">${L(tn("accessMode"), "fleet.channel.access.mode", "bot-mode")}<${Select} id="bot-mode" value=${mode} onChange=${setMode} options=${ACCESS_MODES.map((value) => value === "pairing" ? { value, label: legacyPairingLabel() } : value)} />
        <${Feedback} warning=${accessWarn} /></div>
      <div class="field">${L(tn("allowedUsers"), "fleet.channel.access.allowed_users")}<${ChipList} items=${users} onChange=${setUsers} placeholder=${tn("userIdPlaceholder")} label=${tn("allowedUsers")} /></div>
    </div>
    <div class="field">${L(type === "discord" ? tn("guildIdField") : tn("groupIdField"), "fleet.channels", "bot-group")}
      <input id="bot-group" type="text" autocomplete="off" value=${group} onInput=${(e) => setGroup(e.target.value)} />
      <label for="bot-general">${type === "discord" ? tn("generalChannelId") : tn("forumTopicId")}</label>
      <input id="bot-general" type="text" autocomplete="off" value=${general} placeholder=${tn("optional")} onInput=${(e) => setGeneral(e.target.value)} />
      <p class="note">${tn("bindingHint")}</p>
      <div class="dlg-inline-actions"><button type="button" class="btn btn-sm" disabled=${bindBusy} onClick=${async () => {
        if (!group.trim()) { setBinding({ error: tn("groupRequired") }); return; }
        setBindBusy(true);
        const mine = epoch.current;
        const alive = () => lease.current() && present.current && epoch.current === mine;
        const ok = await rebind(id, group, general, (s) => { if (alive()) setBinding(s); }, alive);
        if (lease.current()) setBindBusy(false);
        if (ok) ctx.reload();
      }}>${tn("bindingButton")}</button>
      ${binding ? html`<span class=${`feedback${binding.error ? " error" : ""}`} role="status">${binding.error || binding.text}</span>` : null}</div>
    </div>
    <${Drawer} title=${tn("statusEmojis")}>
      <p class="note">${tn("statusEmojisChannel")} <${Impact} schema=${schema} field="fleet.channel.options.status_emojis" /></p>
      <${StatusEmojiEditor} own=${ch.options && ch.options.status_emojis} platform=${type} channel=${id}
        previewBody=${(map) => ({ channel_id: id, platform: type, channel_config: map })} onChange=${setEmojis} />
    </${Drawer}>
    <${Drawer} title=${tn("advancedSection")}>
      <div class="field"><span>${tn("tokenStatus")}</span>
        <div class="dlg-inline-actions"><span class="token-status">${status.token_present === false ? tn("tokenMissing")
          : status.identity && status.identity.username ? tn("tokenSetAs", botHandle(status.identity.username)) : tn("tokenSet")}</span>
          ${replacing ? null : html`<button type="button" class="btn btn-sm" onClick=${() => { setReplacing(true); setTokenNote(null); }}>${tn("tokenReplace")}</button>`}</div></div>
      ${replacing ? html`<${TokenField} id="bot-token" platform=${type} value=${token} identity=${tokenId} busy=${tokenBusy}
          onInput=${(v) => { tokenRev.current++; setToken(v); setTokenId(null); }} onVerify=${verifyToken} hint=${tn("tokenHint")} />
        <div class="dlg-inline-actions"><button type="button" class="btn btn-sm" disabled=${!tokenId || !tokenId.valid} onClick=${stageToken}>${tn("tokenButton")}</button>
          <button type="button" class="btn btn-sm btn-ghost" onClick=${() => { tokenRev.current++; setReplacing(false); setToken(""); setTokenId(null); }}>${tn("cancel")}</button></div>` : null}
      ${tokenNote ? html`<p class=${`feedback${tokenNote.error ? " error" : ""}`} role="status">${tokenNote.error || tokenNote.text}</p>` : null}
      <${TokenEnvNote} name=${ch.bot_token_env} />
      <div class="dlg-inline-actions"><button type="button" class="btn btn-sm danger" onClick=${remove}><${Icon} name="trash" size=${14} />${tn("deleteBot")}</button></div>
    </${Drawer}>
  </${EditDialog}>`;
}

/**
 * A new connection (#1519 P1): the bot token, checked with the platform, then the server-side plan — a free id and a
 * generated token env (shown under Advanced, read-only) — then the same write the setup wizard makes, without an agent:
 * one operation (the confirmation an admin may have to give, then Apply, which offers the restart a new connection
 * needs). Never a replacement: the server refuses an id or token env another connection holds.
 */
export function NewBotDialog({ ctx, onClose }) {
  const lease = useLease("new-bot");
  const [f, setF] = useState({ type: "discord", id: "", token: "", identity: null, guilds: [], group: "", general: "", admin: "" });
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // The form's revision (#1529 review): any change to the token, platform, id or group moves it; a Verify or a plan
  // that began before is dropped when it lands — never restoring an old token, naming it, or planning for it.
  const rev = useRef(0);
  // The fields keep what was typed (#2342: trimming the box would rewrite it, losing its undo); trimmed here.
  const body = (x) => ({ platform: x.type, connection_only: true, admin_user_id: x.admin.trim(), ...(x.id.trim() ? { channel_id: x.id.trim() } : {}),
    ...(x.group.trim() ? (x.type === "discord" ? { guild_id: x.group.trim() } : { group_id: x.group.trim() }) : {}),
    ...(x.type === "discord" && x.general.trim() ? { general_channel_id: x.general.trim() } : {}) });
  const planFor = async (x) => {
    if (adminUserIdError(x.type, x.admin.trim())) { setPlan(null); return null; }
    const at = rev.current;
    const res = await api("/api/settings/quickstart/plan", { method: "POST", body: JSON.stringify(body(x)) }).catch(() => ({ ok: false, body: {} }));
    if (!lease.current() || rev.current !== at) return null;
    if (!res.ok) { setErr((res.body && res.body.error) || tn("failed")); setPlan(null); return null; }
    setErr(""); setPlan(res.body); return res.body;
  };
  const verify = async () => {
    const at = rev.current, x = f;
    const live = () => lease.current() && rev.current === at;
    setBusy(true); setErr("");
    const identity = await verifyBotToken(x.type, x.token);
    if (!live()) { if (lease.current()) setBusy(false); return; }
    let guilds = [];
    if (identity.valid && x.type === "discord") {
      const g = await api("/api/settings/quickstart/probe", { method: "POST", body: JSON.stringify({ action: "guilds", token: x.token }) }).catch(() => null);
      if (!live()) { if (lease.current()) setBusy(false); return; }
      guilds = (g && g.body && g.body.guilds) || [];
    }
    // Onto the form as it is now (same revision, so the same token): never a copy of the form from before the await.
    setF((cur) => ({ ...cur, identity, guilds })); setBusy(false);
    if (identity.valid) await planFor({ ...x, identity, guilds });
  };
  const save = async () => {
    if (!f.identity || !f.identity.valid) { setErr(tn("wizardNeedVerify")); return; }
    const adminError = adminUserIdError(f.type, f.admin.trim());
    if (adminError) { setErr(adminError); return; }
    const x = f;
    setBusy(true);
    const p = await planFor(x);
    if (!p) { if (lease.current()) setBusy(false); return; }
    const handed = startOperation([{ label: tn("addBotLabel", p.channel_id), impact: newConnectionImpact(ctx.schema),
      request: { method: "POST", url: "/api/settings/quickstart/commit",
        body: { ...body(x), channel_id: p.channel_id, token_env: p.token_env, token_env_generated: true, token: x.token }, sensitive: true } }]);
    if (!handed) { setErr(tn("applyBusyLocal")); setBusy(false); return; }
    setF((x) => ({ ...x, token: "" }));
    onClose();
  };
  // A change of platform or id is another connection: what was verified and planned no longer applies. The server or
  // group does not change the id or the token's name, so the plan (and its name under Advanced) stays.
  const set = (k) => (v) => { rev.current++; setF((x) => ({ ...x, [k]: v, ...(k === "type" ? { identity: null, guilds: [], group: "", general: "", admin: "" } : {}) })); if (k !== "group" && k !== "general") setPlan(null); };
  return html`<${Dialog} title=${tn("newBot")} onClose=${onClose} busy=${busy}
    actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${onClose}>${tn("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy || !f.identity || !f.identity.valid} onClick=${save}>${tn("save")}</button>`}>
    <div class="form">
      <div class="field"><label for="nb-type">${tn("type")}</label><${Select} id="nb-type" value=${f.type} onChange=${set("type")} options=${CH_TYPES} /></div>
      <${TokenField} id="nb-token" platform=${f.type} value=${f.token} identity=${f.identity} busy=${busy}
        onInput=${(v) => { rev.current++; setF((x) => ({ ...x, token: v, identity: null, guilds: [] })); setPlan(null); }} onVerify=${verify} hint=${tn("newBotTokenHint")} />
      ${f.type === "discord"
        ? html`<${DiscordServerPicker} idPrefix="nb" token=${f.identity && f.identity.valid ? f.token : ""} bot=${f.identity && botHandle(f.identity.username)}
            invite=${f.identity && f.identity.invite} portal=${f.identity && f.identity.portal} guilds=${f.guilds} onGuilds=${(g) => setF((x) => ({ ...x, guilds: g }))}
            guild=${f.group} onGuild=${set("group")} channel=${f.general} onChannel=${set("general")} />`
        : html`<div class="field"><label for="nb-group">${tn("groupIdField")}</label>
            <input id="nb-group" type="text" value=${f.group} onInput=${(e) => set("group")(e.target.value)} /></div>`}
      <div class="field"><label for="nb-user">${tn("wizardAdminUser")}</label>
        <input id="nb-user" type="text" required=${true} inputmode="numeric" pattern=${adminUserIdPattern(f.type)} value=${f.admin} onInput=${(e) => set("admin")(e.target.value)} /></div>
      <${Drawer} title=${tn("advancedSection")}>
        <div class="field"><label for="nb-id">${tn("connectionIdOptional")}</label><input id="nb-id" type="text" placeholder=${plan ? plan.channel_id : f.type}
          value=${f.id} onInput=${(e) => set("id")(e.target.value)} onBlur=${() => { if (f.identity && f.identity.valid) planFor(f); }} /></div>
        <${TokenEnvNote} name=${plan && plan.token_env} />
      </${Drawer}>
      ${err ? html`<p class="feedback error" role="alert">${err}</p>` : null}
    </div></${Dialog}>`;
}

// ── ClassicBot room ──

/** the ClassicBot room's categories (it has no basic info, workspace or advanced settings of its own). */
export const CLASSIC_CATEGORIES = ["runtime", "channel"];

/** One room's form — shared by the Settings dialog (ClassicDialog) and the Details & settings page. */
export function useClassicForm({ room, ctx }) {
  const { fleet, classic, schema } = ctx;
  const cd = (classic && classic.defaults) || {}, fd = fleet.defaults || {};
  const inherited = {
    backend: cd.backend || fd.backend || "claude-code",
    auto_pause_after: cd.auto_pause_after ?? fd.auto_pause_after ?? 0, tool_progress: cd.tool_progress ?? fd.tool_progress ?? "off",
    reply_triggers: Boolean(cd.reply_triggers ?? fd.reply_triggers ?? schema.reply_triggers_default),
    reply_completion_guard: cd.reply_completion_guard ?? fd.reply_completion_guard ?? true,
  };
  const c = room;
  const state = (key, initial) => paneState.usePaneState ? paneState.usePaneState(ctx.formMemory, key, initial) : useState(initial);
  const [f, setF] = state("classic", () => ({
    backend: c.backend || inherited.backend, model: c.model || "",
    auto_pause_after: String(c.auto_pause_after ?? inherited.auto_pause_after), tool_progress: c.tool_progress ?? inherited.tool_progress,
    reply_completion_guard: c.reply_completion_guard ?? inherited.reply_completion_guard,
    reply_triggers: c.reply_triggers ?? inherited.reply_triggers,
    collab: !!c.collab, web_echo: classicWebEchoEffective(c, fleet), context_lines: String(c.context_lines ?? cd.context_lines ?? 5),
    inherit: { reply_triggers: !hasOwn(c, "reply_triggers"), auto_pause_after: !hasOwn(c, "auto_pause_after"), tool_progress: !hasOwn(c, "tool_progress"), reply_completion_guard: !hasOwn(c, "reply_completion_guard") },
  }));
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setInherit = (k) => (on) => setF((x) => ({ ...x, inherit: { ...x.inherit, [k]: on } }));
  const errors = { auto: f.inherit.auto_pause_after ? "" : nonNegative(f.auto_pause_after), context: nonNegativeInteger(f.context_lines) };
  const ready = !errors.auto && !errors.context;
  const runtime = ctx.classicRuntime(c.instanceName);
  const classicMode = fd.agent_mode ?? "mcp";
  const lease = useLease("classic-dialog");
  // M-2909: the room's own AI account for its CLI ("" = none: it follows the fleet default) — the agents' picker, saved
  // into the room's backend_options like any other room field (PATCH, the confirmation, a restart of its agent).
  const acctBackend = f.backend || inherited.backend;
  const ownOptions = c.backend_options && typeof c.backend_options === "object" && !Array.isArray(c.backend_options) ? c.backend_options : {};
  const savedAccount = (b) => (ownOptions[b] && ownOptions[b].credential_profile) || "";
  // Prism on #3691: one draft per CLI — the shown choice is the selected CLI's (its draft, else what is saved), and each
  // explicit choice goes only into its own CLI's options (a backend change alone moves no account between CLIs).
  const [acctDraft, setAcctDraft] = state("classic-account-drafts", {});
  const acct = Object.hasOwn(acctDraft, acctBackend) ? acctDraft[acctBackend] : savedAccount(acctBackend);
  const setAcct = (value) => setAcctDraft((d) => ({ ...d, [acctBackend]: value }));
  const accountPatch = () => {
    const edits = Object.entries(acctDraft).filter(([b, v]) => v !== savedAccount(b));
    if (!edits.length) return {};
    const next = { ...ownOptions };
    for (const [b, v] of edits) next[b] = { ...(ownOptions[b] || {}), credential_profile: v || null };
    return { backend_options: next };
  };
  const pending = () => changedFields({
      backend: f.backend, model: f.model.trim() || null,
      auto_pause_after: f.inherit.auto_pause_after ? null : Number(f.auto_pause_after),
      tool_progress: f.inherit.tool_progress ? null : f.tool_progress,
      reply_completion_guard: f.inherit.reply_completion_guard ? null : f.reply_completion_guard,
      reply_triggers: f.inherit.reply_triggers ? null : f.reply_triggers,
      collab: f.collab, context_lines: Number(f.context_lines), web_echo: f.web_echo,
    }, {
      backend: c.backend || inherited.backend, model: (c.model && c.model.trim()) || null,
      auto_pause_after: hasOwn(c, "auto_pause_after") ? c.auto_pause_after : null,
      tool_progress: hasOwn(c, "tool_progress") ? c.tool_progress : null,
      reply_completion_guard: hasOwn(c, "reply_completion_guard") ? c.reply_completion_guard : null,
      reply_triggers: hasOwn(c, "reply_triggers") ? c.reply_triggers : null,
      collab: !!c.collab, context_lines: c.context_lines ?? cd.context_lines ?? 5, web_echo: classicWebEchoEffective(c, fleet),
    });
  // The room's fields and its account (M-2909): one PATCH, as before.
  const pendingAll = () => ({ ...pending(), ...accountPatch() });
  const stage = async (done) => {
    if (!ready) return;
    const patch = pendingAll();
    if (!Object.keys(patch).length) { if (done) done(); return; }
    if (!lease.current()) return;
    ctx.stageClassic(c, patch);
    if (done) done();
  };
  // #2347 §10: what a room inherits, from where — ClassicBot defaults when they set it, else Agent defaults ("default"
  // when neither does) — with a link there.
  const roomInh = (k, kind, classicTarget, agentTarget) => {
    const own = hasOwn(cd, k);
    return { text: valueText(inherited[k], kind), builtin: !own && !hasOwn(fd, k),
      from: own ? { section: "chat", target: classicTarget, label: "changeInClassic" } : inAgentDefaults(agentTarget) };
  };
  const L = (text, field, id, tip) => html`<${Label} text=${text} schema=${schema} field=${field} htmlFor=${id} tip=${tip} />`;
  return { room, ctx, c, f, set, setInherit, errors, ready, runtime, classicMode, fd, inherited, roomInh, pending: pendingAll, stage, schema, L, acct, setAcct, acctBackend };
}

/** The fields of one category of a ClassicBot room: the dialog's fields, grouped, each with its ⓘ. */
export function ClassicFields({ m, cat, idPrefix = "" }) {
  const cd = m.ctx.classic?.defaults || {};
  const { c, f, set, setInherit, errors, classicMode, fd, inherited, roomInh, schema, L: originalLabel, acct, setAcct, acctBackend } = m;
  const fieldId = key => key == null ? key : `${idPrefix}${key}`;
  const L = (text, field, key, tip) => originalLabel(text, field, fieldId(key), tip);
  if (cat === "runtime") return html`<div class="ap-grid"><${Card} title=${pt("cardRuntime")} span=${true}><div class="grid2">
      <div class="field">${L(tn("backend"), "classic.backend", "cl-be", pt("tip_classicBackend"))}<${BackendSelect} id=${fieldId("cl-be")} value=${f.backend} onChange=${set("backend")} />
        ${!c.backend && f.backend === inherited.backend ? html`<${Inherited} ...${roomInh("backend", "backend", "#g-cbe", "#g-be")} />` : null}
        ${capsOf(acctBackend)?.namedAccounts ? html`<${AccountSelect} id=${fieldId("cl-account")} backend=${acctBackend} value=${acct} onChange=${setAcct} />` : null}</div>
      <div class="field">${L(tn("model"), "classic.model", "cl-model", pt("tip_classicModel"))}<${ModelSelect} id=${fieldId("cl-model")} value=${f.model} onChange=${set("model")}
        backend=${f.backend} instance=${c.instanceName} profile=${acct} inherit=${tn("inheritValue", ((f.backend === (cd.backend || fd.backend || "claude-code") && cd.model?.trim()) || (f.backend === (fd.backend || "claude-code") && fd.model?.trim())) || tn("modelCliDefault"))} /></div>
      <div class="field">${L(`${tn("autoPause")} (${tn("minutes")})`, "classic.auto_pause_after", "cl-auto", pt("tip_classicAutoPause"))}
        <${Override} inherit=${f.inherit.auto_pause_after} onInherit=${setInherit("auto_pause_after")} inherited=${roomInh("auto_pause_after", "minutes", "#classicbot", "#g-auto")}>
          <input id=${fieldId("cl-auto")} type="number" min="0" step="1" class=${errors.auto ? "invalid" : ""} disabled=${f.inherit.auto_pause_after}
            value=${f.inherit.auto_pause_after ? String(inherited.auto_pause_after) : f.auto_pause_after} onInput=${(e) => set("auto_pause_after")(e.target.value)} /></${Override}>
        <${Feedback} error=${errors.auto} /></div></div></${Card}></div>`;
  return html`<div class="ap-grid">
    <${Card} title=${pt("cardReplies")}>
      <div class="field">${L(tn("toolProgress"), "classic.tool_progress", "cl-tp", pt("tip_classicToolProgress"))}
        <${Override} inherit=${f.inherit.tool_progress} onInherit=${setInherit("tool_progress")} inherited=${roomInh("tool_progress", "tool_progress", "#g-ctp", "#g-tp")}>
          <${Select} id=${fieldId("cl-tp")} disabled=${f.inherit.tool_progress} value=${f.inherit.tool_progress ? inherited.tool_progress : f.tool_progress} onChange=${set("tool_progress")} options=${choiceOptions("tool_progress", TOOL_PROGRESS)} /></${Override}></div>
      <div class="field">${L(tn("replyCompletionGuard"), "classic.reply_completion_guard", undefined, pt("tip_classicReplyGuard"))}
        <${Override} inherit=${f.inherit.reply_completion_guard} onInherit=${setInherit("reply_completion_guard")} inherited=${roomInh("reply_completion_guard", "", "#g-creply", "#g-reply")}>
          <label class="check"><input aria-label=${tn("replyCompletionGuard")} type="checkbox" disabled=${f.inherit.reply_completion_guard} checked=${f.inherit.reply_completion_guard ? inherited.reply_completion_guard : f.reply_completion_guard}
            onChange=${(e) => set("reply_completion_guard")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></${Override}>
        <p class="note">${replyHint(f.backend, classicMode, fd.kiro_ui)}</p></div>
      <div class="field">${L(tn("replyTriggers"), "classic.reply_triggers", undefined, pt("tip_classicReplyTriggers"))}
        <${Override} inherit=${f.inherit.reply_triggers} onInherit=${setInherit("reply_triggers")} inherited=${roomInh("reply_triggers", "", "#g-creply-triggers", "#g-reply-triggers")}>
          <label class="check"><input aria-label=${tn("replyTriggers")} type="checkbox" disabled=${f.inherit.reply_triggers} checked=${f.inherit.reply_triggers ? inherited.reply_triggers : f.reply_triggers} onChange=${(e) => set("reply_triggers")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></${Override}><p class="note">${tn("replyTriggersHint")}</p></div>
    </${Card}>
    <${Card} title=${pt("cardCollab")}>
      <div class="field">${L(tn("collabMode"), "classic.collab", undefined, pt("tip_classicCollab"))}
        <label class="check"><input aria-label=${tn("collabMode")} type="checkbox" checked=${f.collab} onChange=${(e) => set("collab")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></div>
      <div class="field">${L(tn("webEcho"), "classic.web_echo", undefined, pt("tip_classicWebEcho"))}
        <label class="check"><input aria-label=${tn("webEcho")} type="checkbox" checked=${f.web_echo} onChange=${(e) => set("web_echo")(e.target.checked)} /><span>${pt("checkEnable")}</span></label></div>
      <div class="field">${L(tn("contextLines"), "classic.context_lines", "cl-ctx", pt("tip_classicContext"))}
        <input id=${fieldId("cl-ctx")} type="number" min="0" step="1" class=${errors.context ? "invalid" : ""} value=${f.context_lines} onInput=${(e) => set("context_lines")(e.target.value)} />
        <${Feedback} error=${errors.context} /></div>
    </${Card}></div>`;
}
ClassicFields.paneIds = true;

export function ClassicDialog({ room, ctx, onClose }) {
  const m = useClassicForm({ room, ctx });
  const { c, runtime } = m;
  return html`<${EditDialog} title=${c.name || c.instanceName} subtitle=${`${tn("idLine", c.instanceName)} · ${tn(`exec_${runtime.execution}`)}`} onClose=${onClose} onStage=${() => m.stage(onClose)} ready=${m.ready} impacts=${Object.keys(m.pending()).map((k) => `classic.${k}`)} schema=${m.schema}>
    <${ClassicFields} m=${m} cat="runtime" />
    <${ClassicFields} m=${m} cat="channel" />
    <${Drawer} title=${tn("advancedSection")}>
      <div class="dlg-inline-actions">
        ${runtime.status === "running" ? html`<button type="button" class="btn btn-sm" onClick=${() => { onClose(); ctx.pauseWake(c.instanceName, "pause"); }}>${tn("pause")}</button>` : null}
        ${runtime.status === "paused" ? html`<button type="button" class="btn btn-sm" onClick=${() => { onClose(); ctx.pauseWake(c.instanceName, "wake"); }}>${tn("wake")}</button>` : null}
      </div>
    </${Drawer}>
  </${EditDialog}>`;
}

export { worstImpact };
