import { HostMonitoringSettings } from "./settings-host-monitoring.js";
import { HostClockSettings } from "./settings-host-clock.js";
import { RequestContextSettings } from "./request-context-control.js";
import { SettingsBuildVersion } from "./settings-build-version.js";
// #1408 step 3: the Settings panel (/settings[/<section>]) — agents, connections, ClassicBot rooms, general defaults,
// the developer YAML. Behind the session gate (/ui/js/), loaded the first time it is opened.
//
// What it owns (§5):
// - The configuration it shows: read when it mounts (a person's navigation, so it counts as use, #1374), dropped when
//   it goes. Nothing recurring. A section change is the same panel and keeps everything.
// - The staged changes: data, kept across sections. Leaving the panel with any asks "Discard N pending changes?" (the
//   router's leave guard; the browser's own prompt for a reload or another site).
// - Not the Apply: confirming hands the staged changes to the app's runner (settings-apply.js) before the first write.
//   This panel renders that operation from the store, and finds it again when it mounts.
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { effortDefault } from "/assets/effort-shown.js";
import { t, lang, register } from "/assets/app-i18n.js";
import { hostText } from "/assets/setup-host-text.js";
import { appStore, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import { DevicePrefs, PanelHeader, PendingChanges, setTitle } from "/assets/app-shell.js";
import { navigate, navStore, setLeaveGuard } from "/assets/app-nav.js";
import { discardHeldPrefs, heldPrefsCount, holdPrefs, onHeldPrefs, savePrefsHeld } from "/assets/app-prefs.js";
import { chatPath, LEGACY_SETTINGS, sectionPath, settingsPath, SETTINGS_GROUPS, SETTINGS_SECTIONS } from "/assets/app-route.js";
import { goToSetting, goToTarget, searchSettings, settingLabel, takePendingSetting } from "./settings-registry.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { toast } from "/assets/ui-toast.js";
import { GroupMark, groupLabel, groupOf as navGroupOf, modelText, labelOf } from "/assets/instance-nav.js";
import "./settings-strings.js";
import "./settings-default-model-strings.js";
import "./settings-shared-strings.js";   // see settings-shared.js: the words Shared agent settings added, which an older settings-strings.js in an open tab lacks
import "./agent-page-strings.js";   // the confirmation text of the MCP proxy reply
import "./settings-restart-strings.js";   // S-92: the restart words for a fleet with no chat connection (a file of its own: an open tab may hold an old settings-strings.js)
import "./settings-public-session-strings.js";   // #3708: the public link's session limits (a file of its own: an open tab may hold the older string files)
import "./settings-access-strings.js";   // the words Access & security added (settings.webLoginQr…): an older settings-strings.js from a tab that visited Fleet first lacks them (#3061)
import { UpdatePillMark, UpdateSection } from "./settings-update.js";
import { ArchiveFilesSetting } from "./settings-archive-files.js";   // M-3281: the archived chat files' size limit
import { UploadLimitsSetting } from "./settings-upload-limits.js";   // M-4244: the web chat's upload limits
import { api, attach, confirmedWrite, newKey } from "./settings-confirm.js";
import { dismissOperation, operationActive, restartFleet, startOperation, takeLeftover } from "./settings-apply.js";
import {
  ACCESS_MODES, DASHBOARD_FEATURES, SEPARATE_FEATURE_KEYS, DEFAULT_SCHEMA, ownChoiceImpact, HANG_TIMEOUT_DEFAULT_MINUTES, TOOL_PROGRESS, TOOL_SETS, VISIBILITY_MODES, batchImpact,
  changedFields, channelId, channelsOf, chLabel, connectionState, dashboardDefault, effectiveSummary, fleetModel, fromYaml, fullModelRequests, groupAgents,
  hasOwn, impactOf, defaultsImpact, requestImpact, nonNegative, positive, replyGuardSupported, sameValue, shortName, STATUS_ORDER, toYaml,
  visibilityDefault, worstImpact,
} from "./settings-model.js";
import { stagedChangeCount } from "./settings-change-count.js";
import "./settings-filter-strings.js";
import {
  AgentDialog, BackendSelect, BotDialog, ChipList, ClassicDialog, DefaultMark, Feedback, Impact, InEffect, Inherited, Label,
  NewBotDialog, Override, Select, ask, impactText, inAgentDefaults, valueText,
} from "./settings-dialogs.js";
import { defaultIdentityRecord, runningDefaultIdentityTargets } from "./settings-default-model-scope.js";
import { InfoTip, SharedAgentSettings, sharedNotes } from "./settings-shared.js";
import { QuotaNoticeSettings, quotaNoticeText } from "./settings-quota-notice.js";
import { SetupWizard } from "./settings-wizard.js";
import { CreateInstanceDialog } from "./panel-fleet.js";
import { RuntimesPanel } from "./panel-runtimes.js";
import { NativeInstanceSettings } from "./native-instance-settings.js";
import { ModeBadge, askModeConfirm, isModeConfirm, modeConfirms } from "./adapter-mode.js";
import { askRoomCli, isRoomCliConfirm, roomCli, roomCliConfirms } from "./room-cli-confirm.js";
import { FirstRunCard, takeWizardRequest } from "./first-run.js";
import { SetupFinishCard } from "./setup-finish-card.js";
import { takeAgentRequest } from "./settings-request.js";
// #1604: This device — the preview opt-in (one path: the app's confirm, then preview.js) and the tour, from the chat.
import { setPreviewOptIn } from "./panel-chat.js";
import { ChatCopyPref } from "./settings-chat-copy.js";
import { startTour } from "./chat-tour.js";
import "/assets/chat-strings.js";
import { AppearanceSection } from "./settings-appearance.js";
import { GuestsCard } from "./settings-guests.js";
import { MuseDoorCard } from "./settings-muse-door.js";
import { OfficeSharesCard } from "./office-share-dialog.js";
import { LevelTitlesCard } from "./settings-level-titles.js";
import { PageSharesCard } from "./page-share-dialog.js";
import { syncStage, useDraft } from "./settings-draft.js";
import { WebAuthorityCard } from "./settings-web-authority.js";
import { OutsideCard } from "./settings-outside.js";
import { DevicesCard } from "./settings-devices.js";
import { AccessOverview, accessOverviewLabel } from "./settings-access-overview.js";
import { HubSection, hubSectionText } from "./settings-hub-section.js";
import { AgendConnectorsSection } from "./settings-agend-connectors.js";
import { NamedLinkTest, setTypedTunnelToken } from "./settings-named-test.js";
import { FixedPreviewAddress, bareHost, previewHostPlaceholder, previewPortOf } from "./settings-preview-address.js";
import { SignInList } from "./backend-signin.js";
import { AccountsView, defaultsBackendOptions } from "./accounts-view.js";   // #3212: SignInList stays exported for a page that still imports it
import { ProviderMark } from "./provider-marks.js";
import { CliProductMark, cliLabel } from "./cli-picker.js";
import { SettingsPageHead, SettingsTabs, SettingsTabPanel, useSettingsTabs, revealSettingsTarget, layoutText } from "./settings-layout.js";
import { AgentFilters, agentFilterText, agentRuntime, agentRuntimeOffline, agentStatus, filterAgentGroups } from "./settings-agent-filters.js";
import { useRuntimeCatalog } from "./runtime-catalog.js";
import { ShortcutsHelpRow } from "./settings-shortcuts.js";
import { GeneralLocation } from "./general-location.js";
import { SettingsConnector } from "./settings-connector.js";
import { ca } from "./contact-auth-strings.js";
import { discardQuery, discardWarning, worktreeChangesOf } from "./worktree-delete.js";
import { confirmStopAgent } from "./stop-agent.js";   // S-1552

// M-4386: the editor's refusal of a value it cannot read as fleet.yaml's loader does (its own words: an open tab may hold older string files).
// S-1553: beside the switch while no preview program runs (an older server doesn't say: the usual hint then).
register("settingsPreview", {
  en: { none: "This needs a preview program on the AgEnD computer, and none is running there now. While one runs, admins can open /preview to try the agent list with live status. Changes stay in that browser." },
  "zh-TW": { none: "這項功能需要 AgEnD 電腦上的預覽程式，目前沒有在執行。預覽程式執行時，管理員可以開啟 /preview 試用 Agent 清單，清單會顯示即時狀態，調整只保存在該瀏覽器。" },
});
register("settingsYamlEditor", {
  en: { unsupported: "The editor can't read {0} reliably. Put it in quotes, or change it directly in fleet.yaml." },
  "zh-TW": { unsupported: "編輯器無法準確讀取 {0}。請加上引號，或直接在 fleet.yaml 裡修改。" },
});
// Keep the new section label with its caller for tabs that cached older settings strings.
register("settings", {
  en: { sec_updates: "Updates" },
  "zh-TW": { sec_updates: "更新" },
});
register("accountSave", {
  en: { suffix: " · Account: {0}" },
  "zh-TW": { suffix: " · 帳號：{0}" },
});
const tn = (k, ...v) => k === "sec_notifications" ? quotaNoticeText().title : t(`settings.${k}`, ...v);
/**
 * M-2733: tool_progress in the words its segment says (settings.seg_*; the value saved is the word). Local, not
 * imported: an open tab may keep an older settings-dialogs.js, and a new named import would fail this lazily loaded
 * panel. A word with no translation shows as itself.
 */
const choiceOptions = (field, values) => values.map((v) => {
  const key = `settings.seg_${field}_${v}`, said = t(key);
  return { value: v, label: said === key ? v : said };
});
/** What a refused change says to a person: the server's code in words (the code itself only for one not listed). */
const APPLY_ERRORS = new Set(["unsupported_sensitive_effect", "confirmation_diff_too_large", "session_required", "admin_required", "settings_changed",
  "request_no_longer_current", "too_many_pending_changes", "fleet_unavailable", "invalid_settings_effect", "settings_confirmation_unavailable", "failed",
  "uncommitted_changes", "worktree_in_use", "agent_process_running"]);   // M-4350: worded in worktree-delete.js, which registers them beside its other delete lines
// #2726: a code or words of the setup host (the wizard's commit) in the page's language; anything else as it came.
// M-4386: a long ID the server cannot keep is said in the server's own sentence, which names the ID and the fix.
export const applyErrorText = (code, message) => (code === "unsupported_sensitive_identity" && typeof message === "string" && message ? message
  : code === "windows_delete_fixed_link_required" ? t("chat.deleteWindowsFixedLink")
  : APPLY_ERRORS.has(code) ? tn(`applyError_${code}`) : tn("applyErrorOther", hostText(String(code), lang())));
const ICONS = { preferences: "user", look: "palette", agents: "bot", notifications: "bell", runtimes: "view", accounts: "idcard", connectors: "link", "agent-defaults": "sliders", chat: "chat", "web-dashboard": "globe", access: "key", hub: "plug", updates: "download", advanced: "code" };

/** GET under the panel's lease → { ok, status, body }. */
async function read(lease, path) {
  let r;
  // Leaving Settings mid-load aborts the lease's fetch: the callers check lease.current() and stop, so that is no error.
  try { r = await lease.fetch(path); } catch (err) { if (!lease.current()) return { ok: false, status: 0, body: null }; throw err; }
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  return { ok: r.ok, status: r.status, body };
}

let loads = 0;
/**
 * Everything the panel shows. Returns null if the lease ended meanwhile. M-5374: in two rounds, never one request after another: on a
 * busy host each answer can take seconds, and eight in a row added up. The second round is what only the schema can say to ask for.
 * A config that can't be read is said at once, whatever the other answers do. A read that fails on the way rejects (the caller says so).
 */
export async function loadAll(lease) {
  const out = { schema: DEFAULT_SCHEMA };
  // fleet/raw: forms edit the user-authored config, not defaults-expanded runtime values.
  const config = read(lease, "/api/settings/fleet/raw");
  const others = Promise.all([read(lease, "/api/settings/schema"), read(lease, "/api/settings/classic"), read(lease, "/api/settings/connections"), loadLive(lease)]);
  others.catch(() => {});                                    // heard below; without the config nobody waits for them
  const fleet = await config;
  if (!lease.current()) return null;
  if (!fleet.ok) return { error: true };
  const [schema, classic, connections, live] = await others;
  if (!lease.current()) return null;
  if (schema.ok && schema.body) out.schema = schema.body;
  out.fleet = fleet.body || {};
  out.classic = classic.body || {};
  out.connections = connections.ok && Array.isArray(connections.body) ? connections.body : [];
  const [alerts, secrets] = await Promise.all([
    out.schema?.host_alert_defaults ? read(lease, "/api/settings/fleet/host-alerts") : null,
    // Only where the fleet offers them (the schema says so): otherwise the route is a 404 and there is nothing to show.
    out.schema && out.schema.provider_secrets === false ? { ok: false } : read(lease, "/api/settings/provider-secrets")]);
  if (!lease.current() || !live) return null;
  if (alerts) out.hostAlerts = alerts.ok ? alerts.body : null;
  out.providerOk = secrets.ok;
  out.providerSecrets = secrets.ok && Array.isArray(secrets.body) ? secrets.body : [];
  return { ...out, ...live, loadedAt: ++loads };
}
async function loadLive(lease) {
  // /api/fleet carries live state for ClassicBot rooms; the profiles are the fallback for one not listed there yet.
  const [f, pr] = await Promise.all([read(lease, "/api/fleet"), read(lease, "/api/profiles")]);
  if (!lease.current()) return null;
  const live = {}, classicLive = {};
  if (f.ok && f.body && Array.isArray(f.body.instances)) for (const i of f.body.instances) {
    live[i.name] = { display_name: i.display_name || i.classicName, status: i.status, state: i.state, backend: i.backend, model: i.model, model_display: modelText(i, i.model_display), effort: i.effort, effort_supported: i.effort_supported, effort_observed: i.effort_observed, runtime:i.runtime, capabilities:i.capabilities, machine_id:i.machine_id, machine_name:i.machine_name, machine_status:i.machine_status, connectors_only:i.connectors_only || null };
    if (i.classic) classicLive[i.name] = { status: i.status, state: i.state };
  }
  const classicStatus = {};
  if (pr.ok && Array.isArray(pr.body)) for (const r of pr.body) classicStatus[r.instance_name] = r.status;
  return { live, classicLive, classicStatus, fleetUp: f.ok, version: (f.ok && f.body && f.body.version) || "", build: f.ok && f.body ? f.body.build : null };
}

export function SettingsPanel({ route, navKey }) {
  // #2347: an old section name (a route made before the regrouping) is its new section.
  const moved = Object.prototype.hasOwnProperty.call(LEGACY_SETTINGS, route.section) ? LEGACY_SETTINGS[route.section].split("#")[0] : null;
  const section = SETTINGS_SECTIONS.includes(route.section) ? route.section : moved || "agents";
  const mount = useLease("settings");                 // the panel's life on screen: its data, its guard
  const [data, setData] = useState(null);
  const [staged, setStaged] = useState(() => new Map());
  const stagedRef = useRef(staged);
  stagedRef.current = staged;
  const [dialog, setDialog] = useState(null);         // { kind, ...props, key: navKey }
  // M-3814: a section's open tab for this navigation, kept across the reload that remounts it after a save (its key
  // moves with loadedAt): saving on Access → Sharing no longer drops back to Overview a moment later.
  const tabMemory = useRef({ navKey: null, tabs: {} });
  if (tabMemory.current.navKey !== navKey) tabMemory.current = { navKey, tabs: {} };
  const [search, setSearch] = useState("");
  // #2347: each section's draft while it is edited (settings-draft.js), and the epoch that remounts the sections when
  // the drafts go: a Save that went through whole, or Discard. A Save that failed keeps them (what did not land is staged
  // again, and the form still shows it).
  const drafts = useRef(new Map());
  const [draftEpoch, setDraftEpoch] = useState(0);
  // A staged change's onResult hears how its Save settled: "applied", "waiting" (for a fleet admin's OK) or "failed".
  const results = useRef(new Map());
  // The drafts as they were when a Save began. #2367 review: the form stays editable while it runs, so a Save that went
  // through drops only the drafts it saved — one edited since (in any section) stays, and stays staged.
  const submitted = useRef(null);
  // The staged changes as they were when that Save began (what comes back after a failure is them, whole: a section's
  // draft and onResult included), and how a Save went for a change whose section was shown again since (#2367 review:
  // a failed Save reloads, so the section that staged it is a new one by the time it could be told).
  const submittedStaged = useRef(new Map());
  const outcomes = useRef(new Map());
  // #2367 r3: how the last Save went for each change it carried ("applied" / "failed"), until its configuration is read
  // back: a change staged against both ends of a Save (`afterSave: { applied, failed }`) becomes the one that came true.
  const settledAs = useRef(new Map());
  const resolveAfterSave = (key, change) => {
    if (!change || !change.afterSave) return change;
    const v = change.afterSave[settledAs.current.get(key) === "applied" ? "applied" : "failed"];
    return v ? { ...v, stageKey: key } : null;
  };
  const dropDrafts = (saved = null) => {
    drafts.current = saved ? new Map([...drafts.current].filter(([k, v]) => !saved.has(k) || !sameValue(v, saved.get(k)))) : new Map();
    setDraftEpoch((n) => n + 1);
  };
  const { settingsOp: op, pendingChanges } = useStore(appStore);
  const gen = useRef(0);
  const shown = useRef(false);                        // the settings are on screen (not the wait, not the error)

  useEffect(() => { setTitle(`${tn("title")} · ${tn(`sec_${section}`)}`); }, [section, navKey]);

  const reload = async () => {
    const mine = ++gen.current;
    let next;
    try { next = await loadAll(mount); } catch (err) {
      // A connection that dropped: nothing shown yet, so the error with Retry, never a wait without end. Later the page stays, and whoever asked hears it.
      if (mine !== gen.current || !mount.current()) return;
      if (shown.current) throw err;
      next = { error: true };
    }
    if (!next || mine !== gen.current || !mount.current()) return;
    shown.current = !next.error;
    setData(next);
  };
  const reloadLive = async () => {
    const mine = gen.current;
    const live = await loadLive(mount);
    if (!live || mine !== gen.current || !mount.current()) return;
    setData((d) => (d && !d.error ? { ...d, ...live } : d));
  };

  // #2347: the "You" group — a preference chosen here (Preferences, Look) is shown at once and saved by the bar's
  // Save with everything else: held in app-prefs while Settings is open, and staged here as one change.
  const syncHeld = (n) => (n ? stage(YOU_PREFS, { label: tn("youPrefs"), impact: ownChoiceImpact(data && data.schema), count: n,
    local: { commit: savePrefsHeld, revert: discardHeldPrefs } }, true) : unstage(YOU_PREFS));
  useEffect(() => { const release = holdPrefs(); syncHeld(heldPrefsCount()); const off = onHeldPrefs(syncHeld); return () => { off(); release(); }; }, []);

  // Mount: the data; requests still waiting for an admin from before a reload; the leave guard; the browser's prompt.
  useEffect(() => {
    reload();
    attach();
    // Leaving with staged changes asks in the app's dialog; the navigation waits, and goes on (past the guard) on a yes.
    let asking = false;
    mount.hold(setLeaveGuard((to, path) => {
      const n = stagedChangeCount(stagedRef.current);
      if (!n || (to && to.panel === "settings")) return true;
      if (!asking) {
        asking = true;
        ask(tn("discardOnLeave", n), { confirmLabel: tn("discard"), danger: true }).then((yes) => {
          asking = false;
          if (!yes || !mount.current()) return;
          dropSecrets(stagedRef.current);
          revertLocal(stagedRef.current);
          stagedRef.current = new Map();
          navigate(path, { force: true });
        });
      }
      return false;
    }));
    mount.on(window, "beforeunload", (e) => { if (stagedRef.current.size) { e.preventDefault(); e.returnValue = ""; } });
    // #2380 review: a reload or a closed tab confirmed past that question keeps nothing unsaved — this person's and this
    // device's own choices are put back before the page goes (a device switch is in this browser's storage at once).
    mount.on(window, "pagehide", () => {
      if (![...stagedRef.current.values()].some((c) => c.local)) return;
      revertLocal(stagedRef.current);
      stagedRef.current = new Map([...stagedRef.current].filter(([, c]) => !c.local));
      setStaged((s) => new Map([...s].filter(([, c]) => !c.local)));
    });
  }, [mount]);

  // Changes a failed Apply did not land come back to be staged again (secrets excepted: they are entered again).
  useEffect(() => {
    if (!op || !op.leftover || !op.leftover.length) return;
    const back = takeLeftover();
    if (!back.length) return;
    setStaged((s) => {
      const m = new Map(s);
      // #2367 review: a change staged for the same thing since that Save began is the newer word (its draft and
      // request carry everything still unsaved): it stays, and the failed one is not put back over it.
      for (const c of back) {
        const k = c.stageKey || newKey("left");
        if (!m.has(k)) m.set(k, { ...(submittedStaged.current.get(k) || {}), ...c, stageKey: k });
      }
      return m;
    });
  }, [op && op.leftover]);

  // An Apply that finished, or a confirmed request that applied, changed the configuration: read it again.
  const lastPhase = useRef(op ? op.phase : null);
  useEffect(() => {
    const phase = op ? op.phase : null;
    if (lastPhase.current !== phase && (phase === "done" || phase === "failed")) {
      settle(op);
      settledAs.current = new Map(op.steps.filter((s) => s.stageKey).map((s) => [s.stageKey, s.status === "done" ? "applied" : "failed"]));
      setStaged((s) => {
        if (![...s.values()].some((c) => c.afterSave)) return s;
        const m = new Map();
        for (const [k, c] of s) { const r = resolveAfterSave(k, c); if (r) m.set(k, r); }
        return m;
      });
      if (phase !== "done") settledAs.current = new Map();
      // After a Save that went through, its drafts go once the configuration it wrote is read back — not before: a
      // section shown on the old configuration would take an edit back to the old value for no edit at all.
      const saved = phase === "done" ? submitted.current : null;
      if (!saved) submitted.current = null;
      reload().finally(() => { if (saved && submitted.current === saved) { dropDrafts(saved); submitted.current = null; settledAs.current = new Map(); } });
    }
    lastPhase.current = phase;
  }, [op && op.phase]);
  // A saved change that waits for a fleet admin's OK is told so while it waits (its section says it is not saved yet).
  const waitingNow = op ? op.steps.filter((s) => s.status === "waiting" && s.stageKey).map((s) => s.stageKey).join(",") : "";
  useEffect(() => {
    for (const k of waitingNow ? waitingNow.split(",") : []) {
      const fn = results.current.get(k);
      try { if (fn) fn({ status: "waiting", error: null }); } catch { /* a section's own handler: never the Save's */ }
    }
  }, [waitingNow]);
  const applied = (pendingChanges || []).filter((p) => p.state === "applied").map((p) => p.id).join(",");
  useEffect(() => { if (applied) reload(); }, [applied]);

  const stage = (key, change, quiet = false) => {
    // A change staged against both ends of a Save that has settled since is the end that came true (none: nothing left).
    if (change && change.afterSave && settledAs.current.size) {
      change = resolveAfterSave(key, change);
      if (!change) { unstage(key); return false; }
    }
    // #2347: the editor's edit and a form's change to the same settings never wait together (the controls of each are
    // off while the other is unsaved; this is the last word for a way in that is not).
    const now = stagedRef.current;
    if (isYamlKey(key) ? formsStaged(now) : writesModel(change) && yamlStaged(now)) {
      toast(tn(isYamlKey(key) ? "devFormsUnsaved" : "yamlUnsaved"), false);
      return false;
    }
    setStaged((s) => {
      const m = new Map(s);
      const prev = m.get(key);
      // Two edits of the same object before Apply: one change, the later values on top of the earlier ones.
      if (prev && prev.request && change.request && prev.request.method === "PATCH" && change.request.method === "PATCH") {
        // `cli` is what the room is saved with: the first edit knows it.
        change = { ...change, ...(prev.cli ? { cli: prev.cli } : {}), request: { ...change.request, body: { ...prev.request.body, ...change.request.body } } };
      }
      m.set(key, { ...change, stageKey: key });
      return m;
    });
    if (!quiet) toast(tn("queued", change.label));
    // A section shown again after its Save failed (or still waits) hears how it went as it stages its change again.
    if (typeof change.onResult === "function" && outcomes.current.has(key)) {
      const outcome = outcomes.current.get(key);
      outcomes.current.delete(key);
      try { change.onResult(outcome); } catch { /* a section's own handler: never the Save's */ }
    }
    return true;
  };
  const unstage = (key) => setStaged((s) => { if (!s.has(key)) return s; const m = new Map(s); m.delete(key); return m; });
  const discard = () => { dropSecrets(staged); revertLocal(staged); setStaged(new Map()); outcomes.current = new Map(); dropDrafts(); reload(); };
  /** Tell each saved change's section how its Save settled (#2347: the onResult in the change it staged). */
  const settle = (o) => {
    for (const step of (o && o.steps) || []) {
      const fn = step.stageKey && results.current.get(step.stageKey);
      if (!fn) continue;
      const status = step.status === "done" ? "applied" : step.status === "waiting" ? "waiting" : "failed";
      if (status !== "applied") outcomes.current.set(step.stageKey, { status, error: step.error || null });
      try { fn({ status, error: step.error || null }); } catch { /* a section's own handler: never the Save's */ }
    }
    results.current = new Map();
  };

  const applying = useRef(false);
  const apply = async () => {
    if (applying.current || operationActive() || !staged.size) return;
    if ([...stagedRef.current.values()].some((c) => c.invalid)) return;    // #2347: Save waits for every field to be valid
    // Every confirmation before the first write: a cancelled one must not leave earlier changes applied and later
    // ones pending (a surprising partial apply).
    applying.current = true;
    let confirmedRestartTargets = [];
    const confirmedDefaultRequests = new Map();
    // Every question the staged changes owe that this Save hasn't had a yes to, as they are now. False: a no, or the panel
    // went while a question was open (it asks nothing more, and says nothing).
    const agreed = new Set();
    const confirmStaged = async () => {
      for (;;) {
        const next = [...stagedRef.current.values()].flatMap((c) => [...(c.confirms || []), ...roomCliConfirms(c)].map((k) => ({ k, id: JSON.stringify([c.stageKey, k]) }))).find((q) => !agreed.has(q.id));
        if (!next) return true;
        const { k } = next;
        const yes = isRoomCliConfirm(k) ? await askRoomCli(k) : isModeConfirm(k) ? await askModeConfirm(k) : await ask(k.includes(".") ? t(k) : tn(k));
        if (!mount.current()) return false;
        if (!yes) { toast(tn("accessChangeCancelled"), false); return false; }
        agreed.add(next.id);
      }
    };
    try {
      if ([...stagedRef.current.values()].some(c => c.sharedDefaults === "restart")) {
        const shown = new Map([...stagedRef.current.values()].filter(c => c.sharedDefaults === "restart")
          .flatMap(c => c.sharedDefaultsTargets || []).map(target => [target.name, target]));
        confirmedRestartTargets = [...shown.values()];
        for (const c of stagedRef.current.values()) if (c.sharedDefaults === "restart") confirmedDefaultRequests.set(c.stageKey, structuredClone(c.request));
        const names = confirmedRestartTargets.map(({ name, label }) => name === label ? label : tn("defaultIdentityNamedTarget", label, name)).join("\n");
        if (!(await ask(tn(confirmedRestartTargets.length === 1 ? "defaultIdentityRestartConfirmOne" : "defaultIdentityRestartConfirm", confirmedRestartTargets.length, names),
          { title: tn("defaultIdentityWhen"), confirmLabel: tn("defaultIdentityRestartButton"), danger: true }))) return;
        if (!mount.current()) return;
      }
      if (!(await confirmStaged())) return;
    } finally { applying.current = false; }
    if (!mount.current() || operationActive()) return;
    // #2347: this person's and this device's own choices are saved here, first (no apply job: nothing in fleet.yaml).
    const locals = [...stagedRef.current.values()].filter((c) => c.local);
    if (locals.length) {
      let failed = false;
      for (const c of locals) { try { await c.local.commit(); } catch { failed = true; } }
      if (!mount.current()) return;
      setStaged((s) => { const m = new Map(s); for (const c of locals) m.delete(c.stageKey); return m; });
      stagedRef.current = new Map([...stagedRef.current].filter(([, c]) => !c.local));
      // #2380 review: a refusal is said whatever else this Save carries (the host's values are back on the page).
      if (failed) toast(tn("youSaveFailed"), false);
      if (!stagedRef.current.size) { if (!failed) toast(tn("youSaved")); setDraftEpoch((n) => n + 1); return; }
      // The page stayed usable while those were saved: a change made meanwhile is asked about too, before it is sent.
      if (applying.current) return;
      applying.current = true;
      try { if (!(await confirmStaged())) return; } finally { applying.current = false; }
      if (operationActive()) return;
    }
    const list = [...stagedRef.current.values()].map(({ label, impact, request, connectionSecret, stageKey, key, sharedDefaults, notes }) => ({ label, impact, request, connectionSecret, stageKey, key, sharedDefaults, notes,
      sharedDefaultsTargets: sharedDefaults === "restart" ? confirmedRestartTargets : [],
      ...(sharedDefaults === "restart" && confirmedDefaultRequests.has(stageKey) ? { request: confirmedDefaultRequests.get(stageKey) } : {}) }));
    const handlers = new Map([...stagedRef.current.values()].filter((c) => typeof c.onResult === "function").map((c) => [c.stageKey, c.onResult]));
    if (startOperation(list)) {
      results.current = handlers; submitted.current = new Map(drafts.current); submittedStaged.current = new Map(stagedRef.current);
      outcomes.current = new Map(); setStaged(new Map());
    }
  };

  // #2347: sections read `staged` (each change as staged, its extra fields kept: Guests carries its whole draft) and
  // `drafts` to come back to their edits; `draftEpoch` moves on Discard and after a Save to start them from what is saved.
  const ctx = data && !data.error ? makeCtx(data, setData, stage, unstage, reload, reloadLive, () => mount.current(),
    { drafts: drafts.current, draftEpoch, staged, savingDrafts: () => submitted.current, tabMemory: tabMemory.current,
      savingStaged: () => (submitted.current || operationActive() ? submittedStaged.current : null) }) : null;
  // #1519 P7: "Connect a chat app" on the first-run card elsewhere came here for the wizard: it opens once the data is in.
  // #2347: it writes a connection and an agent at once — not while a fleet.yaml edit waits to be saved.
  const openWizard = () => { if (yamlStaged(stagedRef.current)) toast(tn("yamlUnsaved"), false); else setDialog({ kind: "wizard", key: navKey }); };
  useEffect(() => { if (ctx && takeWizardRequest()) openWizard(); }, [!!ctx, navKey]);
  // #1523 N2: "Edit in Settings" on an instance's Details: that agent's dialog, once the data is in — only an agent this
  // configuration has (own key), with Settings' own staged Apply and confirmations.
  useEffect(() => {
    if (!ctx) return;
    const want = takeAgentRequest();
    if (!want) return;
    if (yamlStaged(stagedRef.current)) { toast(tn("yamlUnsaved"), false); return; }      // #2347: the editor's edit waits
    const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
    if (want.kind === "classic") {
      // A ClassicBot room: its own dialog (ClassicDialog), found by its instance among this config's rooms.
      const rooms = (ctx.classic && ctx.classic.channels) || {};
      const key = Object.keys(rooms).find((k) => own(rooms, k) && rooms[k] && rooms[k].instanceName === want.name);
      if (key) setDialog({ kind: "classic", room: { key, ...rooms[key] }, key: navKey });
      return;
    }
    const insts = (ctx.fleet && ctx.fleet.instances) || {};
    if (own(insts, want.name)) setDialog({ kind: "agent", name: want.name, inst: insts[want.name], key: navKey });
  }, [!!ctx, navKey]);
  // #1604: This device needs no configuration: shown at once, whatever the configuration read does.
  // #2347: drawn again from what is in force after a Discard or a Save (draftEpoch), like every section.
  const toDialog = (d) => setDialog({ ...d, key: navKey });
  const you = { key: `you:${draftEpoch}`, stage, unstage, staged, schema: data && data.schema };
  const formKey = data && !data.error ? `${data.loadedAt}:${draftEpoch}` : "";
  // AGEND-288: AI accounts and provider API keys are host credentials, not an agent's own settings: their own section. A tab whose shell is from before
  // that section (its app-route.js has no "accounts") keeps them under Agents, as before.
  const accountsCard = () => html`<section class="card s-ai-accounts"><div class="s-disclosure-body s-auth-body">
        <${SetupFinishCard} />
        <div class="s-auth-scope"><${Icon} name="view" size=${18} /><div><strong>${layoutText("aiHostScope")}</strong><p>${layoutText("aiAccountsHint")}</p><a href=${settingsPath("runtimes")}>${layoutText("aiWindowsLink")}<span aria-hidden="true">→</span></a></div></div>
        <${AccountsView} instances=${ctx.fleet.instances || {}} stageAgent=${ctx.stageAgent}
          rooms=${(ctx.classic && ctx.classic.channels) || {}} stageClassic=${ctx.stageClassic}
          openAgent=${(name) => { const insts = ctx.fleet.instances || {}; if (Object.hasOwn(insts, name)) toDialog({ kind: "agent", name, inst: insts[name] }); }}
          openRoom=${(key) => { const rooms = (ctx.classic && ctx.classic.channels) || {}; if (Object.hasOwn(rooms, key) && rooms[key]) toDialog({ kind: "classic", room: { key, ...rooms[key] } }); }}
          stageDefault=${(backend, profile) => {
            // One change for every CLI's fleet default, carrying the whole map (the write replaces it whole).
            const opts = defaultsBackendOptions((ctx.fleet.defaults || {}).backend_options, stagedRef.current.get("defaults:account")?.request?.body?.backend_options, backend, profile);
            if (!opts) { ctx.unstage("defaults:account"); return; }
            ctx.stage("defaults:account", { label: tn("updateDefaults"), count: 1, impact: defaultsImpact(ctx.schema, "backend_options"),
              request: { method: "PUT", url: "/api/settings/fleet/defaults", body: { backend_options: opts } } });
          }} />${ctx.providerOk ? html`<${ProviderKeys} ctx=${ctx} />` : html`<section class="s-auth-section s-api-unavailable"><header class="s-auth-section-head"><div><h3>${layoutText("apiKeysTitle")}</h3><p>${layoutText("apiKeysHint")}</p></div><span class="s-auth-state">${layoutText("apiKeysUnavailableState")}</span></header><p class="note">${layoutText("apiKeysUnavailable")}</p></section>`}
      </div></section>`;
  // #2347 regrouping: each card where the person looks for it (the IA in #2347 §3); a form split across sections (the
  // defaults, Web) is one form with one draft, shown a part at a time.
  const sectionBody = section === "preferences" ? html`<${DeviceSection} key=${you.key} />`
    : section === "look" ? html`<${AppearanceSection} ...${you} part="look" />`
    : section === "runtimes" ? html`<${RuntimesPanel} navKey=${navKey} />`
    : !data ? html`<${Skeleton} lines=${6} say=${true} />`
    : data.error ? html`<${ErrorState} message=${tn("configLoadFailed")} onRetry=${reload} />`
    : section === "agents" ? html`<${YamlLock} staged=${staged}><${Agents} ctx=${ctx} search=${search} clearSearch=${() => setSearch("")} openDialog=${toDialog} /></${YamlLock}>${SETTINGS_SECTIONS.includes("accounts") ? html`<p class="note s-agents-accounts-link">${layoutText("agentsAccountsNote")} <a href=${settingsPath("accounts")}>${layoutText("agentsAccountsLink")}<span aria-hidden="true">→</span></a></p>` : accountsCard()}`
    : section === "accounts" ? accountsCard()
    : section === "connectors" ? html`<${AgendConnectorsSection} />`
    : section === "agent-defaults" ? html`<${GeneralLocation} /><${YamlLock} staged=${staged}><${General} key=${formKey} ctx=${ctx} part="fleet" />${!SETTINGS_SECTIONS.includes("notifications") ? html`<${QuotaNoticeSettings} key=${`quota:${formKey}`} ctx=${ctx} />` : null}</${YamlLock}>`
    : section === "notifications" ? html`<${YamlLock} staged=${staged}><${HostMonitoringSettings} key=${`monitoring:${formKey}`} ctx=${ctx} /><${QuotaNoticeSettings} key=${formKey} ctx=${ctx} /></${YamlLock}><${HostClockSettings} ctx=${ctx} />`
    : section === "chat" ? html`<${SettingsConnector} /><${YamlLock} staged=${staged}><${Bots} ctx=${ctx} search=${search} clearSearch=${() => setSearch("")} openDialog=${toDialog} /></${YamlLock}>
        <${WebSection} key=${formKey} ctx=${ctx} staged=${staged} part="chat" />
        <div id="classicbot" class="s-anchor s-classic-area"><section class="card s-chat-classic"><h2 class="s-ap-group">ClassicBot</h2><${Classic} ctx=${ctx} search=${search} clearSearch=${() => setSearch("")} openDialog=${toDialog} /></section>
          <details class="s-ui-disclosure s-classic-defaults"><summary>${layoutText("classicDefaults")}</summary><div class="s-disclosure-body"><${General} key=${formKey} ctx=${ctx} part="classic" /></div></details></div>`
    : section === "web-dashboard" ? html`<${WebSection} key=${formKey} ctx=${ctx} staged=${staged} part="dashboard" /><${AppearanceSection} ...${you} part="dashboard" />`
    : section === "access" ? html`<${RequestContextSettings} /><${WebSection} key=${formKey} ctx=${ctx} staged=${staged} part="access" />`
    // alpha.6 feedback (#2): the Hub cards have their own section (they were under Access & security, unfound by search).
    : section === "hub" ? html`<${HubSection} hubHost=${!!ctx.fleet.hub?.hubId} hubOrigin=${ctx.fleet.hub?.webOrigin} />`
    // M-5725: AgEnD update controls have their own top-level section (fallback in Advanced only for skew-cached app-route.js).
    : section === "updates" ? html`<${UpdateSection} />`
    : html`${!SETTINGS_SECTIONS.includes("updates") ? html`<${UpdateSection} />` : null}<${AdvancedSettings} ctx=${ctx} staged=${staged} formKey=${formKey} draftEpoch=${draftEpoch} />`;
  // #2347 §6: the setting a search result opened — brought into view once its section is drawn (its data may still be
  // on its way), focused, and flashed for 2 s.
  const wanted = useRef(null);
  // Each navigation's own: one made since (without a setting to find) cancels it (#2383 review).
  useEffect(() => { wanted.current = takePendingSetting(); }, [navKey]);
  useEffect(() => {
    if (!wanted.current) return undefined;
    let tries = 0, timer = null, live = true;
    const find = () => {
      if (!live || !wanted.current) return;
      const el = document.querySelector(wanted.current);
      if (!el) {
        // A section that draws from the configuration waits for it however long its read takes (#2383 review: a slow
        // link); once it is drawn, the setting gets ~2 s to appear (a card loading its own data), then is given up.
        if (section !== "preferences" && section !== "look" && !data) return;     // run again when the data is in
        if (++tries < 40) timer = setTimeout(find, 50); else wanted.current = null;
        return;
      }
      if (revealSettingsTarget(el)) { timer = setTimeout(find, 0); return; }
      wanted.current = null;
      // #2347 §10: a setting in a closed drawer (Advanced) is shown — every drawer around it opens first.
      for (let d = el.closest && el.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
      if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "nearest" });
      const field = el.matches && el.matches("input, select, textarea, button") ? el : el.querySelector && el.querySelector("input, select, textarea, button");
      if (field && typeof field.focus === "function") field.focus({ preventScroll: true });
      // M-4051: a setting not drawn yet (its prerequisite missing) is found by the note saying so; that note takes focus.
      else if (!field && el.getAttribute && el.getAttribute("tabindex") === "-1" && typeof el.focus === "function") el.focus({ preventScroll: true });
      const row = (el.closest && el.closest(".field, label.check, .card")) || el;
      row.classList.add("s-flash");
      setTimeout(() => row.classList.remove("s-flash"), 2000);
    };
    find();
    return () => { live = false; clearTimeout(timer); };
  }, [section, navKey, !!data, draftEpoch]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const tgt = e.target;
      if (tgt && (tgt.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName || ""))) return;
      const box = document.getElementById("settingsSearch");
      if (box) { e.preventDefault(); box.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // #2347: on a phone the sections are one row that scrolls sideways: the one shown is brought into it.
  useEffect(() => {
    const item = typeof document !== "undefined" ? document.querySelector(".s-nav .seg-item.active") : null;
    const row = item && item.closest ? item.closest(".s-nav-groups") : null;
    // That row only (scrollIntoView would also scroll the page sideways, and the nav column on a wide screen).
    if (row && row.scrollWidth > row.clientWidth) {
      const ir = item.getBoundingClientRect(), rr = row.getBoundingClientRect();
      if (ir.left < rr.left || ir.right > rr.right) row.scrollLeft += ir.left - rr.left - (rr.width - ir.width) / 2;
    }
  }, [section]);
  // #2347: a place in a section (`/settings/chat#classicbot`, an old /settings/classic link): there, once it is drawn.
  useEffect(() => {
    const id = (typeof location !== "undefined" && location.hash ? location.hash.slice(1) : "");
    if (!id) return;
    let el = null;
    try { el = document.getElementById(decodeURIComponent(id)); } catch { el = null; }
    if (!el) return;
    const show = () => {
      // Hash links, like settings-search targets, must reveal every enclosing disclosure before scrolling.
      for (let d = el.closest && el.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
      if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start" });
    };
    if (revealSettingsTarget(el)) { const timer = setTimeout(show, 0); return () => clearTimeout(timer); }
    show();
  }, [section, navKey, !!data]);
  // A dialog belongs to the navigation that opened it (its draft names one object, never another).
  const open = dialog && dialog.key === navKey ? dialog : null;
  const close = () => setDialog(null);
  const searchable = section === "agents" || section === "chat";
  // #2347 §7: on a phone, Settings itself (/settings) is the list of sections with search on top; a section opens on its
  // own, the header's ← back to it (M-3245: was a "‹ Settings" bar under a ☰). A wider screen always shows the list beside the section (the CSS decides).
  // Which one is shown is the root's data-view: its class stays exactly the effects producer's ("panel p-settings", #1629).
  const atList = typeof location !== "undefined" && location.pathname === "/settings";
  return html`<div data-effect-panel="settings" class="panel p-settings" data-view=${atList ? "index" : "section"}>
    <${PanelHeader} title=${tn("title")} back=${atList ? null : { href: settingsPath(), label: tn("backToSettings") }} sub=${data ? html`<${SettingsBuildVersion} version=${data.version} build=${data.build} /><${UpdatePillMark} />` : null}>
      <button type="button" class="btn btn-ghost btn-sm" disabled=${!ctx || yamlStaged(staged)} title=${ctx && yamlStaged(staged) ? tn("yamlUnsaved") : undefined} onClick=${openWizard}><${Icon} name="wand" size=${16} /><span class="hide-narrow">${tn("wizardButton")}</span></button>
      <button type="button" class="icon-btn" aria-label=${tn("helpButton")} title=${tn("helpButton")} onClick=${() => setDialog({ kind: "help", key: navKey })}><${Icon} name="info" /></button>
    </${PanelHeader}>
    <nav data-trust="panel-navigation" class="seg s-nav" aria-label=${tn("title")}><${SettingsSearch} schema=${ctx?.schema} /><div class="s-nav-groups">${SETTINGS_GROUPS.map((g) => html`<div key=${g.id} class="s-nav-group" role="group" aria-labelledby=${`s-grp-${g.id}`}>
      <span class="s-nav-head" id=${`s-grp-${g.id}`}>${tn(`grp_${g.id}`)}</span>
      ${g.sections.map((k) => html`<a key=${k} href=${sectionPath(k)} class=${`seg-item${k === section ? " active" : ""}`} title=${tn(`sec_${k}`)}
        aria-current=${k === section ? "page" : undefined}><${Icon} name=${ICONS[k]} size=${16} /><span>${tn(`sec_${k}`)}</span></a>`)}</div>`)}</div></nav>
    <div data-trust="panel-content" class="panel-body"><div class="col" data-settings-section=${section}>
      ${section !== "runtimes" ? html`<${SettingsPageHead} section=${section}>${section === "agents" && ctx ? html`<button type="button" id="newAgentBtn" class="btn btn-primary" disabled=${yamlStaged(staged)} onClick=${() => toDialog({ kind: "create" })}><${Icon} name="plus" size=${16} />${tn("newAgent")}</button>` : null}</${SettingsPageHead}>` : null}
      ${searchable ? html`<div class="s-toolbar"><label class="s-search"><${Icon} name="search" size=${14} /><span class="sr-only">${tn(section === "agents" ? "searchAgents" : "searchChat")}</span>
        <input type="search" value=${search} placeholder=${tn(section === "agents" ? "searchAgents" : "searchChat")} onInput=${(e) => setSearch(e.target.value)} /></label></div>` : null}
      ${op ? html`<${OperationCard} op=${op} schema=${data && data.schema} fleet=${data && data.fleet} classic=${data && data.classic} live=${data && data.live} />` : null}
      <${PendingChanges} inline=${true} />
      ${ctx && (section === "agents" || section === "chat") ? html`<${FirstRunCard} onConnect=${openWizard} />` : null}
      <div class="s-section-layout" data-section=${section}>${sectionBody}</div>
    </div></div>
    ${staged.size ? html`<${PendingBar} staged=${staged} defaults=${data?.fleet?.defaults} busy=${opBusy(op)} onApply=${apply} onDiscard=${discard} section=${section} />` : null}
    ${open && ctx ? renderDialog(open, ctx, close) : null}
    ${open && open.kind === "help" ? html`<${HelpDialog} onClose=${close} />` : null}
  </div>`;
}

function AdvancedSettings({ ctx, staged, formKey, draftEpoch }) {
  const [tab, setTab] = useSettingsTabs("advanced", "editor");
  return html`<div class="s-advanced-layout"><${SettingsTabs} id="advanced" value=${tab} onChange=${setTab} items=${[{ id: "editor", label: layoutText("editor") }, { id: "effective", label: layoutText("effective") }]} />
    <${SettingsTabPanel} group="advanced" id="editor" active=${tab === "editor"}><${Developer} key=${`dev:${draftEpoch}`} ctx=${ctx} /></${SettingsTabPanel}>
    <${SettingsTabPanel} group="advanced" id="effective" active=${tab === "effective"}><${WebSection} key=${formKey} ctx=${ctx} staged=${staged} part="readonly" /></${SettingsTabPanel}>
  </div>`;
}

/**
 * #1604, #1665: Preferences. Synced across the person's devices (kept on the host, app-prefs.js): theme (theme.js),
 * language (app-i18n.js) and HTML previews (preview.js, through the app's confirm). On the public link they are
 * read-only: a change there stays in that browser, and it says so. This device only: the chat tour (replayed on the
 * chat it points at), and the layout choices named there (their controls are where they always were).
 */
/** The words of `text` that `query` names, marked (for a result's name). */
function marked(text, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return text;
  const lower = text.toLowerCase(), out = [];
  let i = 0;
  while (i < text.length) {
    let best = -1, len = 0;
    for (const term of terms) { const at = lower.indexOf(term, i); if (at !== -1 && (best === -1 || at < best)) { best = at; len = term.length; } }
    if (best === -1) { out.push(text.slice(i)); break; }
    if (best > i) out.push(text.slice(i, best));
    out.push(html`<mark>${text.slice(best, best + len)}</mark>`);
    i = best + len;
  }
  return out;
}

/**
 * #2347 §6: search every setting — by its name, its config key, or the words people use (both languages: "token",
 * "語言", "port") — results grouped by section with where they are; Enter or a click goes there. "/" focuses it.
 */
function SettingsSearch({schema}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const hits = useMemo(() => searchSettings(q, schema).slice(0, 40), [q, schema]);
  // Grouped by section, the group of the best match first (its order is the ranking's): Enter takes the best.
  const groups = useMemo(() => [...new Set(hits.map((e) => e.section))].map((s) => ({ section: s, items: hits.filter((e) => e.section === s) })), [hits]);
  const flat = groups.flatMap((g) => g.items);
  const groupOf = (s) => SETTINGS_GROUPS.find((g) => g.sections.includes(s));
  const go = (entry) => { if (!entry) return; setQ(""); setActive(0); goToSetting(entry); };
  const onKey = (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (flat.length ? (i + 1) % flat.length : 0)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (flat.length ? (i - 1 + flat.length) % flat.length : 0)); }
    else if (e.key === "Enter") { e.preventDefault(); go(flat[Math.min(active, flat.length - 1)]); }
    else if (e.key === "Escape") { if (q) { e.preventDefault(); e.stopPropagation(); setQ(""); } else e.target.blur(); }
  };
  const open = q.trim() !== "";
  const at = Math.min(active, Math.max(flat.length - 1, 0));
  let n = -1;
  return html`<div class="s-find" role="search">
    <label class="s-search"><${Icon} name="search" size=${14} /><span class="sr-only">${tn("searchSettings")}</span>
      <input id="settingsSearch" type="search" value=${q} placeholder=${tn("searchSettings")} autocomplete="off" spellcheck=${false}
        role="combobox" aria-expanded=${open ? "true" : "false"} aria-controls="s-find-results" aria-autocomplete="list"
        aria-activedescendant=${open && flat.length ? `s-find-${at}` : undefined}
        onInput=${(e) => { setQ(e.target.value); setActive(0); }} onKeyDown=${onKey} /></label>
    ${open ? html`<div id="s-find-results" class="s-find-results" role="listbox" aria-label=${tn("searchSettings")}>
      ${flat.length ? groups.map((g) => html`<div key=${g.section} role="group" class="s-find-group" aria-label=${tn(`sec_${g.section}`)}>
        <div class="s-find-head" aria-hidden="true">${tn(`grp_${groupOf(g.section).id}`)} › ${tn(`sec_${g.section}`)}</div>
        ${g.items.map((entry) => { n++; const i = n; return html`<div key=${entry.id} id=${`s-find-${i}`} role="option" aria-selected=${i === at ? "true" : "false"}
          class=${`s-find-item${i === at ? " on" : ""}`} onMouseDown=${(e) => e.preventDefault()} onMouseMove=${i === at ? undefined : () => setActive(i)} onClick=${() => go(entry)}>
          <span class="s-find-label">${marked(settingLabel(entry), q)}</span>${entry.key ? html`<code class="s-find-key">${entry.key}</code>` : null}</div>`; })}
      </div>`) : html`<p class="s-find-none" role="status">${tn("searchNone")}</p>`}
      <p class="s-find-foot" aria-hidden="true">${tn("searchFoot")}</p>
    </div>` : null}
  </div>`;
}

