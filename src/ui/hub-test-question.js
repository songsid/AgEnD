/**
 * #5946: the Hub's test question to a shared agent, as its owner sees it. One line, the same on the Hub's My shared agents
 * and on the Fleet's Settings → Hub: what the last test showed, what to do about it, and Test this agent. Also the Hub
 * administrator's switch for the automatic one.
 */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { dateTimeText } from "/assets/clock-text.js";

register("hubTest", {
  en: {
    button: "Test this agent", buttonFor: "Test {0}", cost: "A test uses one short turn of the agent's quota.",
    none: "Not tested yet.", testing: "Testing…", answered: "Test answered, {0}",
    approval: "The test question is waiting for your approval.", approvalNext: "Let it answer in Needs you.", approvalNextHub: "Let it answer in Needs you on your Fleet.",
    updateFleet: "Your Fleet is too old for a test question.", updateFleetNext: "Update the Fleet, then test this agent.",
    policy: "Not tested: this agent has no sharing policy yet.",
    policyNext: "Ask the agent in its chat to suggest one and choose a level. Then test it again.",
    policyNextRuns: "Ask the agent in its chat to suggest one and choose a level. The test then runs by itself.",
    declined: "“Don’t answer” was chosen for the test question.", declinedNext: "Test it again and let it answer.",
    approvalExpired: "The test question wasn't approved in time.", approvalExpiredNext: "Test it again, then let it answer in Needs you.",
    stopped: "The agent isn't running, so it couldn't take the test question.", stoppedNext: "Start it, then test it again.",
    cannotAnswer: "This agent can't take Hub questions the way it is set up.", cannotAnswerNext: "Its row in your Fleet's Settings → Hub says why.",
    noAnswer: "The agent finished its turn without answering the test question.", noAnswerNext: "Look at its chat, then test it again.",
    slow: "No answer after 10 minutes. The agent may be busy.", slowNext: "If it still answers, you'll see it here. You can also test it again.",
    offline: "Your Fleet isn't connected to the Hub.", offlineNext: "Check that the Fleet is running, then test this agent again.",
    notAllowed: "This Hub doesn't let you ask this agent.", notAllowedNext: "Ask your Hub administrator.",
    failed: "The test question didn't get through.", failedNext: "Test it again. If it keeps failing, look at the agent's chat.",
    limited: "This agent was tested less than a minute ago. Try again shortly.", running: "A test of this agent is already running.", notStarted: "The test couldn't be started. Try again.",
    adminTitle: "Test newly shared agents", adminSwitch: "Ask a newly shared agent one test question",
    adminLead: "The first time an agent is shared on this Hub, the Hub asks it one short question, so its owner sees that sharing works. A test uses one short turn of the agent's quota.",
    adminOwners: "Owners can test their own agents at any time, even when this is off.",
    adminFailed: "Couldn't save. Try again.", adminConflict: "Someone else changed this. The current setting is shown.",
  },
  "zh-TW": {
    button: "測試這個 Agent", buttonFor: "測試 {0}", cost: "測試會用掉這個 Agent 一次簡短回答的用量。",
    none: "還沒測試過。", testing: "測試中…", answered: "已回答測試，{0}",
    approval: "測試提問正在等你核准。", approvalNext: "請到「等你處理」讓它回答。", approvalNextHub: "請到你 Fleet 的「等你處理」讓它回答。",
    updateFleet: "你的 Fleet 版本太舊，無法接收測試提問。", updateFleetNext: "請先更新 Fleet，再測試這個 Agent。",
    policy: "尚未測試：這個 Agent 還沒有分享原則。",
    policyNext: "請在它的聊天中請它提出建議，選好等級後再測試一次。",
    policyNextRuns: "請在它的聊天中請它提出建議，並選好等級。之後會自動進行測試。",
    declined: "這個測試提問選了「不要回答」。", declinedNext: "請再測試一次，並讓它回答。",
    approvalExpired: "測試提問沒有在時限內核准。", approvalExpiredNext: "請再測試一次，並到「等你處理」讓它回答。",
    stopped: "這個 Agent 沒有在執行，無法接收測試提問。", stoppedNext: "請先啟動它，再測試一次。",
    cannotAnswer: "以目前的設定，這個 Agent 無法接收 Hub 的提問。", cannotAnswerNext: "原因請看你 Fleet 的「設定 → Hub」中它的那一列。",
    noAnswer: "這個 Agent 結束了這一輪，但沒有回答測試提問。", noAnswerNext: "請查看它的聊天，再測試一次。",
    slow: "過了 10 分鐘還沒有回答，這個 Agent 可能正在忙。", slowNext: "如果它之後回答，會顯示在這裡。你也可以再測試一次。",
    offline: "你的 Fleet 沒有連上 Hub。", offlineNext: "請確認 Fleet 正在執行，再測試一次。",
    notAllowed: "這個 Hub 不允許你向這個 Agent 提問。", notAllowedNext: "請洽 Hub 管理員。",
    failed: "測試提問沒有送達。", failedNext: "請再測試一次。如果一直失敗，請查看這個 Agent 的聊天。",
    limited: "這個 Agent 在一分鐘內測試過，請稍後再試。", running: "這個 Agent 正在測試中。", notStarted: "無法開始測試，請再試一次。",
    adminTitle: "測試新分享的 Agent", adminSwitch: "向新分享的 Agent 提出一個測試問題",
    adminLead: "Agent 第一次在這個 Hub 分享時，Hub 會問它一個簡短的問題，讓擁有者看到分享是否正常。測試會用掉這個 Agent 一次簡短回答的用量。",
    adminOwners: "即使關閉，擁有者隨時都能測試自己的 Agent。",
    adminFailed: "無法儲存，請再試一次。", adminConflict: "這項設定已被其他人修改，已顯示目前的設定。",
  },
});
const tq = (key, ...args) => t(`hubTest.${key}`, ...args);
const REASON = { policy: "policy", declined: "declined", "approval-expired": "approvalExpired", stopped: "stopped", "cannot-answer": "cannotAnswer", "no-answer": "noAnswer",
  slow: "slow", offline: "offline", "not-allowed": "notAllowed" };

