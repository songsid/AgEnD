import { describe, it, expect, vi } from "vitest";
import { page, settle, h } from "./helpers/app-harness.js";
import type { NeedsYouReason } from "../src/needs-you.js";
import { occurrence, isRead, personalNotice, countNeeds, proposalNeed, updateNeedOf, installNeedsReads } from "/assets/needs-read.js";

// Compile-time exhaustiveness for the server union, plus the viewer projections.
const visibility = {
  request_context_cutover: false, read_only_unavailable: false, host_health: false, compatibility: false, contact_request: false,
  contact_restricted_suggestion: true, hang: false, exited: false, assist: false, question: false,
  permission: false, dangerous_command: false, login: false, dialog: false, grok_free_usage: false,
  terminal_input: false, codex_policy_recourse: false, general_windows_offline: false, general_location_hold: false,
  model_unavailable: false, model_switch: true, auth_paused: false, stale_auth: false, claude_session_refused: false, claude_safeguard: false, claude_safeguard_undo: true,
  crashed: false, usage_limit: false, native_pane_hold: false, backend_missing: false, mcp_missing: true,
  connector_signin: false, delivery_uncertain: false, delivery_failed: false, deliveries_held: false, unsent_text: false, missed_offline: true, task_review: false,
  task_blocked: false, task_stalled: false, backend_signin: false, config_invalid: false, config_fallback: false,
  hub_proposal: false, hub_execution_hold: false, hub_unavailable: false, hub_member_unavailable: false,
  hub_share_lapsed: false, hub_share_blocked: false, hub_address: false, hub_external_spike: false, hub_room_history: false, hub_access: false, hub_unanswered: false, hub_policy_setup: false, tmux_hold: false, sub_topic_uncommitted: false,
  web_prompt: false, hub_owner_question: false, contact_verify_needed: false,
} satisfies Record<NeedsYouReason | "web_prompt" | "hub_owner_question" | "contact_verify_needed", boolean>;
function mark(item: unknown) {
  const { key, revision } = occurrence(item);
  return { [key]: revision };
}
const ends = { id: "keepalive:ends_soon:claude-code:studio:1", type: "backend", instance: "", reason: "backend_signin", since: 1,
  detail: "Claude Code · studio", keepAlive: true, signIn: { backend: "claude-code", profile: "studio" } };