/** #2347: the staged change that stands for every held "You" preference (app-prefs.js holdPrefs). */
const YOU_PREFS = "you:prefs";
/** #2347: the fleet.yaml editor's staged writes (Advanced → Developer), one per write in order: `yaml:0`, `yaml:1`, … */
const YAML_KEY = "yaml:";
const isYamlKey = (k) => typeof k === "string" && k.startsWith(YAML_KEY);
// What the editor writes (fleet.yaml's defaults, channels and agents), and the setup wizard's commit of both.
const MODEL_WRITE = /^\/api\/settings\/(fleet\/(defaults|channels|instances)(\/|$)|quickstart\/)/;
const writesModel = (c) => !!(c && c.request && MODEL_WRITE.test(String(c.request.url || "")));
/** #2347: the editor and the forms that write the same settings refuse to mix: one waits for the other's Save or Discard. */
const yamlStaged = (staged) => [...staged.keys()].some(isYamlKey);
const formsStaged = (staged) => [...staged].some(([k, c]) => !isYamlKey(k) && writesModel(c));
/** A form that writes what a staged fleet.yaml edit writes: shown, not edited, until that edit is saved or discarded. */
function YamlLock({ staged, children }) {
  const locked = yamlStaged(staged);
  return html`<fieldset class="s-yaml-lock" disabled=${locked}>
    ${locked ? html`<p class="note s-yaml-lock-note" role="status">${tn("yamlUnsaved")} <a href=${settingsPath("advanced")}>${tn("yamlOpen")}</a></p>` : null}
    ${children}</fieldset>`;
}
/** Put back this person's and this device's own choices among `changes` (a Discard, or leaving Settings with them). */
function revertLocal(changes) {
  for (const c of [...changes.values()].reverse()) if (c.local) { try { c.local.revert(); } catch { /* the rest still go back */ } }
}

