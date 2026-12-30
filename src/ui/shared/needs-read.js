// Display state only. Never consume or mutate an action, nonce, or shared acknowledgement.
// Two independent 32-bit checksums for compact, non-authoritative UI fingerprints.
function fingerprint(value) {
  const text = JSON.stringify(value);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b, 33) ^ code;
  }
  return [a,b].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

export function occurrence(item) {
  const { hostAlert, quotaGroup, prompt, requestContextCutover, hubUnanswered, ...row } = item;   // hubUnanswered: a count that grows (S-699)
  // Exclude sampled measurements, moving countdowns and incidental render revisions.
  const key = fingerprint([row.type, row.id]);
  const revision = fingerprint([row,
    hostAlert && [hostAlert.kind, hostAlert.level, hostAlert.openedAt],
    quotaGroup && [quotaGroup.stateHash, quotaGroup.resetPassed],
    prompt && [prompt.kind, prompt.text, prompt.actions, prompt.view],
    requestContextCutover && [requestContextCutover.phase, requestContextCutover.enableFailed, requestContextCutover.blockers],
  ]);
  return { key, revision };
}

export function personalNotice(item) {
  if (item.type === "backend" && item.reason === "backend_signin")
    return !!item.signInChecklist || /^keepalive:(ends_soon|transient):/.test(item.id);
  return item.reason === "model_switch" || item.reason === "claude_safeguard_undo" || item.reason === "mcp_missing" ||
    item.reason === "missed_offline" || item.reason === "contact_restricted_suggestion" ||
    item.id === "host:monitoring-suggestion" || item.reason === "update_guidance";
}

export function proposalNeed(p) {
  return { type: "proposal", id: p.id, since: p.requested_at, summary: p.summary, state: p.state };
}
export function updateNeedOf(info, kind) {
  return { type: "update", id: "update", reason: kind === "failed" ? "update_failed" : "update_guidance",
    version: info?.card?.version, failure: info?.card?.failureId, cause: info?.card?.failed?.cause,
    checks: info?.preflight?.checks?.map?.(c => [c.id, c.ok, c.reason]) };
}

export function isRead(item, reads) {
  if (!reads || !item) return false;
  const { key, revision } = occurrence(item);
  return reads[key] === revision;
}

// This view also supplies the independent outstanding total by omitting the read map.
export function countNeeds(app, reads) {
  let count = 0, suggestions = false;
  for (const i of Array.isArray(app.needs) ? app.needs : []) {
    if (isRead(i, reads)) continue;
    if (i?.type === "contact" && i.reason === "contact_restricted_suggestion") suggestions = true;
    else count += i?.reason === "contact_verify_needed" ? Math.max(1, Math.floor(Number(i.contactVerify?.count) || 1)) : 1;
  }
  for (const p of Array.isArray(app.proposals) ? app.proposals : []) if (!isRead(proposalNeed(p), reads)) count++;
  return count + Number(suggestions) + (app.updateNeeds && !isRead(app.updateRow, reads) ? 1 : 0);
}

// The page's original session handle fences a tab left open through a new sign-in.
// Other windows receive only an invalidation. Each must authenticate its own read.
export function installNeedsReads(store, env = globalThis) {
  let epoch;
  try { epoch = JSON.parse(env.document.documentElement.dataset.prefs).ownerEpoch; } catch { return; }
  if (!epoch) return;
  store.set({ loadingNeedsReads: true });
  let generation = 0, writing = false, channel, stopped = false;
  const url = "/ui/needs/read";
  const refresh = async () => {
    if (writing || stopped) return;
    const ticket = ++generation;
    try {
      const res = await env.fetch(url, { cache: "no-store" });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (ticket !== generation) return;
      if (data.epoch !== epoch) throw Error();
      store.set({ needsReads: data.reads, saveNeedsRead: data.writable === false ? null : save, loadingNeedsReads: false });
    } catch {
      if (ticket === generation) store.set({ needsReads: null, saveNeedsRead: null, loadingNeedsReads: false });
    }
  };
  const save = async (item, read) => {
    if (writing || stopped) return;
    writing = true;
    generation++;
    store.set({ savingNeedsRead: true });
    try {
      const res = await env.fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ epoch, ...occurrence(item), read }) });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (data.epoch !== epoch) throw Error();
      if (stopped) return;
      store.set({ needsReads: data.reads });
      channel?.postMessage(null);
    } finally {
      writing = false;
      store.set({ savingNeedsRead: false });
    }
  };
  try {
    channel = new env.BroadcastChannel("agend-needs-read");
    channel.onmessage = refresh;
  } catch { /* focusing the tab also refreshes */ }
  env.addEventListener("focus", refresh);
  env.AgendAuth?.onSessionEnd?.(() => {
    stopped = true;
    generation++;
    env.removeEventListener("focus", refresh);
    channel?.close();
    store.set({ needsReads: null, saveNeedsRead: null });
  });
  void refresh();
}
