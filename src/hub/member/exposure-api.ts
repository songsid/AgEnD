import { hubPolicyFallback } from "./policy-offer.js";
import { settingsSummary, summaryLine, summaryMessage, type SettingsSummaryPresentation } from "../../settings-summary.js";
/**
 * S3c (S-55): what the member's Settings card reads and does with its exposures — the projection S3a's client expects
 * (docs/design/hub-ui-client.md "HubExposureView", widened with web-claude: `choices` and `pending`) and the owner's
 * three operations. Local-owner only; the HTTP routes (settings-api.ts) refuse the public link, and publish/revise run
 * only as a confirmed Settings replay. Built by S5's member composition from the store, the sender and the agents.
 *
 * P1 shares a representative agent (docs/design/hub-representative-agent.md): the owner picks one of this fleet's
 * configured agents, and the only descriptor published is agent-mode.ts's exact tuple. The DTO keeps its shape for a
 * tab loaded before the change: `choices.dataViews` is the one "agent" entry and `choices.tools` is empty (an old
 * picker needs a tool, so it cannot publish), `policy.tools` is [], and refusals stay inside HubExposureError.
 * A legacy (container) mapping stays durable and withdrawable but says `republish_required` until the owner shares the
 * agent again through the same confirmed, revision-checked publish; it is never converted silently.
 */
import type { HubExecutionReadiness, HubLocalExposure } from "../execution/service.js";
import { HUB_AGENT_MODE, isAgentDescriptor, type HubCannotAnswer } from "./agent-mode.js";
import { HubExposureRefusal, publishExposure, type HubExposureStore, type HubExposureCommit } from "./exposures.js";

export interface HubExposureView {
  agent: string; display: string; kind?: "classic-room"; exposureId: string | null; revision: number;
  state: "published" | "withdrawn" | "frozen"; policy: { dataView: string; tools: string[] } | null;
  enforceable: boolean; reason?: string;
  contactLimit?: boolean; contactLimitNotice?: boolean; sharingPolicyNotice?: boolean;
  /** What the owner can share for this agent: the agent itself (one "agent" entry) and no Hub tools. */
  choices: { dataViews: Array<{ id: string; label: string }>; tools: Array<{ name: string; label: string }> };
  /** A publish waiting for the owner's Settings confirmation (the confirmation layer's), or null. */
  pending: { expiresAt: number } | null;
}
/** One of this fleet's configured agents, as normal delivery addresses it (`name`) and the owner sees it (`display`). */
export interface HubMemberAgent { name: string; display: string; kind?: "classic-room" }
export interface HubPublishInput { agent: string; dataViewId: string; tools: string[]; expectedRevision: number; contactLimit?: boolean }
export interface HubMemberExposureApi {
  list(): HubExposureView[];
  sharingPolicy?: HubExposureStore["sharingPolicy"];
  policyFallbackChoices?: typeof hubPolicyFallback;
  sharingPolicyHolds?: HubExposureStore["sharingPolicyHolds"];
  sharingPolicyHold?: HubExposureStore["sharingPolicyHold"];
  /** waiting (M-4353): how many questions were waiting for this policy when it was saved (not how many reached the agent). */
  saveSharingPolicy?(...args: Parameters<HubExposureStore["saveSharingPolicy"]>): ReturnType<HubExposureStore["saveSharingPolicy"]> & { waiting: number };
  acknowledgeSharingPolicyNotice?(): void;
  acknowledgeContactLimitNotice?(): void;
  /** The confirmation's summary for a publish (checked: a refusal throws HubExposureRefusal). */
  preview(input: unknown): { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
  /** Publish or revise (run only after the owner confirmed). */
  publish(input: unknown, receipt?: HubExposureCommit): HubExposureView;
  /** Withdraw at once: ok once the restrictive state is saved; the Hub learns it with the next snapshot ("pending"). */
  withdraw(exposureId: string, expectedRevision: number, receipt?: HubExposureCommit): Promise<{ remote: "pending" }>;
}

/** A publish request, strictly: unknown keys, odd types or a non-whole revision are refused (unknown_agent covers a bad name). */
export function publishInput(raw: unknown): HubPublishInput {
  const r = raw as Record<string, unknown>;
  if (!r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).some((k) => !["agent", "dataViewId", "tools", "expectedRevision", "contactLimit"].includes(k))) throw new HubExposureRefusal("conflict");
  if (typeof r.agent !== "string" || !r.agent || typeof r.dataViewId !== "string" || !Array.isArray(r.tools) || !r.tools.every((t) => typeof t === "string")
    || !Number.isSafeInteger(r.expectedRevision) || (r.expectedRevision as number) < 0) throw new HubExposureRefusal("conflict");
  if (r.contactLimit !== undefined && typeof r.contactLimit !== "boolean") throw new HubExposureRefusal("conflict");
  return { ...(r.contactLimit !== undefined ? { contactLimit: r.contactLimit as boolean } : {}), agent: r.agent, dataViewId: r.dataViewId, tools: r.tools as string[], expectedRevision: r.expectedRevision as number };
}