const danger = { id: "awaiting:a:1", type: "awaiting_input", reason: "dangerous_command", instance: "a", since: 1, detail: "Never run this" };
describe("display-only reads", () => {
  it.each(Object.entries(visibility))("%s has an independent read and undo", (reason, hide) => {
    const row = { id: reason, type: reason.startsWith("contact") ? "contact" : "instance", reason, since: 1 };
    expect(personalNotice(row)).toBe(hide);
    expect(countNeeds({ needs: [row] }, mark(row))).toBe(0);
    expect(countNeeds({ needs: [row] }, {})).toBe(1);
    expect(isRead({ ...row, since: 2 }, mark(row))).toBe(false);
  });
  it("tracks meaningful changes and ignores sampled metrics and countdowns", () => {
    for (const [one, two] of [
      [{ actions: [{ label: "A" }] }, { actions: [{ label: "B" }] }],
      [{ card: { question: "old" } }, { card: { question: "new" } }],
      [{ deliveryIds: ["1"] }, { deliveryIds: ["1","2"] }],
      [{ contactVerify: { count: 1, revision: "a" } }, { contactVerify: { count: 1, revision: "b" } }],
      [{ quotaGroup: { stateHash: "a" } }, { quotaGroup: { stateHash: "b" } }],
      [{ hostAlert: { level: "warning" } }, { hostAlert: { level: "urgent" } }],
    ]) expect(isRead(two, mark(one))).toBe(false);
    expect(isRead({ hostAlert: { value: 22, updatedAt: 20 } }, mark({ hostAlert: { value: 21, updatedAt: 19 } }))).toBe(true);
    const quiet = { id: "hub-unanswered:notes:1", type: "hub", reason: "hub_unanswered", since: 1 };   // S-699: one more question is no new item
    expect(isRead({ ...quiet, hubUnanswered: { count: 9 } }, mark({ ...quiet, hubUnanswered: { count: 8 } }))).toBe(true);
    expect(isRead(proposalNeed({ id: "p", remaining_ms: 5 }), mark(proposalNeed({ id: "p", remaining_ms: 6 })))).toBe(true);
    expect(isRead(updateNeedOf({card:{ failureId: "new" }}, "failed"), mark(updateNeedOf({card:{ failureId: "old" }}, "failed")))).toBe(false);
    const quota = { stateHash: "same", resetsAt: 10, resetPassed: false };
    expect(isRead({quotaGroup: {...quota, resetsAt: 11}}, mark({quotaGroup: quota}))).toBe(true);
    expect(isRead({quotaGroup: {...quota, resetPassed: true}}, mark({quotaGroup: quota}))).toBe(false);
    expect(personalNotice(ends)).toBe(true);
    expect(isRead({ ...ends, detail: "New deadline" }, mark(ends))).toBe(false);
    expect(personalNotice({ ...ends, id: "keepalive:needs_sign_in:claude-code:studio:2" })).toBe(false);
  });

  it("mounts the real panel, hides and restores an expiry notice, retains the warning and writes only personal state", async () => {
    const p = page({ url: "http://127.0.0.1:19280/ui/needs" });
    const original = globalThis.fetch;
    try {
      const reads: Record<string,string> = {};
      const fetch = vi.fn(async (url: string, init: any = {}) => {
        if (init.body) {
          const v = JSON.parse(init.body);
          expect(Object.keys(v).sort()).toEqual(["epoch", "key", "read", "revision"]);
          if (v.read) reads[v.key] = v.revision; else delete reads[v.key];
        }
        return { ok: true, json: async () => ({ epoch: "tab", reads: { ...reads } }) };
      });
      globalThis.fetch = fetch as any;
      const { appStore } = await import("/assets/app-store.js");
      const shell = await import("/assets/app-shell.js");
      (await import("/assets/app-nav.js")).startRouter(p.window);
      const { NeedsPanel } = await import("/ui/js/panel-needs.js");
      appStore.set({ ready: true, needsLoaded: true, proposals: [], needs: [ends, danger] });
      installNeedsReads(appStore, { document: { documentElement: { dataset: { prefs: '{"ownerEpoch":"tab"}' } } }, fetch, addEventListener() {} } as any);
      await p.mount(h(NeedsPanel, { navKey: "needs:|1|en" })); await settle(5);
      const click = async (label: string) => {
        const button = p.root.querySelectorAll("button").find((b: any) => b.textContent.trim() === label);
        expect(button, label).toBeTruthy();
        button.click(); await settle(6);
      };
      expect(document.title).toMatch(/^\(2\)/);
      await click("Got it");
      expect(p.root.textContent).not.toContain("studio");
      expect(document.title).toMatch(/^\(1\)/);
      await click("Mark as read");
      expect(shell.needsCount(appStore.get())).toBe(0);
      expect(document.title).not.toMatch(/^\(/);
      expect(p.root.textContent).toContain("Never run this");
      expect(p.root.textContent).toContain("2 waiting");
      await click("Show read");
      expect(p.root.textContent).toContain("studio");
      await click("Mark as unread");
      expect(shell.needsCount(appStore.get())).toBe(1);
      // A read-only session for this person can inspect a hidden reminder, without writing.
      appStore.set({ needs: [ends], needsReads: mark(ends), saveNeedsRead: null });
      await settle(4);
      await click("Hide read");
      expect(p.root.textContent).not.toContain("studio");
      await click("Show read");
      expect(p.root.textContent).toContain("studio");
      expect(p.root.textContent).not.toContain("Mark as unread");
      expect(fetch.mock.calls.filter(([,opts]) => opts?.body).map(([url]) => url)).toEqual(Array(3).fill("/ui/needs/read"));
    } finally { await p.unmount(); p.restore(); globalThis.fetch = original; }
  });
});

it("combines suggestions, verification requests, proposals and updates with the same weights", () => {
  const suggestion = { type: "contact", reason: "contact_restricted_suggestion" };
  const app = { needs: [{ ...suggestion, id: "1" }, { ...suggestion, id: "2" },
    { type: "contact", reason: "contact_verify_needed", contactVerify: { count: 3 } }],
    proposals: [{id:"p"}], updateNeeds: 1, updateRow: updateNeedOf({}, "cant") };
  expect(countNeeds(app, {})).toBe(6);
  expect(countNeeds(app, { ...mark(app.needs[0]), ...mark(app.needs[2]), ...mark(proposalNeed(app.proposals[0])), ...mark(app.updateRow) })).toBe(1);
});

it("ignores a late read from a different sign-in", async () => {
  const set = vi.fn();
  installNeedsReads({ set }, { document: { documentElement: { dataset: { prefs: '{"ownerEpoch":"a"}' } } },
    addEventListener() {}, fetch: async () => ({ ok: true, json: async () => ({ epoch: "b", reads: mark(danger) }) }) } as any);
  await settle(4);
  expect(set).toHaveBeenLastCalledWith({ needsReads: null, saveNeedsRead: null, loadingNeedsReads: false });
});