export function DeviceSection() {
  const P = () => globalThis.AgendPreview;
  const [on, setOn] = useState(P() ? P().optedIn() : false);
  useEffect(() => (P() ? P().onChange(() => setOn(P().optedIn())) : undefined), []);
  const replay = () => {
    let last = null;
    try { last = localStorage.getItem("agend_last_instance"); } catch { /* none */ }
    // #1854: the tour is about an agent's chat — with no agent to open (none remembered, or it is gone), say so instead
    // of opening an empty chat that waits ~3 s and shows nothing.
    const { instances } = appStore.get();
    if (!last || !(instances || []).some((i) => i && i.name === last)) { toast(t("chat.tourNoAgent"), false); return; }
    navigate(chatPath(last));
    // This replay belongs to the navigation it just made — that one, by its sequence number, not by URL (A → B → A, or
    // the same path again, is a new navigation). It did not happen (a leave guard said no) or it is not the chat:
    // nothing. Left meanwhile (another page, another navigation): nothing (#1609 review).
    const nav = navStore.get();
    if (!nav.route || nav.route.panel !== "chat") return;
    const mine = nav.seq;
    const current = () => navStore.get().seq === mine;
    // The tour points at the chat's own controls: start it once the CHAT has drawn — its Send button, not #main (the
    // shell's landmark is on every page, Settings included) — waiting at most ~3 s (#1608 review); a chat that has not
    // drawn by then (its module failed, an unknown instance) gets no tour. The focus goes to the composer first: the
    // tour returns it there when it ends, not to this button, which is gone.
    let tries = 0;
    const go = () => {
      if (!current()) return;
      if (!document.getElementById("sendBtn")) { if (++tries <= 30) setTimeout(go, 100); else toast(t("chat.tourNoAgent"), false); return; }
      const here = document.getElementById("msgIn") || document.getElementById("main");
      if (here && typeof here.focus === "function") here.focus();
      if (current()) startTour();
    };
    setTimeout(go, 0);
  };
  return html`<div class="s-pref-stack">
    <section class="card s-device s-pref-personal"><h3>${tn("prefsProfileGroup")}</h3>
      <${ProfileCard} embedded=${true} />
      <div class="s-pref-name-format"><${DevicePrefs} labels=${true} fields=${["names"]} /></div>
    </section>
    <section class="card s-device s-synced s-pref-content"><div class="s-pref-group-head"><h3>${tn("prefsContentGroup")}</h3><span class="s-scope" title=${tn("syncedLead")}>${tn("prefsAccountScope")}</span></div>

      <${DevicePrefs} labels=${true} fields=${["language", "density", "compactName"]} />
      ${P() ? html`<label class="check s-pref-preview"><span>${t("chat.previews")}</span><input id="pref-previews" class="s-ui-toggle" type="checkbox" checked=${on} onChange=${(e) => { const want = e.target.checked; setPreviewOptIn(want).then(setOn); }} /><small>${layoutText("previewsPersonalHint")}</small></label>` : null}
      <${ChatCopyPref} />
    </section>
    <section class="card s-device s-local s-pref-help"><h3>${tn("prefsHelpGroup")}</h3>
      <div class="s-pref-help-row"><div><strong>${t("chat.tour")}</strong><p class="sub">${tn("prefsTourHint")}</p></div>
        <button type="button" id="tourBtn" class="btn" title=${t("chat.tourBtnTitle")} onClick=${replay}><${Icon} name="info" size=${16} />${tn("prefsReplayTour")}</button></div>
      <${ShortcutsHelpRow} />
    </section>
    <a class="s-pref-look-link" href=${settingsPath("look")}>${tn("prefsLookHint")}<${Icon} name="chevron" size=${16} /></a>
  </div>`;
}

/**
 * #1827: who agents see when this person writes from the web. Signed in with a code sent to their Discord or Telegram
 * account, they are that account — its user id, and its name unless they choose another (it follows them to every
 * device, the public link included). Otherwise "web-user", as before. The host checks a name in full and says why it
 * refuses one; this only shows what it says.
 */
const view = (b) => ({ phase: "ready", name: b.name || "", shown: b.shown || "", id: b.id || "", bound: b.bound === true, platform: b.platform_name || "", error: "" });
export function ProfileCard({ embedded = false } = {}) {
  const [state, setState] = useState({ phase: "loading", name: "", shown: "", id: "", bound: false, platform: "", error: "" });
  const [draft, setDraft] = useState("");
  const lease = useLease();
  useEffect(() => {
    let live = true;
    api("/ui/profile").then((r) => {
      if (!live) return;
      if (!r.ok || !r.body) { setState((s) => ({ ...s, phase: "unavailable" })); return; }
      setState(view(r.body));
      setDraft(r.body.name || "");
    }).catch(() => { if (live) setState((s) => ({ ...s, phase: "unavailable" })); });
    return () => { live = false; };
  }, []);
  if (state.phase === "unavailable") return null;
  const save = (clear) => {
    setState((s) => ({ ...s, phase: "saving", error: "" }));
    api("/ui/profile", { method: "POST", body: JSON.stringify({ name: clear ? null : draft }) }).then((r) => {
      if (lease && !lease.current()) return;
      if (!r.ok) { setState((s) => ({ ...s, phase: "ready", error: (r.body && r.body.error) || tn("profileFailed") })); return; }
      setState(view(r.body));
      setDraft(r.body.name || "");
      toast(tn("profileSaved", r.body.shown || "web-user"));
    }).catch(() => setState((s) => ({ ...s, phase: "ready", error: tn("profileFailed") })));
  };
  const busy = state.phase !== "ready";
  const changed = draft.trim() !== state.name;
  const loading = state.phase === "loading";
  const initial = [...(state.shown || state.name || "web-user")][0]?.toUpperCase() || "W";
  const fields = html`<div class=${`s-pref-profile-layout${loading ? " sk-reserve" : ""}`} aria-hidden=${loading ? "true" : undefined} inert=${loading || undefined}>
    ${embedded ? html`<span class="s-pref-avatar" aria-hidden="true">${initial}</span>` : null}
    <div class="s-pref-profile-main"><div class="field"><label for="profile-name">${tn("profileName")}</label>
      <div class="s-pref-name-action"><input id="profile-name" type="text" maxlength="200" autocomplete="nickname" value=${draft} disabled=${busy}
        placeholder=${state.platform || "web-user"} aria-invalid=${state.error ? "true" : "false"} aria-describedby="profile-help"
        onInput=${(e) => setDraft(e.target.value)} onKeyDown=${(e) => { if (e.key === "Enter" && changed && draft.trim()) save(false); }} />
        <button type="button" class="btn primary" disabled=${busy || !changed || !draft.trim()} onClick=${() => save(false)}>${embedded ? tn("prefsSaveName") : tn("profileSave")}</button></div>
      <p class="sub" id="profile-help">${state.error ? html`<span class="err" role="alert">${state.error}</span>` : tn("profileHelp", state.shown || "web-user", state.id)}</p>
    </div>
    ${state.name ? html`<div class="s-device-row"><button type="button" class="btn btn-ghost btn-sm" disabled=${busy} onClick=${() => save(true)}>${state.bound ? tn("profileUseAccount", state.platform || "web-user") : tn("profileClear")}</button></div>` : null}
    <details class="s-pref-identity-details"><summary>${layoutText("profileIdentityDetails")}</summary><p class="sub">${state.bound ? tn("profileLeadBound") : tn("profileLeadUnbound")}</p></details>
    </div></div>`;
  const content = html`${loading ? html`<div class="sk-profile-cover"><${Skeleton} variant="form" lines=${4} /></div>` : null}
    ${fields}`;
  return embedded ? html`<div class="s-profile s-pref-profile-fields">${content}</div>`
    : html`<section class="card s-device s-profile"><h3>${tn("profileTitle")}</h3>${content}</section>`;
}

/** The operation in hand still owns Apply: its writes and job, or a restart of AgEnD from the press to its end. */
export const opBusy = (op) => !!op && (["writing", "posting", "watching"].includes(op.phase) || op.restart === "busy");
function dropSecrets(staged) { for (const c of staged.values()) if (c.connectionSecret) c.connectionSecret.secret = ""; }

function renderDialog(d, ctx, close) {
  if (d.kind === "agent") return d.inst.runtime === "windows" ? html`<${NativeInstanceSettings} name=${d.name} inst=${d.inst} ctx=${ctx} onClose=${close} />` : html`<${AgentDialog} name=${d.name} inst=${d.inst} ctx=${ctx} onClose=${close} />`;
  if (d.kind === "bot") return html`<${BotDialog} key=${d.id} id=${d.id} ctx=${ctx} onClose=${close} />`;
  if (d.kind === "newBot") return html`<${NewBotDialog} ctx=${ctx} onClose=${close} />`;
  if (d.kind === "classic") return html`<${ClassicDialog} room=${d.room} ctx=${ctx} onClose=${close} />`;
  if (d.kind === "create") return html`<${CreateInstanceDialog} onClose=${() => { close(); ctx.reload(); }} />`;
  if (d.kind === "wizard") return html`<${SetupWizard} ctx=${ctx} onClose=${close} />`;
  return null;
}

