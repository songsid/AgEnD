/**
 * M-5771: Pure, UI-framework-free state derivation for the three-step first-use guide and the
 * post-answer "What General can do" starter panel.
 *
 * Kept separate from Preact rendering so AgEnD 2.5 and AgEnD 3.0 can share the same step checks
 * and starter catalog (including platforms without General or chat connections, such as Windows
 * without WSL).
 */

/**
 * Five starter actions backed by General's real capabilities (src/general-role.ts and its skills):
 * 1. create_agent — create_instance / instance-lifecycle (falls back to opening New agent when not General)
 * 2. schedule     — create_schedule / scheduling
 * 3. channels     — multi-channel / web-dashboard-settings (omitted when chat channels are unavailable)
 * 4. usage        — get_usage / get_usage_report
 * 5. hub          — hub-share-agents
 */
export const GENERAL_STARTERS = Object.freeze([
  Object.freeze({ id: "create_agent", icon: "bot", capability: "general" }),
  Object.freeze({ id: "schedule", icon: "clock", capability: "always" }),
  Object.freeze({ id: "channels", icon: "plug", capability: "channels" }),
  Object.freeze({ id: "usage", icon: "chart", capability: "always" }),
  Object.freeze({ id: "hub", icon: "globe", capability: "always" }),
]);

/** Whether a setup-check view represents an in-flight first-answer check. */
export const setupCheckRunning = (view) => Boolean(view && (view.state === "waiting" || view.state === "asked"));

/**
 * Derive the three-step guide or post-answer starter model from a `/ui/setup-check` response.
 *
 * Returns `null` when setup guidance does not apply (`state === "none"`, missing view, or
 * already dismissed after answering).
 *
 * @param {object | null | undefined} view
 * @param {{ inSettings?: boolean, supportsChatChannels?: boolean, installRunning?: boolean }} [opts]
 */
export function deriveSetupGuide(view, opts = {}) {
  if (!view || view.state === "none") return null;
  if (view.state === "answered" && view.dismissed === true) return null;

  const agent = typeof view.agent === "string" && view.agent ? view.agent : null;
  const isGeneral = view.isGeneral === true;
  const inSettings = opts.inSettings === true;
  const supportsChatChannels = opts.supportsChatChannels !== false;

  if (view.state === "answered") {
    const starters = GENERAL_STARTERS
      .filter((item) => supportsChatChannels || item.capability !== "channels")
      .map((item) => ({
        id: item.id,
        icon: item.icon,
        action: item.capability === "general" && !isGeneral ? "new-agent" : "send",
      }));
    return {
      mode: "answered",
      doneCount: 3,
      totalSteps: 3,
      agent,
      isGeneral,
      starters,
    };
  }

  const running = setupCheckRunning(view);
  const failed = view.state === "failed";
  const reason = failed && typeof view.reason === "string" ? view.reason : null;
  const hasAgent = agent !== null;
  const tool = view.tool && typeof view.tool === "object" ? view.tool : null;

  // Step 1: AI tool ready (installed and signed in).
  let step1;
  if (tool) {
    const toolReady = tool.ready === true && !(failed && reason === "signin");
    if (toolReady) {
      step1 = {
        id: "tool",
        num: 1,
        status: "done",
        kind: "ready",
        backend: tool.backend || "",
        label: tool.label || tool.backend || "",
        canInstall: false,
        canSignIn: false,
        warn: false,
      };
    } else if (tool.installed === false) {
      step1 = {
        id: "tool",
        num: 1,
        status: "current",
        kind: "install",
        backend: tool.backend || "",
        label: tool.label || tool.backend || "",
        canInstall: tool.canInstall !== false,
        canSignIn: false,
        warn: false,
      };
    } else {
      step1 = {
        id: "tool",
        num: 1,
        status: "current",
        kind: "signin",
        backend: tool.backend || "",
        label: tool.label || tool.backend || "",
        canInstall: false,
        canSignIn: tool.canSignIn !== false,
        warn: failed && reason === "signin",
      };
    }
  } else if (failed && reason === "signin") {
    step1 = {
      id: "tool",
      num: 1,
      status: "current",
      kind: "accounts",
      backend: "",
      label: "",
      canInstall: false,
      canSignIn: false,
      warn: true,
    };
  } else if (hasAgent) {
    step1 = {
      id: "tool",
      num: 1,
      status: "done",
      kind: "ready",
      backend: "",
      label: "",
      canInstall: false,
      canSignIn: false,
      warn: false,
    };
  } else {
    step1 = {
      id: "tool",
      num: 1,
      status: "current",
      kind: "accounts",
      backend: "",
      label: "",
      canInstall: false,
      canSignIn: false,
      warn: false,
    };
  }

  // Step 2: Create your first agent.
  const step2 = hasAgent
    ? { id: "agent", num: 2, status: "done", agent, isGeneral, warn: false }
    : { id: "agent", num: 2, status: step1.status === "done" ? "current" : "upcoming", agent: null, isGeneral: false, warn: false };

  // Step 3: Get the first answer.
  const step1Done = step1.status === "done";
  const step3Active = hasAgent && (step1Done || failed || running);
  const step3Status = step3Active ? "current" : "upcoming";
  const step3NeedsAccountLink = !inSettings && failed && (reason === "signin" || reason === "usage_limit") && step1.kind !== "accounts";
  const step3 = {
    id: "answer",
    num: 3,
    status: step3Status,
    agent,
    running,
    failed,
    reason,
    warn: failed,
    canAsk: hasAgent && (step1Done || failed) && !running,
    showAccountsLink: step3NeedsAccountLink,
  };

  const steps = [step1, step2, step3];
  const doneCount = steps.filter((step) => step.status === "done").length;

  return {
    mode: "steps",
    doneCount,
    totalSteps: 3,
    agent,
    isGeneral,
    running,
    failed,
    reason,
    steps,
  };
}