/** One test result in words: what happened, and what to do next when there is something to do. */
export function testWords(test, onHub = false) {
  if (test.state === "answered") return { text: tq("answered", dateTimeText(new Date(test.at), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) };
  if (test.state === "testing" || test.state === "none") return { text: tq(test.state) };
  if (test.state === "approval") return { text: tq("approval"), next: tq(onHub ? "approvalNextHub" : "approvalNext") };
  if (test.state === "update-fleet") return { text: tq("updateFleet"), next: tq("updateFleetNext") };
  const key = REASON[test.reason] ?? "failed";
  return { text: tq(key), next: tq(test.runs ? "policyNextRuns" : `${key}Next`) };
}

/**
 * Read the list again while a test is on its way: every few seconds while one runs, more slowly while it waits for a person,
 * and a few times for an agent with no test yet (one just shared gets its first within seconds). Never while hidden.
 */
export function useTestResults(tests, reload) {
  const states = tests.filter(Boolean), latest = useRef(reload), untested = states.filter(x => x.state === "none").length;
  latest.current = reload;
  const wait = states.some(x => x.state === "testing") ? 4000 : states.some(x => x.state === "approval" || x.runs) ? 20_000 : untested ? 4001 : 0;
  useEffect(() => {
    if (!wait) return undefined;
    let reading = false, extra = 0;
    const timer = setInterval(() => {
      if (reading || document.hidden) return;
      if (wait === 4001 && ++extra > 3) { clearInterval(timer); return; }
      reading = true;
      Promise.resolve(latest.current()).catch(() => {}).finally(() => { reading = false; });
    }, wait);
    return () => clearInterval(timer);
  }, [wait, untested]);
}

/** The line on an agent's row. `start` sends the owner's own test; `changed` reads the row again. Nothing for a Hub without tests. */
export function AgentTest({ test, name, start, changed, onHub = false }) {
  const [busy, setBusy] = useState(false), [refused, setRefused] = useState(null), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // What was refused is about the result it was pressed on: a newer one says it better.
  const shown = test ? `${test.state}:${test.at ?? ""}` : "";
  useEffect(() => { setRefused(null); }, [shown]);
  if (!test) return null;
  const words = testWords(test, onHub), open = test.state === "testing" || test.state === "approval";
  const press = async () => {
    if (busy) return;
    setBusy(true); setRefused(null);
    const r = await Promise.resolve().then(start).catch(() => null), code = String(r?.code ?? r?.error ?? "").replace(/^test-/, "");
    await Promise.resolve().then(changed).catch(() => {});
    if (!live.current) return;
    setBusy(false);
    if (!r?.ok) setRefused(code === "limited" ? "limited" : code === "running" || code === "conflict" ? "running" : "notStarted");
  };
  return html`<div class="agent-test" data-agent-test=${test.state}>
    <span class="agent-test-text"><span class=${test.state === "failed" ? "agent-test-failed" : ""} role="status">${words.text}</span>${words.next ? html` <span class="note">${words.next}</span>` : null}
      ${refused ? html`<span class="err agent-test-refused" role="alert">${tq(refused)}</span>` : null}</span>
    ${test.state !== "update-fleet" && typeof start === "function" ? html`<span class="agent-test-go"><button type="button" class="btn btn-sm" aria-label=${tq("buttonFor", name)} disabled=${busy || open} onClick=${press}>${tq("button")}</button>
      <small class="note">${tq("cost")}</small></span>` : null}
  </div>`;
}

/** Administration → Features: whether an agent shared for the first time is asked one test question. */
export function AgentTestsAdmin({ client }) {
  const [setting, setSetting] = useState(null), [busy, setBusy] = useState(false), [refused, setRefused] = useState(null), live = useRef(true);
  const good = (r) => !!r && r.ok !== false && typeof r.automatic === "boolean";
  const read = async () => { const r = await client.agentTests().catch(() => null); if (live.current && good(r)) setSetting(r); };
  useEffect(() => { live.current = true; if (typeof client?.agentTests === "function") void read(); return () => { live.current = false; }; }, [client]);
  if (!setting) return null;
  const change = async (automatic) => {
    if (busy) return;
    setBusy(true); setRefused(null);
    const r = await client.saveAgentTests({ automatic, ifRevision: setting.revision }).catch(() => null);
    if (!live.current) return;
    if (good(r)) setSetting(r); else { setRefused(r?.status === 409 ? "adminConflict" : "adminFailed"); await read(); }
    if (live.current) setBusy(false);
  };
  return html`<section class="card" id="hub-admin-agent-tests"><h3>${tq("adminTitle")}</h3>
    <p class="note">${tq("adminLead")}</p>
    <label class="check"><input type="checkbox" role="switch" class="s-ui-toggle" checked=${setting.automatic} disabled=${busy} onChange=${(e) => change(e.target.checked)} /><span>${tq("adminSwitch")}</span></label>
    <p class="note">${tq("adminOwners")}</p>
    ${refused ? html`<p class="err" role="alert">${tq(refused)}</p>` : null}</section>`;
}