/** What the sections and dialogs work with: the data, and the ways to change it (staging, or a direct write). */
export function makeCtx(data, setData, stage, unstage, reload, reloadLive, alive, extra = {}) {
  const { fleet, classic, schema } = data;
  const chs = channelsOf(fleet);
  const edit = (fn) => setData((d) => { const next = structuredClone(d); fn(next); return next; });
  return {
    ...data, ...extra, reload, reloadLive, stage, unstage, shortName,
    channelType: (id) => { const ch = chs.find((c, i) => channelId(c, i) === id); return ch ? ch.type : undefined; },
    classicRuntime: (instanceName) => {
      const live = data.classicLive[instanceName] || {};
      const status = live.status || data.classicStatus[instanceName] || "stopped";
      return { status, execution: status === "paused" ? "paused" : (live.state || status) };
    },
    stageAgent(name, inst, patch) {
      edit((d) => {
        const next = { ...inst, ...patch };
        for (const [k, v] of Object.entries(patch)) if (v === null) delete next[k];
        if (patch.hang_detector && patch.hang_detector.timeout_minutes === null) {
          next.hang_detector = { ...(inst.hang_detector || {}) };
          delete next.hang_detector.timeout_minutes;
        }
        d.fleet.instances[name] = next;
      });
      stage(`agent:${name}`, {
        label: tn("updateAgent", shortName(name, { ...inst, ...patch })),
        // turning the MCP proxy reply on is asked about first (agent-page-strings.js).
        ...(patch.mcp_proxy_reply === true || "cli_adapter" in patch
          ? { confirms: [...(patch.mcp_proxy_reply === true ? ["agentPage.confirmMcpProxy"] : []), ...modeConfirms(shortName(name, inst), patch)] } : {}),
        impact: inst.runtime === "windows" ? "now" : batchImpact(schema, Object.keys(patch), (k) => impactOf(schema, `instance.${k}`)),
        request: { method: "PATCH", url: inst.runtime === "windows" ? `/ui/instances/${encodeURIComponent(name)}` : `/api/settings/fleet/instances/${encodeURIComponent(name)}`, body: patch },
      });
    },
    async deleteAgent(name) {
      const native = fleet.instances?.[name]?.runtime === "windows";
      // M-4350: the agent's own worktree is asked first; the question says what the delete would discard.
      const worktree = native ? null : await worktreeChangesOf(name);
      const warning = discardWarning(worktree);
      if (!alive()) return;
      if (!(await ask(warning ? `${tn("deleteAgent", name)} ${warning}` : tn("deleteAgent", name), { confirmLabel: tn("deleteAgentMenu"), danger: true }))) return;
      if (!alive()) return;                          // the panel went while it asked: nothing staged, nothing said
      edit((d) => { delete d.fleet.instances[name]; });
      stage(`agent:${name}`, { label: tn("deleteAgentLabel", name), impact: native ? "now" : impactOf(schema, "instance.delete"),
        // #5149: a Windows agent through the same settings route (the public gateway routes no bare DELETE); the
        // discard-changes choice is for a worktree, which a Windows agent never had.
        request: { method: "DELETE", url: `/api/settings/fleet/instances/${encodeURIComponent(name)}${discardQuery(worktree)}` } });
    },
    stageChannels(key, nextChannels, meta) {
      edit((d) => { d.fleet.channels = nextChannels; delete d.fleet.channel; });
      stage(key, { ...meta, request: { method: "PUT", url: "/api/settings/fleet/channels", body: nextChannels } });
    },
    stageClassic(c, patch) {
      edit((d) => {
        const room = { ...d.classic.channels[c.key], ...patch };
        for (const k of ["model", "auto_pause_after", "tool_progress", "reply_completion_guard", "backend_options"]) if (patch[k] === null) delete room[k];
        d.classic.channels[c.key] = room;
      });
      const hotOnly = Object.keys(patch).every((k) => impactOf(schema, `classic.${k}`) === "now");
      stage(`classic:${c.key}`, { label: tn("updateAgent", c.name || c.instanceName), impact: hotOnly ? "now" : "instance",
        cli: { name: c.name || c.instanceName, from: roomCli(c, classic?.defaults, fleet.defaults) },
        request: { method: "PATCH", url: `/api/settings/classic/channels/${encodeURIComponent(c.key)}`, body: patch } });
    },
    async pauseWake(name, action) {
      const res = await api(`/api/settings/instances/${encodeURIComponent(name)}/${action}`, { method: "POST" }).catch(() => ({ ok: false, body: {} }));
      if (!res.ok) toast((res.body && res.body.error) || tn("actionFailed", action), false);
      else if (res.body && res.body.held) toast(res.body.message);
      await reloadLive();
    },
    async startStop(name, running, inst) {
      if (running) {
        const confirmed = await confirmStopAgent(shortName(name, inst));   // as its row names it
        if (!confirmed || !alive()) return;
      }
      const res = await api(running ? `/stop/${encodeURIComponent(name)}` : `/api/instance/${encodeURIComponent(name)}/start`, { method: "POST" }).catch(() => ({ ok: false, body: {} }));
      if (!res.ok) toast(`${tn("actionFailed", running ? tn("stop") : tn("start"))}: ${(res.body && res.body.error) || res.status || ""}`, false);
      else if (res.body && res.body.held) toast(res.body.message);
      await new Promise((r) => setTimeout(r, 800));
      await reloadLive();
    },
    classic: classic || {},
  };
}

// ── Sections ──

const STATUS_KEY = { running: "stRunning", paused: "stPaused", crashed: "stCrashed", stopped: "stStopped" };
const dotClass = (st) => `dot ${st === "running" || st === "idle" ? "ok" : st === "crashed" || st === "stuck" ? "bad" : st === "working" ? "busy" : "off"}`;

function agentChannelLabel(inst, chs) {
  if (inst.general_topic) return "general";
  if (!inst.channel_id) return "";
  const idx = chs.findIndex((c, i) => channelId(c, i) === inst.channel_id);
  return idx >= 0 ? `${chs[idx].type} (${chLabel(idx)})` : inst.channel_id;
}

function Agents({ ctx, search, clearSearch, openDialog }) {
  const insts = ctx.fleet.instances || {};
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [busy, setBusy] = useState(() => new Map());     // name → the action under way
  const [runtime, setRuntime] = useState("");
  const [status, setStatus] = useState("");
  // The computers' names come from the same list as the Runtime page (revoked ones included, so an Agent still bound to one can say so).
  const catalog = useRuntimeCatalog(Object.values(insts).some((inst) => inst?.machine_id));
  // A fleet with remote Runtimes off answers { enabled: false, machines: [] }: that is no list, not an empty one.
  const machines = catalog.data && catalog.data.enabled !== false ? new Map(catalog.data.machines.map((machine) => [machine.id, { name: machine.name, status: machine.status }])) : null;
  const chs = channelsOf(ctx.fleet);
  // #2172: the sidebar's grouping — an agent in a team under its team, else under its first tag.
  const teamsOf = (name) => Object.keys(ctx.fleet.teams || {}).filter((t) => Array.isArray(ctx.fleet.teams[t]?.members) && ctx.fleet.teams[t].members.includes(name));
  const groups = filterAgentGroups(groupAgents(insts, ctx.live, search, (name) => navGroupOf({ tags: insts[name]?.tags, teams: teamsOf(name) }), groupLabel), insts, ctx.live, { runtime, status });
  const active = !!(runtime || status || search.trim());
  // One action per agent at a time: the whole row is off (Settings and ⋯ too), and the pressed button says it is working.
  const run = async (name, action, work) => {
    if (busy.has(name)) return;
    setBusy((b) => new Map(b).set(name, action));
    try { await work(); } finally { setBusy((b) => { const n = new Map(b); n.delete(name); return n; }); }
  };
  const head = html`<${AgentFilters} instances=${insts} live=${ctx.live} machines=${machines} runtime=${runtime} status=${status} active=${active}
    matched=${groups.reduce((count, group) => count + group.names.length, 0)} total=${Object.keys(insts).length} onRuntime=${setRuntime} onStatus=${setStatus}
    onClear=${() => { setRuntime(""); setStatus(""); clearSearch(); }} />`;
  if (!Object.keys(insts).length) return html`${head}<${Empty} icon="bot" title=${tn("noAgents")} />`;
  if (!groups.length) return html`${head}<${Empty} icon="search" title=${search.trim() ? tn("noAgentMatch", search.trim()) : agentFilterText("noMatch")} hint=${agentFilterText("noMatchHint")} />`;
  return html`${head}<div class="s-list s-agents-list">
    <div class="s-list-columns s-agent-columns" aria-hidden="true"><span>${tn("uiAgentColumnName")}</span><span>${agentFilterText("runtime")}</span><span>${tn("uiAgentColumnCli")}</span><span>${tn("uiListColumnState")}</span><span>${tn("uiListColumnActions")}</span></div>${groups.map(({ group, names }) => {
    const folded = collapsed.has(group) && !active;      // searching/filtering opens every matching group
    return html`<section key=${group} class="s-group">
      <button type="button" class="s-group-head" aria-expanded=${folded ? "false" : "true"}
        onClick=${() => setCollapsed((c) => { const n = new Set(c); n.has(group) ? n.delete(group) : n.add(group); return n; })}>
        <${Icon} name="chevron" size=${14} cls=${folded ? "caret folded" : "caret"} /><${GroupMark} group=${group} /><span class="grow">${groupLabel(group)}</span><span class="count">${names.length}</span></button>
      ${folded ? null : names.map((name) => {
        const inst = insts[name];
        const st = agentStatus(ctx.live[name]);
        const sum = effectiveSummary(ctx.live[name] || {}, inst, ctx.fleet.defaults || {});
        const ch = agentChannelLabel(inst, chs);
        const working = busy.has(name), doing = busy.get(name);
        const label = (action, text) => (doing === action ? tn("working") : text);
        const runtimeTarget = agentRuntime(inst, ctx.live[name], machines);
        return html`<div key=${name} class="s-row s-agent-row">
          <div class="s-agent-identity"><span class="s-name" title=${name}>${shortName(name, inst)}</span>
            <div class="s-agent-context">${inst.runtime !== "windows" || ctx.live[name]?.capabilities?.effort === true ? html`<span class="tag">${tn("effortTag", sum.observedEffort ? effortDefault(sum.observedEffort) : sum.effort)}</span>` : null}
              <${ModeBadge} inst=${inst} />
              ${ch ? html`<span class=${`tag${ch.includes("persona") ? " persona" : ""}`}>${ch}</span>` : null}</div>
          </div>
          <div class="s-agent-runtime"><span class=${`tag${runtimeTarget.gone ? " warn" : ""}`} title=${runtimeTarget.title || runtimeTarget.label}>${runtimeTarget.label}</span></div>
          <div class="s-agent-cli"><${CliProductMark} id=${sum.backend} size=${20} /><span><strong>${cliLabel(sum.backend)}</strong><span class="s-meta" title=${sum.model}>${sum.model}</span></span></div>
          <span class="s-agent-status"><span class=${dotClass(agentStatus(ctx.live[name]))} aria-hidden="true"></span><span>${agentFilterText(agentStatus(ctx.live[name]))}${agentRuntimeOffline(inst, ctx.live[name]) ? html`<small class="s-agent-runtime-state">${agentFilterText("offline")}</small>` : null}</span></span>
          <span class="s-actions">
            ${inst.runtime === "windows" ? html`<a class="btn btn-sm" href=${chatPath(name)}>${t("app.chat")}</a>` : null}
            <button type="button" class="btn btn-sm" disabled=${working} onClick=${() => openDialog({ kind: "agent", name, inst })}>${tn("settingsButton")}</button>
            ${st === "running" ? html`<button type="button" class="btn btn-sm" disabled=${working} onClick=${() => run(name, "pause", () => ctx.pauseWake(name, "pause"))}>${label("pause", tn("pause"))}</button>` : null}
            ${st === "paused" ? html`<button type="button" class="btn btn-sm" disabled=${working} onClick=${() => run(name, "wake", () => ctx.pauseWake(name, "wake"))}>${label("wake", tn("wake"))}</button>` : null}
            ${["stopped", "crashed"].includes(st) ? html`<button type="button" class="btn btn-sm" disabled=${working} onClick=${() => run(name, "startStop", () => ctx.startStop(name, false))}>${label("startStop", tn("start"))}</button>` : null}
            <${Menu} cls="s-agent-menu" fit=${true} label=${t("app.more")} items=${[
              st === "running" ? { key: "stop", label: label("startStop", tn("stopAgentMenu")), hint: tn("stopAgentHint"), title: tn("stopAgentHint"), icon: "stop", itemClass: "s-agent-stop", disabled: working, onSelect: () => run(name, "startStop", () => ctx.startStop(name, true, inst)) } : null,
              { key: "delete", label: tn("deleteAgentMenu"), icon: "trash", danger: true, divider: st === "running", disabled: working, onSelect: () => ctx.deleteAgent(name) },
            ]} />
          </span>
        </div>`;
      })}
    </section>`;
  })}</div>`;
}