export function createHubMemberExposureApi(deps: {
  store: HubExposureStore;
  /** Releases what waited for this share's policy, and returns how many questions were waiting for it (M-4353). */
  policySaved?(exposureId: string): number;
  /** This fleet's configured agents that normal delivery accepts (never the Hub's inventory, never the Hub daemon). */
  agents(): HubMemberAgent[];
  /** S1: after a commit, the snapshot to the Hub (pending). */
  afterCommit(): Promise<unknown>;
  /** The confirmation layer's pending publish for an agent, if any. */
  pending?(agent: string): { expiresAt: number } | null;
  /**
   * S5's representative adapter: asked after this API's own check passes, before the stage and again INSIDE the atomic
   * publish transaction (where it may record the agent's lifecycle against candidate.consentId). Its refusal refuses
   * the publish (not_enforceable) and drops the candidate. Absent (no delivery path composed yet): nothing is
   * shareable — every row is enforceable:false, reason "delivery_unavailable", and publish is refused (#3146 r1).
   */
  readinessCandidate?(candidate: HubLocalExposure): HubExecutionReadiness;
  /** M-3007: the Hub refused the last snapshot by policy — a published row is not shared there ("hub_refused"). */
  refused?(): boolean;
  /** M-3543: is this agent's published share lapsed (its backend/folder changed since it was shared)? */
  lapsed?(agent: string): boolean;
  /** M-5468: why this agent can take no Hub question, as it is set up. It isn't shareable, and a published row says so ("cannot_answer_…"). */
  cannotAnswer?(agent: string): HubCannotAnswer | null;
}): HubMemberExposureApi {
  const agentOf = (name: string) => deps.agents().find((a) => a.name === name) ?? null;
  /** Publish readiness (asked again inside the atomic publish): the exact descriptor of a still-configured agent. */
  const readiness = (c: HubLocalExposure): HubExecutionReadiness => {
    if (!isAgentDescriptor(c)) return { ok: false, reasonCode: "policy-unavailable" };
    if (!agentOf(c.agent) || deps.cannotAnswer?.(c.agent)) return { ok: false, reasonCode: "provider-unavailable" };
    return deps.readinessCandidate ? deps.readinessCandidate(c) : { ok: false, reasonCode: "provider-unavailable" };
  };
  const viewOf = (a: HubMemberAgent): HubExposureView => {
    const row = deps.store.list().find((r) => r.agent === a.name), c = row?.committed ?? null, e = c?.exposure ?? null;
    const legacy = !!c && !!e && e.state !== "withdrawn" && !isAgentDescriptor(c);
    // M-3543: shared, but its backend/folder changed since (#3147: the consent does not carry over) — Share again republishes.
    const lapsed = !legacy && !!e && e.state === "published" && (() => { try { return deps.lapsed?.(a.name) === true; } catch { return false; } })();
    // First: sharing such an agent again would be refused too.
    const cannot = e?.state === "frozen" ? null : deps.cannotAnswer?.(a.name) ?? null;
    const reason = cannot ? `cannot_answer_${cannot}` : legacy ? "republish_required" : lapsed ? "share_lapsed" : !deps.readinessCandidate ? "delivery_unavailable"
      : e?.state === "published" && deps.refused?.() ? "hub_refused" : null;
    return { agent: a.name, display: a.display, ...(a.kind?{kind:a.kind}:{}), exposureId: e?.id ?? null, revision: e?.revision ?? 0, state: e?.state ?? "withdrawn",
      sharingPolicyNotice: deps.store.sharingPolicyNotice?.() || undefined,
      contactLimit: c?.contactLimit !== false, contactLimitNotice: deps.store.contactLimitNotice?.() ?? false,
      policy: e && e.state !== "withdrawn" ? { dataView: e.dataViewId, tools: [...e.allowedTools] } : null,
      enforceable: !reason || reason === "hub_refused", ...(reason ? { reason } : {}),
      choices: { dataViews: [{ id: HUB_AGENT_MODE, label: a.display }], tools: [] }, pending: deps.pending?.(a.name) ?? null };
  };
  const checked = (raw: unknown) => {
    const input = publishInput(raw), a = agentOf(input.agent);
    if (!a) throw new HubExposureRefusal("unknown_agent");
    // A tab from before P1's change may still send a document view: nothing but the agent itself is shareable.
    if (input.dataViewId !== HUB_AGENT_MODE) throw new HubExposureRefusal("unknown_view");
    if (input.tools.length !== 0) throw new HubExposureRefusal("not_enforceable");
    return { input, a };
  };
  return {
    list: () => deps.agents().map(viewOf),
    sharingPolicy: agent => deps.store.sharingPolicy(agent),
    policyFallbackChoices: hubPolicyFallback,
    sharingPolicyHolds: () => deps.store.sharingPolicyHolds(),
    sharingPolicyHold: agent => deps.store.sharingPolicyHold(agent),
    saveSharingPolicy(input, actor, current) {
      const policy = deps.store.saveSharingPolicy(input, actor, current);
      let waiting = 0;
      try { waiting = deps.policySaved?.(input.exposureId) ?? 0; } catch { /* saved: the Hub's resend still delivers */ }
      return { ...policy, waiting };
    },
    acknowledgeSharingPolicyNotice: () => deps.store.acknowledgeSharingPolicyNotice(),
    acknowledgeContactLimitNotice: () => deps.store.acknowledgeContactLimitNotice(),
    preview(raw) {
      const { input, a } = checked(raw);
      const who=a.kind==="classic-room"?[summaryLine(`Share the agent of the ClassicBot room "${a.display}" with the Hub. People you allow on the Hub can ask it. Their questions and its answers are not posted in the room. It may use what people said in the room when it answers them. What it learns from Hub questions may also come up in the room.`,summaryMessage("hub.exposure.summary.classicRoom",a.display))]
        :[summaryLine(`Share "${a.display}" with the Hub`, summaryMessage("hub.exposure.summary.share", a.display)),
          summaryLine("Hub questions go to this agent's own conversation, with its folder and Settings tools", summaryMessage("hub.exposure.summary.context"))];
      return settingsSummary([...who,
        summaryLine(input.contactLimit !== false ? "While answering a Hub question, this agent may not contact other agents" : "While answering a Hub question, this agent may contact other agents",
          summaryMessage(input.contactLimit !== false ? "hub.exposure.summary.contactLimited" : "hub.exposure.summary.contactAllowed")),
        summaryLine(`Revision: ${input.expectedRevision + 1}`, summaryMessage("hub.exposure.summary.revision", input.expectedRevision + 1))]);
    },
    publish(raw, receipt) {
      const { input, a } = checked(raw);
      publishExposure(deps.store, { agent: a.name, providerId: HUB_AGENT_MODE, displayName: a.display, dataViewId: HUB_AGENT_MODE, allowedTools: [],
        expectedRevision: input.expectedRevision, contactLimit: input.contactLimit }, readiness, receipt);
      void deps.afterCommit().catch(() => {});
      return viewOf(a);
    },
    async withdraw(exposureId, expectedRevision, receipt) {
      deps.store.withdraw(exposureId, expectedRevision, receipt);
      void deps.afterCommit().catch(() => {});
      return { remote: "pending" };
    },
  };
}
