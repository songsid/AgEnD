/** Window-local diagnostics only. Never store URLs, parameters, identities or transaction contents. */
const routes = new Set(`
  admin/agent-tests admin/assistant admin/assistant/usage admin/company-join admin/company-join/invitations admin/dashboard
  admin/email admin/email/test admin/enrolment-codes admin/fleet-updates admin/overview admin/pairings
  admin/people-index admin/people-index/refresh admin/people/check admin/people/known admin/people/permissions
  admin/preview-shares admin/recommended-version admin/recommended-version/preview admin/rooms admin/rooms/creators
  admin/session-limits agent-messages agent-requests audit bootstrap email/unsubscribe exposures grants grants/preview
  invitations join/approve join/browser me/agent-request-settings me/email me/fleets me/intro-notice me/prefs
  notices notices/events pairings preview-shares quick-pairing roles roles/apply roles/audit roles/notices
  roles/preview roles/resolve roles/root-self/apply roles/root-self/preview roles/search rooms rooms/candidates
  rooms/events rooms/search security-notices/directory security-notices/member-address session teams teams/candidates
  teams/settings admin/preview-shares/settings admin/preview-shares/search admin/preview-shares/resolve
  me/welcome admin/group-policy admin/group-policy/people/resolve admin/group-policy/people/search
  admin/group-policy/preview admin/group-policy/resolve admin/group-policy/resources/resume admin/group-policy/search
  admin/hub admin/hub-update admin/hub-update/answer admin/hub-update/check admin/hub/name/commit admin/hub/name/prepare
  admin/hub/directory admin/hub/directory/prepare admin/hub/directory/test admin/hub/directory/save
  admin/hub/directory/cancel admin/hub/directory/ca/inspect admin/hub/directory/ca/fetch
`.trim().split(/\s+/));
// Match only registered templates. A wildcard never contributes its value to a key.
const dynamic = `
  preview-shares/* admin/preview-shares/*
  admin/assistant/rooms/*/stop admin/enrolment-codes/*/revoke admin/fleet-updates/*/cancel admin/pairings/*/approve
  admin/fleets/*/revoke admin/fleets/*/exposures admin/exposures/*/freeze admin/rooms/* admin/rooms/*/join
  security-notices/member-address/*/ack security-notices/directory/*/ack quick-pairing/*/stop fleets/*/revoke
  notices/*/ack notices/*/review roles/notices/*/ack agent-messages/* grants/*/extend grants/*
  exposures/*/grant-subjects/search exposures/*/activity exposures/*/rooms exposures/*/sharing exposures/*/test teams/*
  agent-requests/* agent-requests/*/accept agent-requests/*/decline invitations/*/accept invitations/*/decline
  rooms/*/own-agent-candidates rooms/candidates/group/* rooms/*/agent-requests rooms/*/agent-requests/*
  rooms/*/invitations rooms/*/invitations/* rooms/* rooms/*/members rooms/*/members/* rooms/*/read
  rooms/*/office/state rooms/*/pins rooms/*/pins/* rooms/*/messages/* rooms/*/messages/*/reactions
  rooms/*/buttons rooms/*/messages rooms/*/files rooms/*/files/* rooms/*/files/*/inline
  rooms/*/agents/*/picture/* rooms/*/agents/*/character/* pairings/*/confirm pairings/*/cancel
`.trim().split(/\s+/).map(name => ({ name, pattern: new RegExp("^" + name.replaceAll("*", "[^/]+") + "$") }));

function routeName(path: string, method: string, v2: boolean): string {
  const route = path.slice("/hub/v1/".length);
  if (route === "rooms" && method === "GET") return v2 ? "rooms.v2" : "rooms.legacy";
  if (routes.has(route)) return route;
  return dynamic.find(r => r.pattern.test(route))?.name ?? "other";
}

type Slice = Map<string, { calls: number; ms: number }>;
interface Window { requests: Map<string, number>; slice: Slice }
const windows = new Set<Window>();

/** One increment per API dispatch, including refused requests. Never use a raw method as a key. */
export function countHubRequest(path: string, method: string, v2: boolean): void {
  if (!windows.size) return;
  const verb = /^(GET|POST|PUT|PATCH|DELETE)$/.test(method) ? method : "OTHER";
  const key = verb + " " + routeName(path, verb, v2);
  for (const w of windows) w.requests.set(key, (w.requests.get(key) ?? 0) + 1);
}

/** Each outer HubCore.atomic finishes within one probe interval on this thread.
 * Accumulate even short calls here, before burst grouping or the 50 ms cutoff. */
export function recordHubWork(caller: string, ms: number): void {
  for (const w of windows) {
    let item = w.slice.get(caller);
    if (!item) w.slice.set(caller, item = { calls: 0, ms: 0 });
    item.calls++;
    item.ms += ms;
  }
}

export function watchHubWork() {
  const w: Window = { requests: new Map(), slice: new Map() };
  windows.add(w);
  let worst: Slice | undefined;
  return {
    probe(newWorst: boolean) {
      if (newWorst) { worst = w.slice; w.slice = new Map(); }
      else w.slice.clear();
    },
    finishWindow(reportGap: boolean) {
      const requests = Object.fromEntries(w.requests);
      const gap = reportGap && worst ? Array.from(worst, ([caller, { calls, ms }]) =>
        ({ caller, calls, durationMs: Math.round(ms * 100) / 100 })) : null;
      w.requests.clear();
      worst = undefined;
      return { hubRequests: requests, hubWorkInLongestProbeGap: gap };
    },
    stop() { windows.delete(w); },
  };
}