function ConnectionRetry({ id, ctx }) {
  const lease = useLease(`connection-retry:${id}`);
  const claimed = useRef(false);
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    if (claimed.current) return;
    claimed.current = true; setBusy(true);
    try {
      const response = await lease.fetch(`/api/settings/connections/${encodeURIComponent(id)}/retry`, { method: "POST" });
      if (!lease.current()) return;
      toast(response.ok ? tn("connRetryQueued") : tn("connRetryFailed"));
      await ctx.reload();
    } catch {
      if (lease.current()) toast(tn("connRetryFailed"));
    } finally {
      claimed.current = false;
      if (lease.current()) setBusy(false);
    }
  };
  return html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${retry}>${tn("connRetryNow")}</button>`;
}

function Bots({ ctx, search, clearSearch, openDialog }) {
  const all = channelsOf(ctx.fleet);
  const needle = search.trim().toLowerCase();
  const rows = all.map((ch, i) => ({ ch, i })).filter(({ ch }) => !needle || [ch.id, ch.type, ch.group_id, ch.bot_token_env].some((v) => String(v ?? "").toLowerCase().includes(needle)));
  const head = html`<div class="list-head s-list-toolbar"><span>${all.length === 1 ? tn("countBot") : tn("countBots", all.length)}</span>
    <button type="button" id="newBotBtn" class="btn btn-primary" onClick=${() => openDialog({ kind: "newBot" })}><${Icon} name="plus" size=${16} />${tn("newBot")}</button></div>`;
  return html`<section class="card s-chat-connections"><div class="s-chat-section-head"><h3>${layoutText("chatConnections")}</h3>${head}</div>
    ${!rows.length ? html`<div class="s-chat-empty"><${Icon} name="plug" size=${22} /><p>${needle ? tn("noConnectionMatch", search.trim()) : tn("noBots")}</p>${needle
      ? html`<button type="button" class="btn btn-sm" onClick=${clearSearch}>${tn("clearFilter")}</button>`
      : html`<button type="button" class="btn btn-sm" onClick=${() => openDialog({ kind: "newBot" })}><${Icon} name="plus" size=${14} />${tn("newBot")}</button>`}</div>` : html`<div class="s-list s-connections-list"><div class="s-list-columns s-connection-columns" aria-hidden="true"><span>${tn("uiConnectionColumnService")}</span><span>${tn("uiConnectionColumnInfo")}</span><span>${tn("uiListColumnActions")}</span></div>${rows.map(({ ch, i }) => {
      const users = (ch.access && ch.access.allowed_users) || [];
      const meta = ctx.connections.find((c, j) => channelId(c, j) === channelId(ch, i)) || {};
      const token = meta.token_present;
      // #1519 P6: this connection's own state (not the fleet's "Connected") — a stopped one says so; a known problem says
      // what to do (P3: Message Content intent; a rejected token).
      const state = connectionState(meta, ctx.fleetUp);
      const stateText = tn(state.key, state.bot);
      // #1408 step 5: one line on a desktop — who it is, its facts in one clipped line (all of them in its tooltip),
      // then the cluster; on a phone the facts go under it. It no longer wraps fact by fact.
      const facts = [ch.bot_token_env || tn("noTokenEnv"),
        ch.group_id ? (ch.type === "telegram" ? tn("groupTag", ch.group_id) : tn("guildTag", ch.group_id)) : null,
        tn("accessTag", (ch.access && ch.access.mode) || "locked"),
        users.length ? `${users.slice(0, 3).join(", ")}${users.length > 3 ? ` +${users.length - 3}` : ""}` : tn("noAllowedUsers")].filter(Boolean).join(" · ");
      return html`<div key=${channelId(ch, i)} class="s-row s-conn">
        <span class="s-ident"><span class=${`dot ${state.cls}`} title=${stateText} aria-hidden="true"></span>
          <span class="s-name">${ch.type === "telegram" ? "Telegram" : "Discord"}</span>
          <span class=${`tag${i === 0 ? "" : " persona"}`}>${ch.id || chLabel(i)}</span></span>
        <span class="s-facts" title=${facts}>${facts}</span>
        <span class="s-actions">
          <span class=${`tag${token ? "" : " warn"}`}>${token ? tn("tokenConfigured") : tn("tokenMissing")}</span>
          <span class=${`s-state ${state.cls}`} title=${stateText}>${stateText}</span>
          <span class="s-conn-buttons">${ctx.fleetUp && meta.status !== "connected" ? html`<${ConnectionRetry} id=${channelId(ch, i)} ctx=${ctx} />` : null}
            <button type="button" class="btn btn-sm" onClick=${() => openDialog({ kind: "bot", id: channelId(ch, i) })}>${tn("settingsButton")}</button></span></span>
      </div>`;
    })}</div>`}</section>`;
}

/**
 * Provider API keys: verified by AgEnD, then applied (it may need an admin's confirmation, #1423). A provider whose
 * key cannot be positively verified gets no input at all — never an "unverified" write.
 */
function ProviderKeys({ ctx }) {
  // Its own lease: a section change unmounts this card, and a verification started here that answers after that is
  // abandoned before its apply — never applied over a key entered since (#1453 review). A write already sent is not
  // undone; it is followed to its end on the server.
  const lease = useLease("provider-keys");
  const [keys, setKeys] = useState({});
  const [notes, setNotes] = useState({});
  // One request per provider at a time, each owning only its own provider's busy state (#1453 review): a second
  // provider's key never unlocks the first while the first is still on its way. The ref decides at once; the state
  // only draws it.
  const inFlight = useRef(new Set());
  const [busy, setBusy] = useState(() => new Set());
  const say = (id, note) => { if (lease.current()) setNotes((n) => ({ ...n, [id]: note })); };
  const go = async (spec) => {
    const secret = keys[spec.id] || "";
    if (!secret) { say(spec.id, { error: tn("enterKeyFirst") }); return; }
    if (inFlight.current.has(spec.id)) return;
    inFlight.current.add(spec.id);
    setBusy(new Set(inFlight.current));
    setKeys((k) => ({ ...k, [spec.id]: "" }));                 // out of the form at once; only this request holds it
    say(spec.id, { text: tn("verifying") });
    const key = newKey("provider");
    const base = `/api/settings/secrets/${encodeURIComponent(spec.id)}`;
    try {
      const verified = await api(`${base}/verify`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ secret, idempotency_key: key }) });
      if (!lease.current()) return;
      if (!verified.ok) { say(spec.id, { error: (verified.body && verified.body.error) || tn("verifyFailed") }); return; }
      say(spec.id, { text: tn("applyingKey") });
      const result = await confirmedWrite(`${base}/apply`, { method: "POST", key, label: tn("providerKeyLabel", spec.display_name),
        body: { verification_id: verified.body && verified.body.verification_id, idempotency_key: key } });
      let body = result.body || {};
      for (let n = 0; result.ok && body.job_id && body.result === "applying" && n < 60; n++) {
        await new Promise((r) => setTimeout(r, 250));
        const status = await api(`${base}/apply/${encodeURIComponent(body.job_id)}`).catch(() => null);
        if (status && status.ok) body = status.body || body;
      }
      const labels = { applied_next_use: "keyAppliedNextUse", reloaded: "keyApplied", rolled_back: "keyRolledBack", rollback_failed: "keyRollbackFailed" };
      const ok = body.result === "applied_next_use" || body.result === "reloaded";
      say(spec.id, ok ? { text: tn(labels[body.result]) } : { error: labels[body.result] ? tn(labels[body.result]) : (body.error || tn("applyFailed")) });
      if (ok && lease.current()) ctx.reload();
    } catch { say(spec.id, { error: tn("failed") }); }
    finally { inFlight.current.delete(spec.id); if (lease.current()) setBusy(new Set(inFlight.current)); }
  };
  return html`<section class="card s-provider-keys s-auth-section"><header class="s-auth-section-head"><div><h3>${layoutText("apiKeysTitle")}</h3><p>${layoutText("apiKeysHint")}</p></div></header>
    ${!ctx.providerSecrets.length ? html`<p class="note">${tn("noProviderVerifiers")}</p>` : html`<div class="s-api-key-list">${ctx.providerSecrets.map((spec) => {
      const provider = spec.id.split(".")[0], mark = ["openai", "anthropic"].includes(provider) ? provider : null;
      return html`<div key=${spec.id} class="s-key s-api-key-row">
        <div class="s-api-key-heading"><span class="s-provider-symbol">${mark ? html`<${ProviderMark} provider=${mark} size=${22} />` : html`<${Icon} name="key" size=${22} />`}</span><strong>${spec.display_name}</strong><span class=${`s-auth-state${spec.token_present ? " is-usable" : ""}`}>${spec.token_present ? tn("keyConfigured") : tn("keyNotConfigured")}</span></div>
        ${spec.verifier === "available" ? html`<div class="s-api-key-form"><label><span>${tn("providerKeyInput", spec.display_name)}</span><input type="password" autocomplete="new-password" aria-label=${tn("providerKeyInput", spec.display_name)}
            placeholder=${layoutText(spec.token_present ? "apiReplacePlaceholder" : "apiNewPlaceholder")} value=${keys[spec.id] || ""} onInput=${(e) => setKeys((k) => ({ ...k, [spec.id]: e.target.value }))} /></label>
          <button type="button" class="btn btn-sm btn-primary" disabled=${busy.has(spec.id)} onClick=${() => go(spec)}>${tn("verifyApply")}</button></div>`
          : html`<div class="s-api-key-unsupported"><span class="s-auth-state">${tn("unsupportedVerifier")}</span><p class="note">${tn("unsupportedVerifierHint")}</p></div>`}
        ${notes[spec.id] ? html`<p class=${`feedback${notes[spec.id].error ? " error" : ""}`} role="status">${notes[spec.id].error || notes[spec.id].text}</p>` : null}
      </div>`;
    })}</div>`}
    <p class="note s-api-action-note">${tn("uiProviderKeyActionHint")}</p>
  </section>`;
}

function Classic({ ctx, search, clearSearch, openDialog }) {
  const rooms = Object.entries((ctx.classic && ctx.classic.channels) || {}).map(([key, ch]) => ({ key, ...ch }));
  if (!rooms.length) return html`<div class="s-chat-empty"><${Icon} name="room" size=${22} /><p>${tn("noClassic")}</p></div>`;
  const needle = search.trim().toLowerCase();
  const list = rooms.filter((c) => !needle || String(c.name || "").toLowerCase().includes(needle) || String(c.instanceName || "").toLowerCase().includes(needle))
    .sort((a, b) => ((STATUS_ORDER[ctx.classicRuntime(a.instanceName).status] ?? 9) - (STATUS_ORDER[ctx.classicRuntime(b.instanceName).status] ?? 9))
      || String(a.name || "").localeCompare(String(b.name || "")));
  if (!list.length) return html`<div class="s-chat-empty"><${Icon} name="search" size=${22} /><p>${tn("noRoomMatch", search.trim())}</p><button type="button" class="btn btn-sm" onClick=${clearSearch}>${tn("clearFilter")}</button></div>`;
  return html`<div class="list-head s-list-toolbar"><span>${rooms.length === 1 ? tn("countRoom") : tn("countRooms", rooms.length)}</span></div><div class="s-list s-classic-list"><div class="s-list-columns s-classic-columns" aria-hidden="true"><span>${tn("uiClassicColumnRoom")}</span><span>${tn("uiAgentColumnCli")}</span><span>${tn("uiListColumnState")}</span><span>${tn("uiListColumnActions")}</span></div>${list.map((c) => {
    const rt = ctx.classicRuntime(c.instanceName);
    const sum = effectiveSummary(ctx.live[c.instanceName] || {}, c, ctx.fleet.defaults || {}, (ctx.classic && ctx.classic.defaults) || {});
    const adapter = c.adapterId || "discord";
    return html`<div key=${c.key} class="s-row s-classic-row">
      <div class="s-classic-identity"><span class="s-name" title=${c.instanceName || ""}>${shortName(c.name || c.instanceName || "?", { display_name: c.display_name })}</span>
        <div class="s-agent-context"><span class="tag">${tn("effortTag", sum.observedEffort ? effortDefault(sum.observedEffort) : sum.effort)}</span><span class=${`tag${adapter !== "discord" ? " persona" : ""}`}>${adapter}</span>${c.collab ? html`<span class="tag">collab</span>` : null}</div>
      </div>
      <div class="s-classic-cli"><${CliProductMark} id=${sum.backend} size=${20} /><span><strong>${cliLabel(sum.backend)}</strong><span class="s-meta" title=${sum.model}>${sum.model}</span></span></div>
      <span class="s-classic-status"><span class=${dotClass(rt.execution)} aria-hidden="true"></span><span>${tn(`exec_${rt.execution}`)}</span></span>
      <span class="s-actions">
        <button type="button" class="btn btn-sm" onClick=${() => openDialog({ kind: "classic", room: c })}>${tn("settingsButton")}</button>
        ${rt.status === "running" ? html`<button type="button" class="btn btn-sm" onClick=${() => ctx.pauseWake(c.instanceName, "pause")}>${tn("pause")}</button>` : null}
        ${rt.status === "paused" ? html`<button type="button" class="btn btn-sm" onClick=${() => ctx.pauseWake(c.instanceName, "wake")}>${tn("wake")}</button>` : null}
      </span>
    </div>`;
  })}</div>`;
}

// Sign-in notices and daily tips post in the topic or not at all: the DM choice was withdrawn (hmsg-d1809f2a,
// hmsg-3b8ac2af), and an old "dm" reads as on.
const noticeMode = (v) => v !== "false" && v !== false;
const noticeChoices = () => [{ value: "true", label: tn("noticeTopic") }, { value: "false", label: tn("noticeOff") }];
const noticeLabel = (v) => tn(v ? "noticeTopic" : "noticeOff");

/** #3647: the dispatcher-liveness thresholds (defaults.task_board.liveness), as the form holds them. */
const LIVENESS_DEFAULTS = { enabled: true, quiet_minutes: 60, prompt_minutes: 10, crash_grace_minutes: 5 };
function livenessForm(d) {
  const lv = (d.task_board && d.task_board.liveness) || {};
  return { liveOn: lv.enabled !== false, liveQuiet: String(lv.quiet_minutes ?? LIVENESS_DEFAULTS.quiet_minutes),
    livePrompt: String(lv.prompt_minutes ?? LIVENESS_DEFAULTS.prompt_minutes), liveCrash: String(lv.crash_grace_minutes ?? LIVENESS_DEFAULTS.crash_grace_minutes) };
}
/** `defaults.task_board` as saved, with the liveness part from the form (the defaults merge replaces `task_board` whole). */
function taskBoardDefaults(d, f) {
  const n = (v) => Number(v);
  const tb = d.task_board || {}, saved = wakesForm(d), w = f || saved;
  const out = { ...tb, liveness: f ? { enabled: f.liveOn, quiet_minutes: n(f.liveQuiet), prompt_minutes: n(f.livePrompt), crash_grace_minutes: n(f.liveCrash) }
    : { enabled: ((d.task_board && d.task_board.liveness) || {}).enabled !== false, ...Object.fromEntries(["quiet_minutes", "prompt_minutes", "crash_grace_minutes"].map((k) => [k, ((d.task_board && d.task_board.liveness) || {})[k] ?? LIVENESS_DEFAULTS[k]])) } };
  // A wake switch the form leaves as saved stays as saved (absent stays absent: the file is not filled with defaults). One that was
  // changed is written — off, or on where the file already had the key — and put back to its default on, the key goes.
  for (const [key, field] of [["comment_wakes", "wakeComment"], ["progress_wakes", "wakeProgress"]]) {
    if (w[field] === saved[field]) continue;
    if (w[field] === false || hasOwn(tb, key)) out[key] = w[field]; else delete out[key];
  }
  if (w.wakeLeader !== saved.wakeLeader) { if (w.wakeLeader) out.leader = w.wakeLeader; else delete out.leader; }
  // Telling the person of their main tasks: kept as saved unless changed (on is the default: off writes false, back on the key goes).
  const news = f ? f.personNews : newsForm(d).personNews;
  if (news !== newsForm(d).personNews) { if (news) delete out.person_news; else out.person_news = false; }
  // M-3668: the archive age is kept as saved unless changed (nothing saved stays absent: the form shows the default).
  const days = f ? f.archiveDays : archiveForm(d).archiveDays;
  if (Number(days) !== Number(archiveForm(d).archiveDays)) out.archive_after_days = Number(days);
  // The person confirms the main tasks an agent opens: kept as saved unless changed (off is the default: the key goes).
  const confirm = f ? f.confirmMain : confirmForm(d).confirmMain;
  if (confirm !== confirmForm(d).confirmMain) { if (confirm) out.person_confirms_main = true; else delete out.person_confirms_main; }
  return out;
}
/**
 * The task board's wake switches (`defaults.task_board.comment_wakes`, `progress_wakes`, `leader`), as the form holds
 * them. Nothing written is the default: comments and progress wake, and the board has no leader.
 */
function wakesForm(d) {
  const tb = d.task_board || {};
  return { wakeComment: tb.comment_wakes !== false, wakeProgress: tb.progress_wakes !== false, wakeLeader: typeof tb.leader === "string" ? tb.leader.trim() : "" };
}
/** `defaults.task_board.person_news` as the form holds it: on unless the file says false. */
function newsForm(d) {
  return { personNews: (d.task_board || {}).person_news !== false };
}
/** M-3668: `defaults.task_board.archive_after_days` as the form holds it (unset or not a whole number 0–3650: the default, 3). */
const ARCHIVE_DAYS_DEFAULT = 3;
function archiveForm(d) {
  const v = (d.task_board || {}).archive_after_days;
  return { archiveDays: String(Number.isInteger(v) && v >= 0 && v <= 3650 ? v : ARCHIVE_DAYS_DEFAULT) };
}
/** `defaults.task_board.person_confirms_main` as the form holds it: only an explicit true is on. */
function confirmForm(d) {
  return { confirmMain: (d.task_board || {}).person_confirms_main === true };
}
const daysInRange = (v) => { const n = Number(v); return String(v).trim() !== "" && Number.isInteger(n) && n >= 0 && n <= 3650 ? "" : "archiveRange"; };
const minutesInRange = (v) => { const n = Number(v); return String(v).trim() !== "" && Number.isFinite(n) && n >= 1 && n <= 1440 ? "" : "livenessRange"; };

/** General's form, from the saved defaults (`d`) and ClassicBot's (`c`). */
function generalForm(d, c, fleet = {}, schema = {}) {
  const hang = d.hang_detector || {}, startup = d.startup || {};
  return {
    backend: d.backend || "claude-code", model: d.model || "", locale: d.locale || "", auto: String(d.auto_pause_after ?? 0),
    agent_mode: d.agent_mode || "mcp", tool_set: TOOL_SETS.includes(d.tool_set) ? d.tool_set : "", tool_progress: d.tool_progress ?? "off",
    visibility: visibilityDefault(d), reply: d.reply_completion_guard ?? true, log_level: d.log_level || "info",
    // #2495 review: one field per dashboard feature, so a draft keeps only the features edited (a whole-object field
    // would bring back a feature another admin changed meanwhile).
    ...Object.fromEntries(DASHBOARD_FEATURES.map((k) => [`dash_${k}`, dashboardDefault(d, k)])),
    hangOn: hang.enabled !== false, hang: String(hang.timeout_minutes ?? HANG_TIMEOUT_DEFAULT_MINUTES),
    // #3647: telling a card's dispatcher when its assignee stops.
    ...livenessForm(d),
    // Which task board news wakes an agent.
    ...wakesForm(d),
    // Whether the person is told when a main task finishes by itself or waits for them.
    ...newsForm(d),
    // M-3668: when a finished card leaves the board.
    ...archiveForm(d),
    // Whether the person confirms the main tasks an agent opens.
    ...confirmForm(d),
    // #2347 §10 review: unset startup concurrency is automatic (deriveSpawnConcurrency: 2–10 by free memory and cores),
    // not 10 — an empty field, and a save that leaves it unset (the defaults merge replaces `startup` whole).
    concurrency: startup.concurrency == null ? "" : String(startup.concurrency), stagger: String(startup.stagger_delay_ms ?? 500),
    tips: String(noticeMode(d.tips)),
    replyTriggers: Boolean(d.reply_triggers ?? schema.reply_triggers_default),
    classicReplyTriggers: Boolean(c.reply_triggers ?? d.reply_triggers ?? schema.reply_triggers_default), classicReplyTriggersInherit: !hasOwn(c, "reply_triggers"),
    classicBackend: c.backend || d.backend || "claude-code",
    classicToolProgress: c.tool_progress ?? d.tool_progress ?? "off", classicToolProgressInherit: !hasOwn(c, "tool_progress"),
    classicReply: c.reply_completion_guard ?? d.reply_completion_guard ?? true, classicReplyInherit: !hasOwn(c, "reply_completion_guard"),
    admins: [...(c.admin_users || [])], guilds: [...(c.allowed_guilds || [])],
    roots: [...(fleet.project_roots || [])],
  };
}

/**
 * General: the fleet's defaults and ClassicBot's. #2347: an edit is unsaved at once — staged (up to two changes:
 * defaults, ClassicBot defaults), each only with what differs from what is saved, so changing one hot default never also
 * stages untouched settings as a fleet restart; the sticky bar saves them. A changed field carries the straight bar.
 */
function General({ ctx, part = "all" }) {
  const { schema } = ctx;
  const d = ctx.fleet.defaults || {}, c = (ctx.classic && ctx.classic.defaults) || {};
  const hang = d.hang_detector || {}, startup = d.startup || {};
  const original = useMemo(() => ({ c: structuredClone(c) }), []);
  const base = useMemo(() => generalForm(d, c, ctx.fleet, schema), []);
  const [f, setF] = useDraft(ctx, "general", () => base);
  const restartTargets = runningDefaultIdentityTargets(ctx.fleet, ctx.classic, ctx.live, { ...d, backend: f.backend, model: f.model });
  const restartTargetSignature = JSON.stringify(restartTargets);
  const sharedDefaultMode = f.defaultAdoption === "restart" && restartTargets.length ? "restart" : "next-start";
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  /** The class of a field's row: `field`, and `s-dirty` while one of its keys differs from what is saved. */
  const fc = (cls, ...keys) => `${cls}${keys.some((k) => !sameValue(f[k], base[k])) ? " s-dirty" : ""}`;
  const num = (v) => Number(v);
  const errors = {
    auto: nonNegative(f.auto), hang: positive(f.hang),
    liveQuiet: minutesInRange(f.liveQuiet), livePrompt: minutesInRange(f.livePrompt), liveCrash: minutesInRange(f.liveCrash),
    archiveDays: daysInRange(f.archiveDays),
    concurrency: f.concurrency.trim() !== "" && (!Number.isInteger(num(f.concurrency)) || num(f.concurrency) < 1 || num(f.concurrency) > 20) ? "concurrencyRange" : "",
    stagger: !Number.isFinite(num(f.stagger)) || f.stagger.trim() === "" || num(f.stagger) < 0 || num(f.stagger) > 30000 ? "staggerRange" : "",
  };
  const warnings = { concurrency: f.concurrency.trim() !== "" && num(f.concurrency) > 4 ? "concurrencyWarning" : "", stagger: num(f.stagger) < 100 ? "staggerWarning" : "" };
  const ready = !Object.values(errors).some(Boolean);
  const firstError = Object.values(errors).find(Boolean);
  // What saving the edited fields costs (the schema's impact, the agents that set the field themselves): shown under each
  // edited field, and added up on the Save bar.
  const notes = sharedNotes({ schema, fleet: ctx.fleet, classic: ctx.classic, classicStatus: (name) => ctx.classicRuntime(name).status, live: ctx.live, fleetUp: ctx.fleetUp, f, base, errors });
  // #2347: every edit, staged as it is made (the first render included: a draft kept from before is staged again).
  useEffect(() => {
    if (!ready) {
      // Where it is (#2382 review): the bar in another section names it and goes there.
      const at = { auto: "#g-auto", hang: "#g-hang", concurrency: "#g-conc", stagger: "#g-stag", liveQuiet: "#g-live-quiet", livePrompt: "#g-live-prompt", liveCrash: "#g-live-crash", archiveDays: "#g-archive-days" }[Object.keys(errors).find((k) => errors[k])];
      syncStage(ctx, "defaults:invalid", { label: tn("updateDefaults"), invalid: tn(firstError), section: "agent-defaults", target: at });
      return;
    }
    ctx.unstage("defaults:invalid");
    const defaultsPatch = changedFields({
      backend: f.backend, model: f.model || null, locale: f.locale || null, auto_pause_after: num(f.auto),
      agent_mode: f.agent_mode, tool_set: f.tool_set || null, tool_progress: f.tool_progress, cross_instance_visibility: f.visibility,
      tips: noticeMode(f.tips), reply_triggers: f.replyTriggers, reply_completion_guard: f.reply, log_level: f.log_level,
      // The dashboard features every agent may use unless its own setting says otherwise. All of them go, because the write
      // to the fleet's defaults merges top-level keys only (`dashboard` is replaced whole): the untouched ones as saved.
      dashboard: Object.fromEntries(DASHBOARD_FEATURES.filter((k) => !Object.hasOwn(SEPARATE_FEATURE_KEYS, k)).map((k) => [k, f[`dash_${k}`]])),
      ...Object.fromEntries(Object.entries(SEPARATE_FEATURE_KEYS).map(([k, key]) => [key, f[`dash_${k}`]])),
      hang_detector: { enabled: f.hangOn, timeout_minutes: num(f.hang) },
      task_board: taskBoardDefaults(d, f),
      startup: { ...(f.concurrency.trim() === "" ? {} : { concurrency: num(f.concurrency) }), stagger_delay_ms: num(f.stagger) },
    }, {
      backend: d.backend || "claude-code", model: d.model || null, locale: d.locale || null, auto_pause_after: d.auto_pause_after ?? 0,
      agent_mode: d.agent_mode || "mcp", tool_set: TOOL_SETS.includes(d.tool_set) ? d.tool_set : null, tool_progress: d.tool_progress ?? "off",
      tips: d.tips ?? true, cross_instance_visibility: visibilityDefault(d), reply_triggers: Boolean(d.reply_triggers ?? schema.reply_triggers_default), reply_completion_guard: d.reply_completion_guard ?? true, log_level: d.log_level || "info",
      dashboard: Object.fromEntries(DASHBOARD_FEATURES.filter((k) => !Object.hasOwn(SEPARATE_FEATURE_KEYS, k)).map((k) => [k, dashboardDefault(d, k)])),
      ...Object.fromEntries(Object.entries(SEPARATE_FEATURE_KEYS).map(([k, key]) => [key, dashboardDefault(d, k)])),
      hang_detector: { enabled: hang.enabled !== false, timeout_minutes: hang.timeout_minutes ?? HANG_TIMEOUT_DEFAULT_MINUTES },
      task_board: taskBoardDefaults(d, null),
      startup: { ...(startup.concurrency == null ? {} : { concurrency: startup.concurrency }), stagger_delay_ms: startup.stagger_delay_ms ?? 500 },
    });
    const oc = original.c;
    const classicPatch = changedFields({
      reply_triggers: f.classicReplyTriggersInherit ? null : f.classicReplyTriggers,
      backend: f.classicBackend,
      tool_progress: f.classicToolProgressInherit ? null : f.classicToolProgress,
      reply_completion_guard: f.classicReplyInherit ? null : f.classicReply,
      admin_users: f.admins, allowed_guilds: f.guilds,
    }, {
      reply_triggers: hasOwn(oc, "reply_triggers") ? oc.reply_triggers : null,
      backend: oc.backend || d.backend || "claude-code",
      tool_progress: hasOwn(oc, "tool_progress") ? oc.tool_progress : null,
      reply_completion_guard: hasOwn(oc, "reply_completion_guard") ? oc.reply_completion_guard : null,
      admin_users: oc.admin_users || [], allowed_guilds: oc.allowed_guilds || [],
    });
    // #2347 §10: where new agents may work (fleet.project_roots, from Fleet → Config): its own write, the one route
    // that sets it (POST /ui/config; a change to it waits for a fleet admin's OK, as it did there).
    const roots = f.roots.map((r) => String(r).trim()).filter(Boolean);   // ChipList keeps "2024" as a number; paths are text
    syncStage(ctx, "fleet:project_roots", sameValue(roots, base.roots) ? null : { label: tn("projectRootsTitle"), count: 1,
      impact: impactOf(schema, "fleet.project_roots"), notes: notes.bar.roots,
      request: { method: "POST", url: "/ui/config", body: { project_roots: roots } } });
    const dKeys = Object.keys(defaultsPatch), cKeys = Object.keys(classicPatch);
    // The bar says what this Save costs in the page's own words (how many agents restart), not a bare impact label.
    syncStage(ctx, "defaults:fleet", dKeys.length ? { label: tn("updateDefaults"), count: dKeys.length,
      sharedDefaults: dKeys.some(k => k === "backend" || k === "model") ? sharedDefaultMode : undefined,
      sharedDefaultsTargets: restartTargets,
      impact: batchImpact(schema, dKeys, (k) => defaultsImpact(schema, k)), notes: notes.bar.defaults,
      request: { method: "PUT", url: "/api/settings/fleet/defaults", body: sharedDefaultMode === "restart" && dKeys.some(k => k === "backend" || k === "model")
        ? { ...defaultsPatch, backend: f.backend, model: f.model || null } : defaultsPatch } } : null);
    syncStage(ctx, "defaults:classic", cKeys.length ? { label: tn("updateClassicDefaults"), count: cKeys.length,
      impact: cKeys.every((k) => impactOf(schema, `classic_defaults.${k}`) === "now") ? "now" : "fleet",
      request: { method: "PUT", url: "/api/settings/classic/defaults", body: classicPatch } } : null);
  }, [f, ready, restartTargetSignature]);
  // #2347 §10: a default nobody set in fleet.yaml shows the built-in value it holds, marked "default" until it is edited;
  // ClassicBot's inherited ones say what they inherit from Agent defaults.
  const unset = {
    locale: !d.locale, backend: !d.backend, model: !d.model, auto: !hasOwn(d, "auto_pause_after"), tool_progress: !hasOwn(d, "tool_progress"),
    tips: !hasOwn(d, "tips"), replyTriggers: !hasOwn(d, "reply_triggers"), visibility: !VISIBILITY_MODES.includes(d.cross_instance_visibility), reply: !hasOwn(d, "reply_completion_guard"), tool_set: !d.tool_set,
    log_level: !d.log_level, agent_mode: !d.agent_mode, hangOn: !hasOwn(hang, "enabled"), hang: !hasOwn(hang, "timeout_minutes"),
    concurrency: !hasOwn(startup, "concurrency"), stagger: !hasOwn(startup, "stagger_delay_ms"),
    // #3647: each threshold nobody set is the built-in default.
    ...(() => { const lv = (d.task_board && d.task_board.liveness) || {};
      return { liveOn: !hasOwn(lv, "enabled"), liveQuiet: !hasOwn(lv, "quiet_minutes"), livePrompt: !hasOwn(lv, "prompt_minutes"), liveCrash: !hasOwn(lv, "crash_grace_minutes") }; })(),
    // Each wake switch nobody set is the built-in default (on; no leader).
    wakeComment: !hasOwn(d.task_board || {}, "comment_wakes"), wakeProgress: !hasOwn(d.task_board || {}, "progress_wakes"), wakeLeader: !hasOwn(d.task_board || {}, "leader"),
    archiveDays: !hasOwn(d.task_board || {}, "archive_after_days"),
    personNews: !hasOwn(d.task_board || {}, "person_news"),
    confirmMain: !hasOwn(d.task_board || {}, "person_confirms_main"),
  };
  const fromDefaults = (k, value, target) => ({ text: valueText(value, k), builtin: !hasOwn(d, k), from: inAgentDefaults(target) });
  const L = (text, field, id) => html`<${Label} text=${text} schema=${schema} field=${field} htmlFor=${id} />`;
  const fleetReply = replyGuardSupported(f.backend, f.agent_mode, d.kiro_ui) ? tn("replyGuardSupported") : tn("replyGuardUnsupported", f.backend, f.agent_mode);
  const classicReply = replyGuardSupported(f.classicBackend, f.agent_mode, d.kiro_ui) ? tn("replyGuardSupported") : tn("replyGuardUnsupported", f.classicBackend, f.agent_mode);
  // #2347: Agent defaults show the fleet's part; Chat & connections ClassicBot's. One form, one draft either way.
  const fleetPart = part !== "classic", classicPart = part !== "fleet";
  return html`<div class=${fleetPart ? "s-defaults-layout" : "s-classic-layout"}><div class=${`form s-general s-part-${part}`}>
    ${fleetPart ? html`<${SharedAgentSettings} ctx=${ctx} form=${{ f, set, base, errors, warnings, unset, fc, notes, replyNote: fleetReply }} />` : null}
    ${classicPart ? html`<section class="card s-classic-defaults-card"><h3>${tn("classicDefaultsTitle")}</h3>
      ${/* M-3339 (the leader's A3 decision): what a new room's default means, before any room is set — said here, plainly. */ ""}
      <p class="s-info contact-new-rooms"><span aria-hidden="true">ⓘ</span><span>${ca("newRoomsRestricted")}</span></p>
      <div class="grid2">
        <div class=${fc("field", "classicBackend")}>${L(tn("classicBackend"), "classic_defaults.backend", "g-cbe")}<${BackendSelect} id="g-cbe" value=${f.classicBackend} onChange=${set("classicBackend")} hostOnly />
          ${!c.backend && f.classicBackend === base.classicBackend ? html`<${Inherited} text=${valueText(f.classicBackend, "backend")} builtin=${!d.backend} from=${inAgentDefaults("#g-be")} />` : null}</div>
        <div class=${fc("field", "classicToolProgress", "classicToolProgressInherit")}>${L(tn("toolProgress"), "classic_defaults.tool_progress", "g-ctp")}
          <${Override} inherit=${f.classicToolProgressInherit} onInherit=${set("classicToolProgressInherit")} inherited=${fromDefaults("tool_progress", d.tool_progress ?? "off", "#g-tp")}>
            <${Select} id="g-ctp" disabled=${f.classicToolProgressInherit} value=${f.classicToolProgressInherit ? (d.tool_progress ?? "off") : f.classicToolProgress} onChange=${set("classicToolProgress")} options=${choiceOptions("tool_progress", TOOL_PROGRESS)} /></${Override}></div>
        <div class=${fc("field", "classicReplyTriggers", "classicReplyTriggersInherit")}>${L(tn("replyTriggers"), "classic_defaults.reply_triggers")}
          <${Override} inherit=${f.classicReplyTriggersInherit} onInherit=${set("classicReplyTriggersInherit")} inherited=${fromDefaults("reply_triggers", Boolean(d.reply_triggers ?? schema.reply_triggers_default), "#g-reply-triggers")}>
            <label class="check"><input id="g-creply-triggers" type="checkbox" disabled=${f.classicReplyTriggersInherit} checked=${f.classicReplyTriggersInherit ? Boolean(d.reply_triggers ?? schema.reply_triggers_default) : f.classicReplyTriggers} onChange=${(e) => set("classicReplyTriggers")(e.target.checked)} /><span>${tn("replyTriggers")}</span></label></${Override}><p class="note">${tn("replyTriggersHint")}</p></div>
        <div class=${fc("field", "classicReply", "classicReplyInherit")}>${L(tn("replyCompletionGuard"), "classic_defaults.reply_completion_guard")}
          <${Override} inherit=${f.classicReplyInherit} onInherit=${set("classicReplyInherit")} inherited=${fromDefaults("reply_completion_guard", d.reply_completion_guard ?? true, "#g-reply")}>
            <label class="check"><input id="g-creply" type="checkbox" disabled=${f.classicReplyInherit} checked=${f.classicReplyInherit ? (d.reply_completion_guard ?? true) : f.classicReply} onChange=${(e) => set("classicReply")(e.target.checked)} /><span>${tn("replyCompletionGuard")}</span></label></${Override}>
          <p class="note">${classicReply}</p></div>
      </div>
      <h4>${tn("whoUsesClassic")}</h4>
      <div class="grid2">
        <div id="g-admins" class=${fc("field", "admins")}>${L(tn("classicAdmins"), "classic.admin_users")}<${ChipList} items=${f.admins} onChange=${set("admins")} placeholder=${tn("userIdPlaceholder")} label=${tn("classicAdmins")} /></div>
        <div id="g-guilds" class=${fc("field", "guilds")}>${L(tn("allowedGuilds"), "classic.allowed_guilds")}<${ChipList} items=${f.guilds} onChange=${set("guilds")} placeholder=${tn("guildIdPlaceholder")} label=${tn("allowedGuilds")} /></div>
      </div>
    </section>` : null}
  </div></div>`;
}

/**
 * #1620: Settings → Web — the dashboard's own settings, in one write (PUT /api/settings/fleet/web). Editable: the local
 * session limits, the browser terminal (on/off, its minutes), web echo and the public link's menu; everything else
 * under web: / web_terminal: is listed read-only (it decides what the dashboard listens on and exposes: fleet.yaml, then
 * agend reload). The server judges each change: loosening one waits for a fleet admin in General, tightening applies at
 * once. Over
 * the temporary public link none of it can be changed — the form says so and stays disabled (the server refuses too).
 */
export const WEB_READ_ONLY = [
  "web.allowed_hosts", "web.view_access", "web.preview", "web.preview_port", "web.preview_origin", "web.preview_on_public_link",
  "web.usage_panel", "web.search", "web.provider_secrets", "web.upload_max_file_mb", "web.upload_max_total_mb", "web.chat_archive", "web_terminal.bind", "web_terminal.tunnel",
];
/**
 * #2347 §10: what each of them is when fleet.yaml leaves it out, as the host applies it (null: nothing — none is used).
 * web.preview_port: the web port + 1 (previewSettings); the uploads: UPLOAD_LIMITS (#1937); the terminal: 127.0.0.1.
 */
export function webReadOnlyDefault(path, fleet) {
  // previewSettings: a web port of 0 (tests, harnesses) gets an ephemeral one; past 65535 there is no preview listener.
  const hp = fleet.health_port ?? 19280;
  return {
    "web.allowed_hosts": [], "web.view_access": "open", "web.notify_login": true, "web.preview": true, "web.preview_port": hp === 0 ? 0 : hp + 1 <= 65535 ? hp + 1 : null,
    // #2518: web.search unset is no age limit (the 300,000-row cap still applies); its line says so itself.
    "web.preview_origin": null, "web.preview_on_public_link": true, "web.usage_panel": true, "web.search": null, "web.provider_secrets": false,
    "web.upload_max_file_mb": uploadMbInEffect(fleet.web).file, "web.upload_max_total_mb": 100, "web_terminal.bind": "127.0.0.1", "web_terminal.tunnel": null,
    // M-3272 / M-3281: the chat archive — messages with no age limit; their files within 5 GiB, every agent's together.
    "web.chat_archive": { retention_days: 0, files_max_gb: 5 },
  }[path];
}
/**
 * #2347 §10 review: the upload limits in force, in MB, as uploadLimits (#1937) resolves them: a value that is not a whole
 * 1–500 is the default (50 / 100), and one file is never allowed more than a whole message.
 */
export function uploadMbInEffect(web) {
  const mb = (v, dflt) => (Number.isInteger(v) && v >= 1 && v <= 500 ? v : dflt);
  const total = mb(web && web.upload_max_total_mb, 100);
  return { file: Math.min(mb(web && web.upload_max_file_mb, 50), total), total };
}
function WebSection({ ctx, staged, part = "all" }) {
  const { schema } = ctx;
  const memory = ctx.tabMemory || null;
  const [accessTab, setAccessTab] = useSettingsTabs("access", (memory && memory.tabs.access) || "overview");
  useEffect(() => { if (memory) memory.tabs.access = accessTab; }, [accessTab, memory]);
  const web = ctx.fleet.web || {}, local = (web.session && web.session.local) || {}, term = ctx.fleet.web_terminal || {};
  const plSession = (web.session && web.session.public_link) || {};   // #3708
  // M-3278 (decision 7933bf90): over the public link an admin edits these as anywhere (Guests and Web authority included);
  // the tunnel token and the Hub too (part 4).
  const overPublicLink = false;
  const original = useMemo(() => ({
    notify: noticeMode(web.notify_login),
    echo: web.echo_to_channel ?? true,
    log: web.log_tab === true,                                                  // #1218: off by default
    thinking: web.log_thinking === true,                                        // AGEND-197: off by default
    dashboardPreview: web.dashboard_preview === true,
    usagePub: web.usage_report_on_public_link !== false,                        // #2122; M-3278: on by default
    levels: web.office_levels !== false,                                        // #2661: on by default
    cdn: web.preview_cdn === true,                                              // #2911 (7): off by default
    loginQr: web.login_qr === true,                                             // #3061 (P2b): off by default
    pub: { allow_public: (web.public_link && web.public_link.allow_public) ?? true, ttl_minutes: (web.public_link && web.public_link.ttl_minutes) ?? 120, protocol: (web.public_link && web.public_link.protocol) ?? "http2", hostname: (web.public_link && web.public_link.hostname) ?? "", tunnel_token_env: (web.public_link && web.public_link.tunnel_token_env) ?? "", origin_port: (web.public_link && web.public_link.origin_port) ?? 19282, auto_open: (web.public_link && web.public_link.auto_open) ?? false, preview_hostname: (web.public_link && web.public_link.preview_hostname) ?? "" },
    session: { absolute_hours: local.absolute_hours ?? null, idle_hours: local.idle_hours ?? null },
    plSession: { absolute_hours: plSession.absolute_hours ?? null, idle_minutes: plSession.idle_minutes ?? null },
    terminal: { enabled: term.enabled ?? null, ttl_minutes: term.ttl_minutes ?? null },
  }), []);
  const text = (v) => (v === null || v === undefined ? "" : String(v));
  /** #2347: a field's row class: `s-dirty` while it differs from what is saved (the draft may come from before). */
  const savedForm = useMemo(() => ({ notify: String(original.notify), echo: original.echo, log: original.log, thinking: original.thinking, dashboardPreview: original.dashboardPreview, usagePub: original.usagePub, levels: original.levels, cdn: original.cdn, loginQr: original.loginQr, pub: original.pub.allow_public,
    ttl: String(original.pub.ttl_minutes), protocol: original.pub.protocol, hostname: original.pub.hostname, originPort: String(original.pub.origin_port), previewHost: original.pub.preview_hostname,
    abs: text(original.session.absolute_hours), idle: text(original.session.idle_hours),
    plAbs: text(original.plSession.absolute_hours), plIdle: text(original.plSession.idle_minutes), termOn: original.terminal.enabled !== false,
    termTtl: text(original.terminal.ttl_minutes), autoOpen: original.pub.auto_open }), []);
  const [f, setF] = useDraft(ctx, "web", () => savedForm, () => {
    // Settings sections share one draft. Reopening Web must show it as well as preserve it in the Apply bar, so a
    // subsequent field edit keeps earlier edits. The original disk values remain the diff/confirmation baseline.
    const request = staged.get("web")?.request;
    const pending = request?.method === "PUT" && request.url === "/api/settings/fleet/web" ? request.body || {} : {};
    const pub = pending.public_link || {}, session = pending.session?.local || {}, plPending = pending.session?.public_link || {}, terminal = pending.web_terminal || {};
    const pick = (obj, key, fallback) => Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : fallback;
    return {
      notify: String(pick(pending, "notify_login", original.notify)),
      echo: pick(pending, "echo_to_channel", original.echo), log: pick(pending, "log_tab", original.log), thinking: pick(pending, "log_thinking", original.thinking), usagePub: pick(pending, "usage_report_on_public_link", original.usagePub),
      dashboardPreview: pick(pending, "dashboard_preview", original.dashboardPreview),
      levels: pick(pending, "office_levels", original.levels), cdn: pick(pending, "preview_cdn", original.cdn), loginQr: pick(pending, "login_qr", original.loginQr),
      pub: pick(pub, "allow_public", original.pub.allow_public), ttl: String(pick(pub, "ttl_minutes", original.pub.ttl_minutes)), protocol: pick(pub, "protocol", original.pub.protocol),
      hostname: pick(pub, "hostname", original.pub.hostname), originPort: String(pick(pub, "origin_port", original.pub.origin_port)), previewHost: pick(pub, "preview_hostname", original.pub.preview_hostname), autoOpen: pick(pub, "auto_open", original.pub.auto_open),
      abs: text(pick(session, "absolute_hours", original.session.absolute_hours)), idle: text(pick(session, "idle_hours", original.session.idle_hours)),
      plAbs: text(pick(plPending, "absolute_hours", original.plSession.absolute_hours)), plIdle: text(pick(plPending, "idle_minutes", original.plSession.idle_minutes)),
      termOn: pick(terminal, "enabled", original.terminal.enabled) !== false, termTtl: text(pick(terminal, "ttl_minutes", original.terminal.ttl_minutes)),
    };
  });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const fc = (cls, ...keys) => `${cls}${keys.some((k) => !sameValue(f[k], savedForm[k])) ? " s-dirty" : ""}`;
  // Empty = the default (null in the write: the key is removed from fleet.yaml).
  const value = (v) => (v.trim() === "" ? null : Number(v));
  const hours = (v) => { const n = value(v); return n !== null && (!Number.isFinite(n) || n < 1 || n > 720) ? "sessionRange" : ""; };
  // The defaults (#1670: 48 h / 48 h, DEFAULT_SESSION_POLICY; the terminal's 10 min); an idle time left blank follows a shorter session, as
  // the store and the validator apply it — so only an idle time that is typed can exceed the session length.
  const abs = value(f.abs) ?? 48, idle = value(f.idle) ?? Math.min(48, abs);
  // Named mode: a hostname is typed (the server judges the merged result the same way).
  const named = String(f.hostname || "").trim() !== "";
  // #3708: the public link's own limits (PUBLIC_LINK_SESSION_BOUNDS): idle 5–1440 min, absolute 1–168 h, idle ≤ absolute.
  // What applies (publicLinkSessionPolicy): a quick tunnel caps them at 8 h / 30 min, and an admin's never outlasts the
  // local limits above (a guest's follows the guest settings).
  const outOf = (v, lo, hi) => { const n = value(v); return n !== null && (!Number.isFinite(n) || n < lo || n > hi); };
  const plAbsAsked = value(f.plAbs) ?? 8, plIdleAsked = value(f.plIdle) ?? Math.min(30, plAbsAsked * 60);
  const plAbsQuick = named ? plAbsAsked : Math.min(plAbsAsked, 8), plIdleQuick = named ? plIdleAsked : Math.min(plIdleAsked, 30);
  const plAbsNow = Math.min(plAbsQuick, abs), plIdleNow = Math.min(plIdleQuick, plAbsNow * 60, idle * 60);
  const errors = {
    hostname: f.hostname && !/^(?:https:\/\/)?[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\/?$/.test(f.hostname) ? "namedHostnameInvalid" : "",
    // M-3814: the fixed preview address — a separate name on the same tunnel, only beside a fixed hostname.
    previewHost: !String(f.previewHost || "").trim() ? ""
      : !/^(?:https:\/\/)?[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\/?$/.test(String(f.previewHost).trim()) ? "namedHostnameInvalid"
      : !named ? "previewHostNeedsHostname" : bareHost(f.previewHost) === bareHost(f.hostname) ? "previewHostSame" : "",
    originPort: !Number.isInteger(Number(f.originPort)) || Number(f.originPort) < 1024 || Number(f.originPort) > 65535 ? "namedPortInvalid" : "",
    // #named-link-ttl: a fixed hostname (named tunnel) allows up to 7 days, or 0 = no expiry; a quick tunnel 1–480.
    ttl: String(f.ttl).trim() === "" || !Number.isInteger(Number(f.ttl)) || Number(f.ttl) < (named ? 0 : 1) || Number(f.ttl) > (named ? 10080 : 480)
      ? (named ? "publicTtlNamedRange" : "publicTtlQuickRange") : "",
    autoOpen: f.autoOpen && !named ? "publicAutoOpenNeedsHostname" : "",
    abs: hours(f.abs),
    idle: hours(f.idle) || (!hours(f.abs) && idle > abs ? "sessionIdleOver" : ""),
    plAbs: outOf(f.plAbs, 1, 168) ? "publicSessionAbsoluteRange" : "",
    plIdle: outOf(f.plIdle, 5, 1440) ? "publicSessionIdleRange" : !outOf(f.plAbs, 1, 168) && value(f.plIdle) !== null && plIdleAsked > plAbsAsked * 60 ? "publicSessionIdleOver" : "",
    termTtl: value(f.termTtl) !== null && (!Number.isInteger(value(f.termTtl)) || value(f.termTtl) < 1 || value(f.termTtl) > 20) ? "webTerminalTtlRange" : "",
  };
  const ready = !overPublicLink && !Object.values(errors).some(Boolean);
  const review = (quiet = false) => {
    // #2347: invalid text keeps the draft unsaved and Save waiting ("Fix 1 field to save"); no older valid draft is sent.
    if (overPublicLink) return;
    if (!ready) {
      const at = { hostname: "#publicWebHostname", previewHost: "#publicWebPreviewHostname", originPort: "#publicWebOriginPort", ttl: "#publicWebTtl", abs: "#webSessionAbsolute", idle: "#webSessionIdle",
        plAbs: "#webPublicSessionAbsolute", plIdle: "#webPublicSessionIdle",
        termTtl: "#webTerminalTtl" }[Object.keys(errors).find((k) => errors[k])];
      syncStage(ctx, "web", { label: tn("webSettingsLabel"), invalid: tn(Object.values(errors).find(Boolean)), section: "access", target: at });
      return;
    }
    // Keep an existing secret reference, including a custom one. Only a newly supplied hostname without any
    // reference adopts the standard env key; mounting or editing an unrelated field never rewrites credentials.
    const tokenEnv = f.hostname === original.pub.hostname ? original.pub.tunnel_token_env
      : f.hostname ? original.pub.tunnel_token_env || "AGEND_CLOUDFLARE_TUNNEL_TOKEN" : "";
    const publicPatch = changedFields({ allow_public: f.pub, ttl_minutes: Number(f.ttl), protocol: f.protocol, hostname: f.hostname, tunnel_token_env: tokenEnv, origin_port: Number(f.originPort), auto_open: f.autoOpen, preview_hostname: String(f.previewHost || "").trim() }, original.pub);
    const sessionPatch = changedFields({ absolute_hours: value(f.abs), idle_hours: value(f.idle) }, original.session);
    const plSessionPatch = changedFields({ absolute_hours: value(f.plAbs), idle_minutes: value(f.plIdle) }, original.plSession);
    // The checkbox shows the default (on) for an unset key: only a real toggle is written; on again = back to the default.
    const terminalPatch = changedFields({ enabled: f.termOn === (original.terminal.enabled !== false) ? original.terminal.enabled : f.termOn ? null : false,
      ttl_minutes: value(f.termTtl) }, original.terminal);
    const body = {
      ...(noticeMode(f.notify) !== original.notify ? { notify_login: noticeMode(f.notify) } : {}),
      ...(f.echo !== original.echo ? { echo_to_channel: f.echo } : {}),
      ...(f.log !== original.log ? { log_tab: f.log } : {}),
      ...(f.thinking !== original.thinking ? { log_thinking: f.thinking } : {}),
      ...(f.dashboardPreview !== original.dashboardPreview ? { dashboard_preview: f.dashboardPreview } : {}),
      ...(f.usagePub !== original.usagePub ? { usage_report_on_public_link: f.usagePub } : {}),
      ...(f.levels !== original.levels ? { office_levels: f.levels } : {}),
      ...(f.cdn !== original.cdn ? { preview_cdn: f.cdn } : {}),
      ...(f.loginQr !== original.loginQr ? { login_qr: f.loginQr } : {}),
      ...(Object.keys(publicPatch).length ? { public_link: publicPatch } : {}),
      ...(Object.keys(sessionPatch).length || Object.keys(plSessionPatch).length ? { session: {
        ...(Object.keys(sessionPatch).length ? { local: sessionPatch } : {}),
        ...(Object.keys(plSessionPatch).length ? { public_link: plSessionPatch } : {}) } } : {}),
      ...(Object.keys(terminalPatch).length ? { web_terminal: terminalPatch } : {}),
    };
    const fields = [
      ...(body.notify_login !== undefined ? ["web.notify_login"] : []),
      ...(body.echo_to_channel !== undefined ? ["web.echo_to_channel"] : []),
      ...(body.log_tab !== undefined ? ["web.log_tab"] : []),
      ...(body.log_thinking !== undefined ? ["web.log_thinking"] : []),
      ...(body.dashboard_preview !== undefined ? ["web.dashboard_preview"] : []),
      ...(body.usage_report_on_public_link !== undefined ? ["web.usage_report_on_public_link"] : []),
      ...(body.office_levels !== undefined ? ["web.office_levels"] : []),
      ...(body.preview_cdn !== undefined ? ["web.preview_cdn"] : []),
      ...(body.login_qr !== undefined ? ["web.login_qr"] : []),
      ...Object.keys(publicPatch).map((k) => `web.public_link.${k}`),
      ...Object.keys(sessionPatch).map((k) => `web.session.local.${k}`),
      ...Object.keys(plSessionPatch).map((k) => `web.session.public_link.${k}`),
      ...Object.keys(terminalPatch).map((k) => `web_terminal.${k}`),
    ];
    if (fields.length) {
      ctx.stage("web", { label: tn("webSettingsLabel"), count: fields.length, impact: batchImpact(schema, fields, (k) => impactOf(schema, k)),
        request: { method: "PUT", url: "/api/settings/fleet/web", body } }, quiet);
    } else if (staged.has("web")) ctx.unstage("web");
  };
  // This form already has validation and a single shared Web draft. Valid edits join that draft immediately;
  // Apply, its confirmations and the leave guard still own all HTTP writes. Quiet staging avoids a toast per key.
  // Returning from another Settings section remounts this form: its unchanged initial fields must not erase the
  // parent's already-staged Web draft. Only an actual field edit replaces or removes that draft.
  const formMounted = useRef(false);
  useEffect(() => { if (!formMounted.current) { formMounted.current = true; return; } review(true); }, [f]);
  const roText = (v) => (v === null ? tn("valueNone") : typeof v === "object" ? JSON.stringify(v) : String(v));
  // #2347 §10: a key fleet.yaml leaves out shows the value the host uses, marked "default".
  const uploads = uploadMbInEffect(web);
  const shown = (path) => {
    const [top, key] = path.split(".");
    if (top === "web" && key === "search") {
      const days = web.search && typeof web.search === "object" ? web.search.retention_days : undefined;
      if (days === undefined || days === null) return tn("searchRetentionUnset");
      if (days === 0) return tn("searchRetentionZero");
      return String(days);
    }
    if (top === "web" && key === "chat_archive") {
      // M-3281: what applies — as the host reads it (web-chat-archive.ts): unset or 0 days keeps every month; files 5 GiB.
      const a = web.chat_archive && typeof web.chat_archive === "object" ? web.chat_archive : {};
      const days = Number.isInteger(a.retention_days) && a.retention_days > 0 ? a.retention_days : 0;
      const gb = typeof a.files_max_gb === "number" && Number.isFinite(a.files_max_gb) && a.files_max_gb >= 0 ? a.files_max_gb : 5;
      return tn("chatArchiveInEffect", days ? tn("chatArchiveDays", days) : tn("chatArchiveForever"), String(gb));
    }
    const v = (top === "web" ? web : term)[key];
    // An upload limit that is not what applies (out of range, or a file above the whole message's) says what does.
    const upload = top === "web" ? { upload_max_file_mb: uploads.file, upload_max_total_mb: uploads.total }[key] : undefined;
    const applies = upload === undefined ? v : upload;
    const capped = top === "web" && key === "upload_max_file_mb" && uploads.file < 50;   // left out, only the whole message's limit lowers it
    if (v === undefined) return html`${roText(webReadOnlyDefault(path, ctx.fleet))} <${DefaultMark} />${capped ? html` <span class="tag">${tn("cappedByTotal")}</span>` : null}`;
    return applies === v ? roText(v) : html`${roText(v)} <span class="tag">${tn("inEffectShort", roText(applies))}</span>`;
  };
  // One Web draft remains mounted across the Access tabs. A tab only changes what is visible;
  // validation, confirmation and staged writes continue to belong to the existing form.
  const has = (p) => part === "all" || part === p;
  const lock = (body) => html`<fieldset class="s-web-fields" disabled=${overPublicLink}>${body}</fieldset>`;
  const tabs = [
    { id: "overview", label: accessOverviewLabel() },
    { id: "login", label: layoutText("accessLogin") },
    { id: "guests", label: layoutText("accessGuests") },
    { id: "muse", label: t("musedoor.tab") },
    { id: "sharing", label: layoutText("accessSharing") },
  ];
  const toggleRow = (key, id, label, hint, impact, disabled = false, disclosure = true, says = null) => html`<div class=${fc("s-setting-row", key)}>
    <div class="s-setting-copy"><label for=${id}>${part === "dashboard" ? layoutText(`revDashboard_${key}`) : tn(label)}<${Impact} schema=${schema} field=${impact} /></label>
      <p class="note" id=${`${id}-hint`}>${says ?? (part === "dashboard" ? layoutText(`revDashboardHint_${key}`) : tn(hint))}</p>
      ${part === "dashboard" && disclosure ? html`<details class="s-setting-details"><summary>${layoutText("revDetails")}</summary><p class="note"><strong>${tn(label)}</strong> ${tn(hint)}</p></details>` : null}
    </div>
    <input class="s-ui-toggle" id=${id} type="checkbox" checked=${f[key]} disabled=${disabled} aria-describedby=${`${id}-hint`} onChange=${(e) => set(key)(e.target.checked)} />
  </div>`;
  const configured = (path) => { const [top, key] = path.split("."); return (top === "web" ? web : term)[key] !== undefined; };
  return html`<div class=${`form s-web s-part-${part}`}>
    ${overPublicLink && part !== "readonly" ? html`<p class="note s-access-notice" role="status" id="webPublicRefused">${tn("webPublicRefused")}</p>` : null}
    ${has("access") ? html`<${SettingsTabs} id="access" value=${accessTab} onChange=${setAccessTab} items=${tabs} />
      <div class="s-access-banner"><${Icon} name="info" size=${18} /><p>${layoutText("revAccessPolicy")}</p><details class="s-access-policy"><summary>${layoutText("revDetails")}</summary><p class="note">${tn("webLead")}</p></details></div>
      <${SettingsTabPanel} group="access" id="overview" active=${accessTab === "overview"}>
        <${AccessOverview} web=${web} hub=${!!ctx.fleet.hub?.hubId} overPublicLink=${overPublicLink} active=${accessTab === "overview"}
          openTab=${(tab, anchor) => { setAccessTab(tab); if (anchor) setTimeout(() => globalThis.document?.getElementById(anchor)?.scrollIntoView({ block: "start" }), 50); }} />
      </${SettingsTabPanel}>
      <${SettingsTabPanel} group="access" id="login" active=${accessTab === "login"}>
        <div class="s-access-stack">
          ${/* #3008: a web-only fleet's connections from outside — changed on this computer only, shown (read-only) elsewhere. */ ""}
          <${OutsideCard} />
          ${/* Refs #3061 (P2a): sign a new device in with its 8-character code — approved here by the verified owner. */ ""}
          <${DevicesCard} />
          ${lock(html`<section class="card s-access-session"><h3>${layoutText("revLoginSessions")}</h3>
      <div class=${fc("field", "notify")}><label for="webNotifyLogin">${tn("webNotifyLogin")}<${Impact} schema=${schema} field="web.notify_login" /></label><${Select} id="webNotifyLogin" value=${f.notify} onChange=${set("notify")} options=${noticeChoices()} /><${InEffect} text=${noticeLabel(noticeMode(f.notify))} /></div>
      <div class="grid2">
        <div class=${fc("field", "abs")}><label for="webSessionAbsolute">${tn("sessionAbsolute")}</label><input id="webSessionAbsolute" type="number" min="1" max="720" step="any"
          class=${errors.abs ? "invalid" : ""} value=${f.abs} onInput=${(e) => set("abs")(e.target.value)} /><${Feedback} error=${errors.abs} />
          ${value(f.abs) === null ? html`<${InEffect} text=${tn("hoursValue", 48)} />` : null}</div>
        <div class=${fc("field", "idle")}><label for="webSessionIdle">${tn("sessionIdle")}</label><input id="webSessionIdle" type="number" min="1" max="720" step="any"
          class=${errors.idle ? "invalid" : ""} value=${f.idle} onInput=${(e) => set("idle")(e.target.value)} /><${Feedback} error=${errors.idle} />
          ${value(f.idle) === null && !errors.abs ? html`<${InEffect} text=${tn("hoursValue", idle)} why=${idle < 48 ? tn("cappedBySession") : null} />` : null}</div>
      </div>
    <p class="note s-session-ceiling">${tn("publicSessionLimitNote")}</p>
    ${/* #3708: the public link's own limits — longer than 8 h / 30 min only with a fixed hostname (a named tunnel). */ ""}
    <div class="s-public-session" id="webPublicSession">
      <div class="s-lab"><h4>${tn("publicSessionTitle")}</h4><${InfoTip} text=${tn("publicSessionTip")} name=${tn("publicSessionTitle")} /></div>
      <div class="grid2">
        <div class=${fc("field", "plAbs")}><label for="webPublicSessionAbsolute">${tn("publicSessionAbsolute")}<${Impact} schema=${schema} field="web.session.public_link.absolute_hours" /></label><input id="webPublicSessionAbsolute" type="number" min="1" max="168" step="any"
          class=${errors.plAbs ? "invalid" : ""} value=${f.plAbs} onInput=${(e) => set("plAbs")(e.target.value)} /><${Feedback} error=${errors.plAbs} />
          ${!errors.plAbs && !errors.abs && (value(f.plAbs) === null || plAbsNow < plAbsAsked) ? html`<${InEffect} text=${tn("hoursValue", plAbsNow)} why=${plAbsNow < plAbsAsked ? (plAbsQuick < plAbsAsked ? tn("publicSessionQuick") : tn("cappedBySession")) : null} />` : null}</div>
        <div class=${fc("field", "plIdle")}><label for="webPublicSessionIdle">${tn("publicSessionIdle")}<${Impact} schema=${schema} field="web.session.public_link.idle_minutes" /></label><input id="webPublicSessionIdle" type="number" min="5" max="1440" step="any"
          class=${errors.plIdle ? "invalid" : ""} value=${f.plIdle} onInput=${(e) => set("plIdle")(e.target.value)} /><${Feedback} error=${errors.plIdle} />
          ${!errors.plIdle && !errors.plAbs && !errors.abs && !errors.idle && (value(f.plIdle) === null || plIdleNow < plIdleAsked) ? html`<${InEffect} text=${tn("minutesValue", Math.round(plIdleNow))} why=${plIdleNow < plIdleAsked ? (plIdleQuick < plIdleAsked ? tn("publicSessionQuick") : tn("cappedBySession")) : null} />` : null}</div>
      </div>
      ${!named ? html`<p class="note s-public-session-quick" id="webPublicSessionQuick">${tn("publicSessionNeedsHostname")}</p>` : null}
      <p class="note">${tn("publicSessionCeiling")}</p>
    </div>
      ${/* Refs #3061 (P2b): the QR code on a new device's sign-in page (a web-only fleet's "Sign in with another device"). */ ""}
      <label class=${fc("check", "loginQr")}><input id="webLoginQr" type="checkbox" checked=${f.loginQr} aria-describedby="webLoginQr-hint" onChange=${(e) => set("loginQr")(e.target.checked)} /><span>${tn("webLoginQr")}</span><${Impact} schema=${schema} field="web.login_qr" /></label>
      <p class="note" id="webLoginQr-hint">${tn("webLoginQrHint")}</p>
      <details class="s-setting-details"><summary>${layoutText("revSessionDetails")}</summary><p class="note">${tn("publicSessionHint")}</p><p class="note">${tn("webNotifyLoginHint")}</p></details>
    </section>`)}
          ${!overPublicLink ? html`<${WebAuthorityCard} ctx=${ctx} staged=${staged} />` : null}
          ${/* A tab whose shell is from before Settings → Hub (its app-route.js has no "hub"): the Hub cards stay here. */ ""}
          ${!SETTINGS_SECTIONS.includes("hub") ? html`<${HubSection} hubHost=${!!ctx.fleet.hub?.hubId} hubOrigin=${ctx.fleet.hub?.webOrigin} />` : null}
          <details class="drawer s-terminal-disclosure"><summary>${tn("webTerminalTitle")}</summary><div class="drawer-body">${lock(html`<section class="card s-access-terminal"><h3>${tn("webTerminalTitle")}</h3>
      <p class="note">${tn("webTerminalHint")}</p>
      <label class=${fc("check", "termOn")}><input id="webTerminalEnabled" type="checkbox" checked=${f.termOn} onChange=${(e) => set("termOn")(e.target.checked)} /><span>${tn("webTerminalEnabled")}</span><${Impact} schema=${schema} field="web_terminal.enabled" /></label>
      <div class="grid2">
        <div class=${fc("field", "termTtl")}><label for="webTerminalTtl">${tn("webTerminalTtl")}</label><input id="webTerminalTtl" type="number" min="1" max="20" step="1"
          class=${errors.termTtl ? "invalid" : ""} value=${f.termTtl} onInput=${(e) => set("termTtl")(e.target.value)} /><${Feedback} error=${errors.termTtl} />
          ${value(f.termTtl) === null ? html`<${InEffect} text=${tn("minutesValue", 10)} />` : null}</div>
      </div>
    </section>`)}</div></details>
        </div>
      </${SettingsTabPanel}>
      <${SettingsTabPanel} group="access" id="guests" active=${accessTab === "guests"}>
        ${!overPublicLink ? html`<${GuestsCard} ctx=${ctx} staged=${staged} />` : html`<p class="note">${tn("webPublicRefused")}</p>`}
      </${SettingsTabPanel}>
      <${SettingsTabPanel} group="access" id="muse" active=${accessTab === "muse"}>
        ${!overPublicLink ? html`<${MuseDoorCard} openSharing=${() => setAccessTab("sharing")} hostname=${(web.public_link && web.public_link.hostname) || ""} active=${accessTab === "muse"} />` : html`<p class="note">${tn("webPublicRefused")}</p>`}
      </${SettingsTabPanel}>
      <${SettingsTabPanel} group="access" id="sharing" active=${accessTab === "sharing"}>
        <div class="s-access-stack">
          ${lock(html`<section class="card s-public-entry"><h3>${layoutText("revPublicEntry")}</h3>
      <label class=${fc("check", "pub")}><input id="publicWebLink" type="checkbox" checked=${f.pub} onChange=${(e) => set("pub")(e.target.checked)} /><span>${tn("publicLink")}</span><${Impact} schema=${schema} field="web.public_link.allow_public" /></label>
      <p class="note">${tn("publicLinkHint")}</p>
      <div class="grid2" id="publicFixedAddress">
        <div class=${fc("field", "hostname")}><label for="publicWebHostname">${tn("namedHostname")}</label><input id="publicWebHostname" type="text" value=${f.hostname} placeholder="agend.example.com" class=${errors.hostname ? "invalid" : ""} onInput=${(e) => set("hostname")(e.target.value)} /><${Feedback} error=${errors.hostname} /></div>
        <div class=${fc("field", "originPort")}><label for="publicWebOriginPort">${tn("namedOriginPort")}</label><input id="publicWebOriginPort" type="number" min="1024" max="65535" value=${f.originPort} class=${errors.originPort ? "invalid" : ""} onInput=${(e) => set("originPort")(e.target.value)} /><${Feedback} error=${errors.originPort} /></div>
      </div>
      <p class="note">${tn("namedTunnelHint")} <a href="https://github.com/songsid/AgEnD/blob/main/docs/named-tunnel.md" target="_blank" rel="noopener noreferrer">${tn("namedTunnelSetup")}</a></p>
      ${String(f.hostname || "").trim() ? html`<${NamedLinkTest} hostname=${f.hostname} port=${f.originPort} protocol=${f.protocol} />` : null}
      ${!named && !String(f.previewHost || "").trim() ? html`<p class="fixed-preview-needs lbar" id="publicPreviewNeedsFixed" role="note" tabindex="-1">${tn("previewNeedsFixedHost")}</p>` : null}
      ${named || String(f.previewHost || "").trim() ? html`<${FixedPreviewAddress} field=${html`<div class=${fc("field", "previewHost")}><label for="publicWebPreviewHostname">${tn("previewHostname")}<${Impact} schema=${schema} field="web.public_link.preview_hostname" /></label><input id="publicWebPreviewHostname" type="text" value=${f.previewHost} placeholder=${previewHostPlaceholder(f.hostname)} class=${errors.previewHost ? "invalid" : ""} onInput=${(e) => set("previewHost")(e.target.value)} /><${Feedback} error=${errors.previewHost} /></div>`}
        hostname=${String(f.previewHost || "").trim()} placeholder=${previewHostPlaceholder(f.hostname)} originPort=${f.originPort} saved=${bareHost(f.previewHost) !== "" && bareHost(f.previewHost) === bareHost(web.public_link && web.public_link.preview_hostname)} port=${previewPortOf(ctx.fleet)} />` : null}
      <div class="grid2">
        <div class=${fc("field", "ttl")}><label for="publicWebTtl">${tn(named ? "publicTtlNamed" : "publicTtl")}</label><input id="publicWebTtl" type="number" min=${named ? "0" : "1"} max=${named ? "10080" : "480"} step="1" class=${errors.ttl ? "invalid" : ""} value=${f.ttl} onInput=${(e) => set("ttl")(e.target.value)} /><${Feedback} error=${errors.ttl} /></div>
        <div class=${fc("field", "protocol")}><label for="publicWebProtocol">${tn("publicProtocol")}</label><${Select} id="publicWebProtocol" value=${f.protocol} onChange=${set("protocol")} options=${["http2", "quic", "auto"]} /></div>
      </div>
      ${named ? html`<p class="note" id="publicTtlNamedHint">${tn("publicTtlNamedHint")}</p>` : null}
      ${named || f.autoOpen ? html`<label class=${fc("check", "autoOpen")}><input id="publicAutoOpen" type="checkbox" checked=${f.autoOpen} onChange=${(e) => set("autoOpen")(e.target.checked)} /><span>${tn("publicAutoOpen")}</span><${Impact} schema=${schema} field="web.public_link.auto_open" /></label>
      <p class="note">${tn("publicAutoOpenHint")}</p><${Feedback} error=${errors.autoOpen} />` : null}

      <div class="s-public-credentials"><${PublicTunnelToken} /></div>
    </section>`)}
          ${/* M-3278 (decision 7933bf90): the fixed link's token over the public link too, for its admin — outside the locked fields. */ ""}
          ${overPublicLink ? html`<section class="card s-public-entry"><div class="s-public-credentials"><${PublicTunnelToken} /></div></section>` : null}
          <div class="s-sharing-list"><h3>${layoutText("revReadOnlySharing")}</h3><p class="note">${layoutText("revSharingOrigin")}</p><${OfficeSharesCard} /><${PageSharesCard} /></div>
        </div>
      </${SettingsTabPanel}>` : null}
    ${has("chat") ? lock(html`<section class="card s-web-chat"><h3>${layoutText("messageBehavior")}</h3>
      ${toggleRow("echo", "webEchoToChannel", "webEcho", "webEchoHint", "web.echo_to_channel")}
    </section>`) : null}
    ${has("dashboard") ? lock(html`<section class="card s-dashboard-features"><h3>${layoutText("dashboardFeatures")}</h3>
      ${toggleRow("log", "webLogTab", "webLogTab", "webLogTabHint", "web.log_tab")}
      ${toggleRow("thinking", "webLogThinking", "webLogThinking", "webLogThinkingHint", "web.log_thinking", false, false)}
      ${toggleRow("dashboardPreview", "webDashboardPreview", "webDashboardPreview", "webDashboardPreviewHint", "web.dashboard_preview", false, false,
        schema?.dashboard_preview_running === false ? t("settingsPreview.none") : null)}
      ${toggleRow("usagePub", "webUsagePublic", "webUsagePublic", "webUsagePublicHint", "web.usage_report_on_public_link")}
      ${toggleRow("levels", "webOfficeLevels", "webOfficeLevels", "webOfficeLevelsHint", "web.office_levels")}
      ${toggleRow("cdn", "webPreviewCdn", "webPreviewCdn", "webPreviewCdnHint", "web.preview_cdn")}
    </section>`) : null}
    ${has("dashboard") && !overPublicLink ? html`<${LevelTitlesCard} />` : null}
    ${has("dashboard") ? html`<${ArchiveFilesSetting} />` : null}
    ${has("dashboard") ? html`<${UploadLimitsSetting} web=${web} onSaved=${() => ctx.reload()} />` : null}
    ${has("readonly") ? html`<div class="s-effective-view"><p class="s-effective-notice"><${Icon} name="info" size=${18} />${layoutText("revEffectiveHint")}</p>
      <section class="card s-web-readonly"><h3 class="sr-only">${tn("webReadOnlyTitle")}</h3>
        <div class="s-ro-columns" aria-hidden="true"><span>${layoutText("effectiveKey")}</span><span>${layoutText("effectiveValue")}</span><span>${layoutText("effectiveSource")}</span></div>
        ${["web", "web_terminal"].map(group => html`<h4 class="s-ro-group">${group === "web" ? tn("sec_web-dashboard") : tn("webTerminalTitle")}</h4>
          <dl class="s-web-ro">${WEB_READ_ONLY.filter(k => k.startsWith(`${group}.`)).map((k) => html`<div key=${k}><dt><code>${k}</code></dt><dd class="s-ro-value">${shown(k)}</dd><dd class="s-ro-source" aria-label=${layoutText("effectiveSource")}><span class="tag">${layoutText(configured(k) ? "effectiveSourceConfig" : "effectiveSourceDefault")}</span></dd></div>`)}</dl>`)}
      </section><div class="s-effective-footnotes"><p class="note">${tn("webReadOnlyLead")}</p><p class="note">${tn("webSearchHint")}</p></div>
    </div>` : null}
  </div>`;
}
/**
 * Developer: the fleet model as YAML or JSON, to read, copy, download — or edit. #2347: an edit's Apply stages its
 * writes in the Save bar like every form's change (Save writes them, in order, then one apply; Discard drops them),
 * and the editor keeps the edit while they wait — or comes back to it after a Save that did not land.
 */
function Developer({ ctx }) {
  const mine = [...ctx.staged].find(([k]) => isYamlKey(k));
  const held = mine && mine[1].yaml ? mine[1].yaml : null;
  const heldCount = [...ctx.staged.keys()].filter(isYamlKey).length;
  const [fmt, setFmt] = useState(held ? held.fmt : "yaml");
  const [editing, setEditing] = useState(!!held);
  const model = fleetModel(ctx.fleet);
  const text = fmt === "yaml" ? toYaml(model) : JSON.stringify(model, null, 2);
  const [draft, setDraft] = useState(held ? held.text : text);
  const [msg, setMsg] = useState(null);
  useEffect(() => { if (!editing) setDraft(text); }, [text, editing]);
  // The edit as staged: one that goes (its Save began, or Discard) leaves the editor on what is in force; one that comes
  // back (a Save that did not land all of it) is the editor's text again.
  const heldText = held ? held.text : null;
  const was = useRef(heldText);
  useEffect(() => {
    if (heldText !== null && heldText !== was.current) { setFmt(held.fmt); setDraft(heldText); setEditing(true); }
    else if (heldText === null && was.current !== null) { setEditing(false); setMsg(null); }
    was.current = heldText;
  }, [heldText]);
  // The forms' own unsaved changes to the same settings come first: the editor is for reading until they are saved.
  const blocked = formsStaged(ctx.staged);
  const copy = () => { try { navigator.clipboard.writeText(text).then(() => setMsg({ text: tn("copied") }), () => setMsg({ error: tn("failed") })); } catch { setMsg({ error: tn("failed") }); } };
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toYaml(fleetModel(ctx.fleet))], { type: "text/plain" }));
    a.download = "agend-settings.yaml";   // M-5222: channels, defaults and agents only, not the whole fleet.yaml
    a.click(); URL.revokeObjectURL(a.href);
  };
  const save = () => {
    let parsed;
    try { parsed = fmt === "yaml" ? fromYaml(draft) : JSON.parse(draft || "{}"); }
    // By name, not by import: an open tab may hold the release settings-model.js, which has no UnsupportedYaml (#4688 skew).
    catch (e) { setMsg({ error: e && e.name === "UnsupportedYaml" ? t("settingsYamlEditor.unsupported", e.value) : e.message }); return; }
    if (!parsed || typeof parsed !== "object") { setMsg({ error: tn("expectedMapping") }); return; }
    if (formsStaged(ctx.staged)) { setMsg({ error: tn("devFormsUnsaved") }); return; }
    const requests = fullModelRequests(parsed, ctx.fleet);
    // An Apply again replaces the edit staged before: what it writes is this text's difference from what is in force.
    for (const k of ctx.staged.keys()) if (isYamlKey(k)) ctx.unstage(k);
    was.current = null;                                  // its own Apply: not an edit that went (the editor stays on it)
    if (!requests.length) { setMsg({ text: tn("noChanges") }); return; }
    const yaml = { fmt, text: draft };
    let staged = 0;
    for (const [i, r] of requests.entries()) {
      if (ctx.stage(`${YAML_KEY}${i}`, { label: `${r.method} ${decodeURIComponent(r.url.replace("/api/settings/", ""))}`, impact: requestImpact(ctx.schema, r), request: r, yaml }, true)) staged++;
    }
    setMsg(staged ? { text: tn("devStaged", staged) } : null);
  };
  return html`<section class="card s-dev">
    <div class="s-dev-bar">
      <div class="seg-inline" role="group" aria-label=${tn("format")}>
        ${["yaml", "json"].map((k) => html`<button key=${k} type="button" class=${`btn btn-sm${fmt === k ? " on" : ""}`} aria-pressed=${fmt === k ? "true" : "false"} onClick=${() => setFmt(k)}>${k.toUpperCase()}</button>`)}</div><p class="s-dev-context"><${Icon} name="info" size=${15} />${layoutText("revEditorContext")}</p>
      <div class="s-dev-actions"><button type="button" class="btn btn-sm" disabled=${blocked && !editing} title=${blocked && !editing ? tn("devFormsUnsaved") : undefined} onClick=${() => setEditing(!editing)}>${editing ? tn("viewMode") : tn("editMode")}</button>
      <button type="button" class="btn btn-sm" title=${tn("copy")} onClick=${copy}><${Icon} name="copy" size=${14} /><span class="lbl">${tn("copy")}</span></button>
      <button type="button" class="btn btn-sm" title=${tn("devDownload")} onClick=${download}><${Icon} name="download" size=${14} /><span class="lbl">${tn("devDownload")}</span></button></div>
    </div>
    ${editing ? html`<textarea class="s-yaml" aria-label=${tn("devEditor")} spellcheck=${false} wrap="off" value=${draft} onInput=${(e) => setDraft(e.target.value)}></textarea>
        <div class="save-row"><button type="button" class="btn btn-primary" disabled=${blocked} onClick=${save}>${tn("devApply")}</button><span class="note">${tn("devApplyHint")}</span></div>`
      : html`<pre class="s-yaml" tabindex="0">${text}</pre>`}
    <div class="s-dev-state"><span class="s-dev-file">fleet.yaml</span><${Icon} name=${editing ? "edit" : "view"} size=${14} /><span>${layoutText(editing ? "developerEditing" : "developerReadOnly")}</span></div>
    ${blocked ? html`<p class="note s-dev-blocked" role="status">${tn("devFormsUnsaved")}</p>`
      : held && !msg ? html`<p class="note s-dev-held" role="status">${tn("devStaged", heldCount)}</p>` : null}
    ${msg ? html`<p class=${`feedback${msg.error ? " error" : ""}`} role="status">${msg.error || msg.text}</p>` : null}
  </section>`;
}

/**
 * #2347: the section's Save. Shown while anything is unsaved: how many changes, what they will cost, Discard and Save —
 * Save waits while a field is invalid ("Fix 1 field to save").
 */
export function PendingBar({ staged, busy, onApply, onDiscard, section, defaults }) {
  // Resolve inheritance against the same defaults that this Save will write.
  const options = staged.get("defaults:account")?.request?.body?.backend_options ?? defaults?.backend_options;
  const changes = [...staged.values()];
  // What Save will cost, one line each: a change that knows its own words (the shared agent settings: how many agents
  // restart) says them; any other says its impact label.
  const costs = [];
  for (const c of changes) {
    if (c.invalid) continue;
    if (c.request?.method === "PATCH" && /^(agent|classic):/.test(c.stageKey)) {
      for (const [backend, edit] of Object.entries(c.request.body?.backend_options ?? {})) {
        if (!edit || !Object.hasOwn(edit, "credential_profile")) continue;
        const target = edit.credential_profile ?? options?.[backend]?.credential_profile;
        const account = typeof target !== "string" || !target.trim() || target.trim().toLowerCase() === "default" ? t("accounts.def") : target;
        costs.push(c.label + t("accountSave.suffix", account));
      }
    }
    for (const line of Array.isArray(c.notes) && c.notes.length ? c.notes : [impactText(c.impact)]) if (!costs.includes(line)) costs.push(line);
  }
  const invalid = changes.filter((c) => c.invalid).length;
  // #2382 review: a field to fix in another section is named, and the message goes there (its field focused).
  const elsewhere = changes.find((c) => c.invalid && c.section && c.section !== section);
  const problem = elsewhere || changes.find((c) => c.invalid && c.target);
  const count = stagedChangeCount(staged);
  return html`<div data-trust="panel-controls" class="s-pending" role="region" aria-label=${tn("pendingRegion")}>
    <strong>${tn("changesPending", count)}</strong>
    <span class="note">${costs.join(" · ")}</span>
    <span class="s-pending-actions">
      ${!invalid ? null : problem ? html`<button type="button" class="link-btn feedback error s-fix" role="status" onClick=${() => goToTarget(problem.section || section, problem.target)}>${elsewhere ? tn("fixToSaveIn", invalid, tn(`sec_${elsewhere.section}`)) : tn("fixToSave", invalid)}</button>`
        : html`<span class="feedback error s-fix" role="status">${tn("fixToSave", invalid)}</span>`}
      <button type="button" class="btn" onClick=${onDiscard} disabled=${busy}>${tn("discard")}</button>
      <button type="button" class="btn btn-primary" onClick=${onApply} disabled=${busy || invalid > 0} title=${busy ? tn("applyBusyLocal") : undefined}>${tn("applyChanges")}</button>
    </span>
  </div>`;
}

/** The Apply in hand (the app's, settings-apply.js): its writes, its job, and a restart when one is needed. */
export function OperationCard({ op, schema, fleet, classic, live }) {
  const [restarting, setRestarting] = useState(false);
  const busy = opBusy(op);                                 // nothing to dismiss while it, or its restart, runs
  const phaseBusy = ["writing", "posting", "watching"].includes(op.phase);
  const job = op.job;
  const rows = (job && job.targets) || [];
  // A fleet row of kind "hot" is connections starting without a restart (#1519 P6), not AgEnD restarting.
  const fleetRestarting = job && job.status === "running" && rows.some((r) => r.target === "fleet" && r.status === "running" && r.kind !== "hot");
  const needsRestart = rows.some((r) => r.status === "restart-required");
  const failedRows = rows.some((r) => r.status === "failed");
  const mismatch = schema && schema.fleet_signature_mismatch;
  // S-92: a fleet with no chat connection — its restart is recorded in the dashboard's Notices, not a chat channel.
  const webOnly = useStore(appStore).connections === 0;
  const title = op.phase === "failed" ? tn("applyPartial") : fleetRestarting ? tn("restartFleetTitle") : busy ? tn("applying")
    : failedRows ? tn("applyPartial") : needsRestart ? tn("applyRestartNeeded") : tn("applyDone");
  const note = op.phase === "failed" ? (op.error === "busy" ? tn("applyBusy") : op.error ? tn("applyStepFailed", applyErrorText(op.error, op.message)) : "")
    : fleetRestarting ? tn("restartFleetWaiting") : op.lostJob ? tn("applyLostJob")
    : job && job.overdue ? tn("applyStillWorking", Math.round((job.elapsed_ms || 0) / 1000))
    : mismatch && needsRestart ? tn("signatureMismatch", mismatch.join(", ")) : needsRestart ? tn(webOnly ? "applyRestartHintWebOnly" : "applyRestartHint") : "";
  const lease = useLease("operation-card");
  const restart = async () => {
    // The yes is for the job this card shows: it restarts AgEnD for that job only, and only while the card stands.
    const forJob = { opId: op.id, jobId: op.job && op.job.id };
    if (!(await ask(tn(webOnly ? "restartFleetConfirmWebOnly" : "restartFleetConfirm"), { title: tn("restartFleetButton"), confirmLabel: tn("restartFleetButton"), danger: true }))) return;
    if (!lease.current()) return;
    setRestarting(true);
    const res = await restartFleet(forJob);
    if (!lease.current()) return;
    setRestarting(false);
    if (!res.ok) {
      const secs = res.body && res.body.retry_after_seconds;
      toast(secs ? tn("restartFleetRateLimited", (res.body && res.body.error) || "", Math.ceil(secs / 60)) : tn("restartFleetRefused", (res.body && res.body.error) || tn("applyFailed")), false);
    }
  };
  const icon = (s) => (s === "done" ? "check" : s === "failed" ? "alert" : s === "waiting" ? "clock" : s === "running" ? "restart" : null);
  return html`<section class=${`card s-op ${op.phase}`} role="status" aria-live="polite">
    <div class="s-op-head"><strong>${title}</strong><span class="grow"></span>
      ${busy ? null : html`<button type="button" class="icon-btn" aria-label=${t("app.close")} title=${t("app.close")} onClick=${dismissOperation}><${Icon} name="close" size=${16} /></button>`}</div>
    ${note ? html`<p class="note">${note}</p>` : null}
    ${op.steps.length ? html`<ul class="s-op-steps">${op.steps.map((s, i) => html`<li key=${i} class=${`s-step ${s.status}`}>
      <span class="s-step-icon" aria-hidden="true">${icon(s.status) ? html`<${Icon} name=${icon(s.status)} size=${14} />` : "·"}</span>
      <span class="grow">${s.label}</span>
      <span class="note">${s.status === "waiting" ? tn("stepWaiting") : s.status === "skipped" ? tn("stepSkipped") : s.status === "failed" ? (s.error ? applyErrorText(s.error, s.message) : tn("applyFailed")) : s.note || (s.notes?.length ? s.notes.join(" · ") : s.sharedDefaults ? tn(s.sharedDefaults === "restart" ? "defaultIdentityRestart" : "defaultIdentityNext") : impactText(s.impact))}</span></li>`)}</ul>` : null}
    ${rows.length ? html`<ul class="s-op-steps">${rows.map((r) => html`<li key=${r.target} class=${`s-step ${r.status}`}>
      <span class="s-step-icon" aria-hidden="true">${r.status === "done" ? html`<${Icon} name="check" size=${14} />` : r.status === "failed" ? html`<${Icon} name="alert" size=${14} />` : r.status === "restart-required" ? html`<${Icon} name="restart" size=${14} />` : "·"}</span>
      <span class="grow"><span class="s-op-name">${r.target === "fleet" ? "AgEnD" : labelOf(defaultIdentityRecord(r.target, fleet, classic, live))}</span>
        ${r.target !== "fleet" && labelOf(defaultIdentityRecord(r.target, fleet, classic, live)) !== r.target ? html`<small class="note s-op-slug">${r.target}</small>` : null}</span>
      <span class="note">${r.target === "fleet" && r.status === "running" ? tn(r.kind === "hot" ? "connStartingNow" : "restartFleetTitle") : r.status === "restart-required" ? tn("applyRestartNeeded") : r.status === "next-start" || r.kind === "next-start" ? tn("defaultIdentityPending")
        : r.settled_by === "no-change" ? tn("applyNoChange") : r.settled_by === "fleet-restart" ? tn("viaRestart") : r.kind === "hot" ? tn("impactNow") : tn("impactAgent")}</span>
      ${r.error ? html`<span class="feedback error">${r.error}</span>` : null}</li>`)}</ul>` : null}
    ${job && job.error ? html`<p class="feedback error">${job.error}</p>` : null}
    ${needsRestart && !mismatch && !phaseBusy ? html`<div class="save-row"><button type="button" class="btn btn-primary" disabled=${restarting || op.restart === "busy"} onClick=${restart}>
      ${restarting || op.restart === "busy" ? tn("restartFleetBusy") : tn("restartFleetButton")}</button></div>` : null}
  </section>`;
}

function HelpDialog({ onClose }) {
  return html`<${Dialog} title=${tn("helpTitle")} onClose=${onClose} actions=${html`<button type="button" class="btn btn-primary" onClick=${onClose}>${tn("close")}</button>`}>
    <ul class="help-list">${["help1", "help2", "help3", "help4", "help5", "help6"].map((k) => html`<li key=${k}>${tn(k)}</li>`)}</ul>
  </${Dialog}>`;
}

export { worstImpact, ACCESS_MODES };

function PublicTunnelToken() {
  const lease = useLease("public-tunnel-token");
  const [secret, setSecret] = useState("");
  const [present, setPresent] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [message, setMessage] = useState("");
  const base = "/api/settings/public-tunnel-token";
  const refresh = async () => {
    const result = await api(base);
    if (lease.current() && result.ok) setPresent(result.body?.[0]?.token_present === true);
  };
  useEffect(() => { refresh().catch(() => {}); return () => setTypedTunnelToken(""); }, []);
  const go = async (clear) => {
    if (inFlight.current || !clear && !secret) return;
    const value = secret;
    setSecret(""); setTypedTunnelToken(""); inFlight.current = true; setBusy(true); setMessage("");
    const key = newKey("tunnel-token");
    try {
      const prepared = await api(`${base}/verify`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(clear ? { clear: true } : { secret: value }) });
      if (!lease.current()) return;
      if (!prepared.ok && prepared.body?.error_code === "invalid_tunnel_token") { setMessage(tn("namedTokenInvalid")); return; }
      if (!prepared.ok) throw Error("refused");
      const applied = await confirmedWrite(`${base}/apply`, { method: "POST", key, label: tn(clear ? "namedTokenClear" : "namedTokenSet"), body: { verification_id: prepared.body?.verification_id, idempotency_key: key } });
      let body = applied.body || {};
      for (let n = 0; applied.ok && body.job_id && body.result === "applying" && n < 60; n++) {
        await new Promise(r => setTimeout(r, 250));
        const status = await api(`${base}/apply/${encodeURIComponent(body.job_id)}`);
        if (status.ok) body = status.body || body;
      }
      if (lease.current()) {
        setMessage(tn(applied.ok && body.result === "reloaded" ? "namedTokenSaved" : body.result === "pending_confirmation" ? "awaitingConfirmation" : "applyFailed"));
        await refresh();
      }
    } catch { if (lease.current()) setMessage(tn("applyFailed")); }
    finally { inFlight.current = false; if (lease.current()) setBusy(false); }
  };
  return html`<section class="card s-tunnel-token"><div class="s-token-head"><h3>${tn("namedToken")}</h3><span class="tag">${present ? tn("keyConfigured") : tn("keyNotConfigured")}</span></div>
    <p class="note">${tn("namedTokenHint")}</p>
    <details class="s-token-editor"><summary>${layoutText(present ? "revUpdateCredential" : "revSetCredential")}</summary><div class="s-token-editor-body"><input class="s-token-input" id="publicTunnelToken" type="password" autocomplete="new-password" aria-label=${tn("namedToken")} value=${secret} onInput=${e => { setSecret(e.target.value); setTypedTunnelToken(e.target.value); }} />
    <div class="s-token-actions"><button type="button" class="btn btn-sm" disabled=${busy || !secret} onClick=${() => go(false)}>${tn("namedTokenSet")}</button>
    <button type="button" class="btn btn-sm" disabled=${busy || !present} onClick=${() => go(true)}>${tn("namedTokenClear")}</button></div></div></details>
    ${message ? html`<p class="note" role="status">${message}</p>` : null}
  </section>`;
}
