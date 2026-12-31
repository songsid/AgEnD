// S-1552: the one question before an agent is stopped, wherever its Stop is: Settings → Agents, the chat's ⋯ (and the
// sidebar's menu, which uses the same list) and the agent's own page. Esc, Cancel and the backdrop stop nothing.
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";

register("stopAgent", {
  en: { ask: "Stop {0}? This interrupts any work in progress.", yes: "Stop" },
  "zh-TW": { ask: "要停止 {0} 嗎？進行中的工作會中斷。", yes: "停止" },
});

/** Resolves true only for the Stop button. `name`: the agent as this page names it. */
export const confirmStopAgent = (name) => confirmDialog({ message: t("stopAgent.ask", name), confirmLabel: t("stopAgent.yes"), danger: true });
