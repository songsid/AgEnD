/**
 * M-5487 / M-5771: Three-step first-use guide and post-answer "What General can do" starter panel.
 *
 * Shown for this computer's admin only (never guests, read-only sessions, or over the public link),
 * and only after a setup begun by a version that records setup progress (the status frame's `setup`).
 *
 * Placements:
 * - Empty chat (`empty: true`): centered `.card.setup-guide.is-centered` when no agent exists yet.
 * - First agent's chat (`name: "<agent>"`): normal `.card.setup-guide` inside `.setup-guide-slot`
 *   aligned to `--col` (no full-width grey band).
 * - Settings → AI accounts & keys (`name: null, empty: false`): `.setup-finish.setup-guide.in-settings`,
 *   visible even after "Later", with no "Later" button.
 *
 * After the first answer, the card turns into a dismissible 5-starter panel ("What General can do")
 * that stays until explicitly dismissed (`POST /ui/setup-check/dismiss`) and never comes back.
 */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { appStore, guestPage, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import { navigate } from "/assets/app-nav.js";
import { chatPath, sectionPath } from "/assets/app-route.js";
import { requestNewInstance, useCanCreate } from "/assets/app-shell.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";
import { openSignIn, signInOffered } from "./backend-signin.js";
import { openFirstAgentDialog } from "./first-agent-dialog.js";
import { HostInstallRun, hostInstallOffered, hostInstallStore, installRunning, refreshHostInstall, startHostInstall } from "./host-install.js";
import { deriveSetupGuide, setupCheckRunning } from "./setup-guide-model.js";

register("setupFinish", {
  en: {
    title: "Finish setup",
    doneTitle: "Setup complete",
    progress: "{0} / {1}",
    done: "Done",
    ask: "Ask now",
    again: "Try again",
    later: "Later",
    dismiss: "Dismiss",
    close: "Close",
    accounts: "AI accounts & keys",
    otherTools: "Other tools",
    putAway: "You can finish setup any time under Settings → AI accounts & keys.",
    unreachable: "AgEnD didn't respond. Please try again.",
    step1TitlePrepare: "Prepare an AI tool",
    step1TitleSignIn: "Sign in to an AI tool",
    step1DescInstall: "Install an AI tool on the AgEnD computer, then sign in with your account.",
    step1DescSignIn: "{0} isn't signed in yet.",
    step1DescSignInAgent: "{0} uses {1}, which isn't signed in yet.",
    step1DescAccounts: "Check your AI account sign-in under Settings → AI accounts & keys.",
    step1DescDoneTool: "{0} is signed in.",
    step1DescDoneGeneric: "AI tool is ready.",
    step1InstallBtn: "Install {0}",
    step1SignInBtn: "Sign in to {0}",
    step2Title: "Create your first agent",
    step2DescOpen: "Just pick a name. You can change everything else later.",
    step2DescGeneral: "{0} — coordinates work for other agents.",
    step2DescAgent: "{0} is created.",
    step2CreateBtn: "New agent",
    step3Title: "Get the first answer",
    step3DescBefore: "Once your first agent is ready, ask for a short reply to confirm everything works.",
    step3DescAfterCreate: "After creating your agent, ask for a short reply to confirm everything works.",
    step3DescAfterSignIn: "After signing in, ask {0} for a short reply to confirm everything works.",
    doneLeadGeneral: "{0} answered. Tap anything below to try what General can do:",
    doneLeadAgent: "{0} answered. Tap anything below to get started:",
    doneLeadGeneric: "Your first agent answered. Tap anything below to try what General can do:",
    starter_create_agent_title: "Create a working agent",
    starter_create_agent_hint: "Tell {0} what you want to work on",
    starter_create_agent_hint_direct: "Open the new agent form to add another agent",
    starter_create_agent_prompt: "Help me create a new working agent for my project.",
    starter_schedule_title: "Set a schedule",
    starter_schedule_hint: "Run a recurring check or one-time reminder",
    starter_schedule_prompt: "Help me set up a recurring schedule or reminder.",
    starter_channels_title: "Connect Discord or Telegram",
    starter_channels_hint: "Talk to your agents from your phone",
    starter_channels_prompt: "Guide me through connecting Discord or Telegram to AgEnD.",
    starter_usage_title: "Check AI usage",
    starter_usage_hint: "See connected accounts and remaining quota",
    starter_usage_prompt: "Check my current AI account usage and remaining quota.",
    starter_hub_title: "Share an agent on the Hub",
    starter_hub_hint: "Connect to a team Hub and share an agent",
    starter_hub_prompt: "Explain how to connect to an AgEnD Hub and share an agent.",
  },
  "zh-TW": {
    title: "完成設定",
    doneTitle: "設定完成",
    progress: "{0} / {1}",
    done: "完成",
    ask: "現在就問",
    again: "再試一次",
    later: "稍後",
    dismiss: "關閉",
    close: "關閉",
    accounts: "AI 帳號與金鑰",
    otherTools: "其他工具",
    putAway: "之後隨時可以到「設定 → AI 帳號與金鑰」完成設定。",
    unreachable: "AgEnD 沒有回應，請再試一次。",
    step1TitlePrepare: "準備 AI 工具",
    step1TitleSignIn: "登入 AI 工具",
    step1DescInstall: "先在 AgEnD 電腦安裝 AI 工具，再用你的帳號登入。",
    step1DescSignIn: "{0} 還沒有登入。",
    step1DescSignInAgent: "{0} 使用 {1}，還沒有登入。",
    step1DescAccounts: "到「設定 → AI 帳號與金鑰」確認你的 AI 工具登入狀態。",
    step1DescDoneTool: "{0} 已登入。",
    step1DescDoneGeneric: "AI 工具已準備好。",
    step1InstallBtn: "安裝 {0}",
    step1SignInBtn: "登入 {0}",
    step2Title: "建立第一個 Agent",
    step2DescOpen: "只需要取一個名稱，其他設定之後都可以更改。",
    step2DescGeneral: "{0}，負責把工作分派給其他 Agent。",
    step2DescAgent: "已建立 {0}。",
    step2CreateBtn: "新增 Agent",
    step3Title: "得到第一個回答",
    step3DescBefore: "準備好第一個 Agent 後，請它簡短回答一句，確認一切正常。",
    step3DescAfterCreate: "建立 Agent 後，請它簡短回答一句，確認一切正常。",
    step3DescAfterSignIn: "登入後，請 {0} 簡短回答一句，確認一切正常。",
    doneLeadGeneral: "{0} 已回答。點選下面任一項，試試 General 能幫你做什麼：",
    doneLeadAgent: "{0} 已回答。點選下面任一項開始使用：",
    doneLeadGeneric: "第一個 Agent 已回答。點選下面任一項，試試 General 能幫你做什麼：",
    starter_create_agent_title: "建立工作用的 Agent",
    starter_create_agent_hint: "告訴 {0} 想做什麼，由它幫你建立",
    starter_create_agent_hint_direct: "開啟新增 Agent 表單，再建立一個 Agent",
    starter_create_agent_prompt: "幫我建立一個新的工作用 Agent。",
    starter_schedule_title: "設定排程",
    starter_schedule_hint: "安排定期檢查或一次性提醒",
    starter_schedule_prompt: "幫我設定一個定期排程或一次性提醒。",
    starter_channels_title: "連接 Discord 或 Telegram",
    starter_channels_hint: "在手機上也能和你的 Agent 對話",
    starter_channels_prompt: "帶我連接 Discord 或 Telegram 到 AgEnD。",
    starter_usage_title: "查看 AI 用量",
    starter_usage_hint: "查看各帳號目前的用量與剩餘額度",
    starter_usage_prompt: "幫我查看目前的 AI 用量與剩餘額度。",
    starter_hub_title: "在 Hub 上分享 Agent",
    starter_hub_hint: "連接團隊 Hub，讓同事也能提問",
    starter_hub_prompt: "說明怎麼連接 AgEnD Hub 並在上面分享 Agent。",
  },
});

const tr = (key, ...args) => t(`setupFinish.${key}`, ...args);
// #6243: over the fixed public link an admin has it as on the AgEnD computer; the host refuses every request over the temporary one.
const overTemporaryLink = () => typeof document !== "undefined" && document.body?.dataset.publicLink === "1" && !document.body.dataset.fixedLink;

/** Whether the empty chat panel should render the centered first-use guide instead of <Empty>. */
export function useSetupGuideEmpty() {
  const setup = useStore(appStore, (s) => s.setup || null);
  const may = useCanCreate() && !guestPage() && !overTemporaryLink();
  return may && !!setup && !setup.agent && !setup.later && !setup.answered;
}

/**
 * `name`: the chat it stands in.
 * `empty`: true on the empty chat screen when no agent exists yet (centered card).
 * Neither (`name = null, empty = false`): Settings → AI accounts & keys, which shows it also after "Later".
 */
export function SetupFinishCard({ name = null, empty = false, onSendStarter = null, onPutAway = null }) {
  const setup = useStore(appStore, (s) => s.setup || null);
  const inEmpty = empty === true;
  const inChat = name !== null && !inEmpty;
  const inSettings = !inChat && !inEmpty;
  const may = useCanCreate() && !guestPage() && !overTemporaryLink();
  const wanted = may && !!setup && (
    inSettings ? !setup.answered
      : inEmpty ? (!setup.agent && !setup.later && !setup.answered)
      : (setup.agent === name && (!setup.later || setup.answered === true))
  );
  const [held, setHeld] = useState(false);
  const [closed, setClosed] = useState(false);
  useEffect(() => { if (wanted) setHeld(true); }, [wanted]);
  // Once shown it stays through the answer (even if an older host clears `setup`); "Later" or switching to another first agent takes it away.
  if (closed || !may || !(wanted || (held && !setup))) return null;
  const placement = inEmpty ? "centered" : inChat ? "in-chat" : "in-settings";
  return html`<${Card}
    placement=${placement}
    inChat=${inChat}
    inSettings=${inSettings}
    onSendStarter=${onSendStarter}
    onClose=${(putAway) => { setClosed(true); if (putAway && typeof onPutAway === "function") onPutAway(); }}
  />`;
}

function Card({ placement, inChat, inSettings, onSendStarter, onClose }) {
  const lease = useLease("setup-finish");
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const installState = useStore(hostInstallStore);
  const flight = useRef(0);
  const lastInstallPhase = useRef(null);
  const language = lang();

  const call = async (path, method, agent) => {
    const mine = ++flight.current;
    try {
      const response = await lease.fetch(`${path}?lang=${lang()}${agent ? `&agent=${encodeURIComponent(agent)}` : ""}`, { method });
      const next = response.ok ? await response.json() : null;
      // An older answer never replaces a newer one: a slow poll must not undo what the press has started.
      if (!lease.current() || mine !== flight.current) return null;
      // Not this session's any more (or never): nothing shows and nothing is asked again. Any other failure is tried again.
      if (method === "GET" && response.status === 403) { setRefused(true); return null; }
      if (next && next.state !== "none") setView(next);
      return next;
    } catch { return null; }
  };

  const state = view ? view.state : "";
  useEffect(() => { if (!refused) void call("/ui/setup-check", "GET"); }, [language]);

  // Under way: every 1.5 s. Otherwise slowly, for an answer to a message the person wrote themselves or sign-in completion.
  useEffect(() => {
    if (refused || state === "answered") return undefined;
    const timer = lease.interval(() => {
      if (!busy && document.visibilityState !== "hidden") void call("/ui/setup-check", "GET");
    }, setupCheckRunning({ state }) ? 1500 : 5000);
    return () => lease.clear(timer);
  }, [state, busy, refused]);

  // When a host install finishes for Step 1's tool, refresh setup-check immediately so Step 1 ticks or switches to Sign in.
  const activeBackend = view?.tool?.backend || "";
  const activeRun = installState.run && installState.run.backend === activeBackend ? installState.run : null;
  const activePhase = activeRun ? activeRun.phase : null;
  useEffect(() => {
    const prev = lastInstallPhase.current;
    lastInstallPhase.current = activePhase;
    if (prev === "running" && activePhase && activePhase !== "running" && !refused) {
      void call("/ui/setup-check", "GET");
    }
  }, [activePhase, refused]);

  const press = async (path, agent) => {
    if (busy) return null;
    setBusy(true);
    const next = await call(path, "POST", agent);
    if (lease.current()) {
      setBusy(false);
      if (!next) toast(tr("unreachable"), false);
    }
    return next;
  };

  const later = async () => {
    if (await press("/ui/setup-check/later")) {
      toast(tr("putAway"));
      onClose(true);
    }
  };

  const dismiss = async () => {
    if (await press("/ui/setup-check/dismiss")) {
      onClose(false);
    }
  };

  // Not before the host has answered, and not where it refuses.
  if (!view || refused) return null;
  const model = deriveSetupGuide(view, { inSettings, installRunning: installRunning(installState) });
  if (!model) return null;

  const sectionCls = placement === "centered"
    ? "setup-finish card setup-guide is-centered"
    : placement === "in-settings"
      ? "setup-finish setup-guide in-settings"
      : "setup-finish card setup-guide";

  const wrap = (inner) => {
    const label = model.mode === "answered" ? tr("doneTitle") : tr("title");
    const section = html`<section class=${sectionCls} data-state=${state} aria-label=${label}><div class="setup-guide-inner">${inner}</div></section>`;
    return placement === "in-chat" ? html`<div class="setup-guide-slot">${section}</div>` : section;
  };

  if (model.mode === "answered") {
    const agentName = model.agent || "";
    const lead = agentName
      ? tr(model.isGeneral ? "doneLeadGeneral" : "doneLeadAgent", agentName)
      : tr("doneLeadGeneric");
    const handleStarter = (starter) => {
      if (starter.action === "new-agent") {
        requestNewInstance();
        return;
      }
      const prompt = tr(`starter_${starter.id}_prompt`);
      if (typeof onSendStarter === "function") {
        onSendStarter(prompt);
      } else if (agentName) {
        navigate(chatPath(agentName));
      }
    };
    return wrap(html`
      <div class="setup-guide-head">
        <div class="setup-guide-head-text">
          <div class="setup-guide-title-wrap">
            <span class="setup-guide-done-mark" aria-hidden="true"><${Icon} name="check" size=${14} /></span>
            <h2 class="setup-guide-title">${tr("doneTitle")}</h2>
            <span class="tag setup-guide-progress is-done">${tr("progress", model.doneCount, model.totalSteps)}</span>
          </div>
          <p class="setup-guide-lead" role="status">${lead}</p>
        </div>
        <div class="setup-guide-head-actions">
          <button type="button" class="btn btn-sm btn-ghost" disabled=${busy} onClick=${dismiss}>${tr("dismiss")}</button>
        </div>
      </div>
      <div class="setup-starters">
        ${model.starters.map((starter) => {
          const hint = starter.id === "create_agent"
            ? (starter.action === "new-agent"
              ? tr("starter_create_agent_hint_direct")
              : tr("starter_create_agent_hint", agentName || "general"))
            : tr(`starter_${starter.id}_hint`);
          return html`<button key=${starter.id} type="button" class="setup-starter" data-starter=${starter.id} onClick=${() => handleStarter(starter)}>
            <span class="setup-starter-ic" aria-hidden="true"><${Icon} name=${starter.icon} size=${16} /></span>
            <span class="setup-starter-text">
              <span class="setup-starter-title">${tr(`starter_${starter.id}_title`)}</span>
              <span class="setup-starter-hint">${hint}</span>
            </span>
            <span class="setup-starter-go" aria-hidden="true"><${Icon} name="forward" size=${14} /></span>
          </button>`;
        })}
      </div>
    `);
  }

  const [step1, step2, step3] = model.steps;
  const installing = installRunning(installState);

  const step1Title = tr(step1.kind === "signin" ? "step1TitleSignIn" : "step1TitlePrepare");
  const step1Desc = step1.status === "done"
    ? (step1.label ? tr("step1DescDoneTool", step1.label) : tr("step1DescDoneGeneric"))
    : step1.kind === "install" ? tr("step1DescInstall")
    : step1.kind === "signin" ? (model.agent ? tr("step1DescSignInAgent", model.agent, step1.label) : tr("step1DescSignIn", step1.label))
    : tr("step1DescAccounts");

  const step1Actions = step1.status === "done"
    ? html`<span class="tag setup-step-done">${tr("done")}</span>`
    : step1.kind === "install"
      ? html`${!inSettings ? html`<a class="btn btn-sm" href=${sectionPath("accounts")}>${tr("otherTools")}</a>` : null}
          ${step1.canInstall && hostInstallOffered()
            ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${installing || busy}
                onClick=${() => { void refreshHostInstall(); void startHostInstall(step1.backend); }}>${tr("step1InstallBtn", step1.label)}</button>`
            : !inSettings ? null : html`<a class="btn btn-sm btn-primary" href=${sectionPath("accounts")}>${tr("accounts")}</a>`}`
      : step1.kind === "signin"
        ? html`${step1.canSignIn && signInOffered()
            ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${busy}
                onClick=${() => openSignIn({ backend: step1.backend })}>${tr("step1SignInBtn", step1.label)}</button>`
            : !inSettings ? html`<a class="btn btn-sm btn-primary" href=${sectionPath("accounts")}>${tr("accounts")}</a>` : null}`
        : !inSettings ? html`<a class="btn btn-sm" href=${sectionPath("accounts")}>${tr("accounts")}</a>` : null;

  const step2Desc = step2.status === "done"
    ? tr(step2.isGeneral ? "step2DescGeneral" : "step2DescAgent", step2.agent)
    : tr("step2DescOpen");

  const step2Actions = step2.status === "done"
    ? html`<span class="tag setup-step-done">${tr("done")}</span>`
    : html`<button type="button" class=${`btn btn-sm${step2.status === "current" ? " btn-primary" : ""}`} disabled=${busy}
        onClick=${() => openFirstAgentDialog({
          defaultBackend: step1.backend,
          defaultBackendLabel: step1.label,
          isEmptyFleet: true,
          onMoreSettings: requestNewInstance,
        })}>${tr("step2CreateBtn")}</button>`;

  const step3Desc = step3.running || step3.failed || (step3.status === "current" && view.line)
    ? view.line
    : step2.status === "done"
      ? tr("step3DescAfterSignIn", step2.agent)
      : step1.status === "done"
        ? tr("step3DescAfterCreate")
        : tr("step3DescBefore");

  const step3Actions = html`
    ${step3.showAccountsLink ? html`<a class="btn btn-sm" href=${sectionPath("accounts")}>${tr("accounts")}</a>` : null}
    ${!step3.canAsk && !step3.running
      ? html`<button type="button" class="btn btn-sm" disabled>${tr("ask")}</button>`
      : html`<button type="button" class="btn btn-sm btn-primary" aria-disabled=${String(busy || step3.running || !step3.agent)}
          onClick=${() => { if (!busy && !step3.running && step3.agent) void press("/ui/setup-check", step3.agent); }}>${tr(step3.failed ? "again" : "ask")}</button>`}
  `;

  const stepClass = (s) => `setup-step${s.status === "done" ? " is-done" : s.status === "upcoming" ? " is-upcoming" : ""}${s.warn ? " is-warn" : ""}`;
  const stepMark = (s) => (s.status === "done"
    ? html`<${Icon} name="check" size=${14} />`
    : s.warn ? html`<${Icon} name="alert" size=${14} />` : String(s.num));

  return wrap(html`
    <div class="setup-guide-head">
      <div class="setup-guide-head-text">
        <div class="setup-guide-title-wrap">
          <h2 class="setup-guide-title">${tr("title")}</h2>
          <span class="tag setup-guide-progress">${tr("progress", model.doneCount, model.totalSteps)}</span>
        </div>
      </div>
      ${!inSettings ? html`<div class="setup-guide-head-actions">
        <button type="button" class="btn btn-sm btn-ghost" disabled=${busy} onClick=${later}>${tr("later")}</button>
      </div>` : null}
    </div>
    <ol class="setup-steps">
      <li class=${stepClass(step1)} data-step="tool" aria-current=${step1.status === "current" ? "step" : undefined}>
        <span class="setup-step-mark" aria-hidden="true">${stepMark(step1)}</span>
        <div class="setup-step-body">
          <span class="setup-step-title">${step1Title}</span>
          <p class="setup-step-desc">${step1Desc}</p>
          ${step1.kind === "install" && step1.backend ? html`<${HostInstallRun} backend=${step1.backend} label=${step1.label} />` : null}
        </div>
        <div class="setup-step-actions">${step1Actions}</div>
      </li>
      <li class=${stepClass(step2)} data-step="agent" aria-current=${step2.status === "current" ? "step" : undefined}>
        <span class="setup-step-mark" aria-hidden="true">${stepMark(step2)}</span>
        <div class="setup-step-body">
          <span class="setup-step-title">${tr("step2Title")}</span>
          <p class="setup-step-desc">${step2Desc}</p>
        </div>
        <div class="setup-step-actions">${step2Actions}</div>
      </li>
      <li class=${stepClass(step3)} data-step="answer" aria-current=${step3.status === "current" ? "step" : undefined}>
        <span class="setup-step-mark" aria-hidden="true">${stepMark(step3)}</span>
        <div class="setup-step-body">
          <span class="setup-step-title">${tr("step3Title")}</span>
          <p class="setup-step-desc" role=${step3.status === "current" ? "status" : undefined}>${step3Desc}</p>
        </div>
        <div class="setup-step-actions">${step3Actions}</div>
      </li>
    </ol>
  `);
}
