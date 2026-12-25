// #1523 N2 (§3.2): the instance view switch — Chat | View | Details of ONE instance. Each segment is a link to that
// view's URL for the same instance, so switching keeps the instance (and the sidebar, which is never remounted).
// Desktop: links in the header; a phone: the same four as top tabs under it (app.css). The anonymous View reader
// gets none (Chat and Details need a session): the caller does not render it there. #2855: a trusted guest's is Chat |
// View | Search (search opens on this agent); a chat-level guest gets none.
import { html } from "./app-html.js";
import * as paneContext from "./app-ctx.js";
import { openSearch } from "./app-shell.js";
import { t } from "./app-i18n.js";
import { acpText } from "./acp-mode-shared.js";
import { chatPath, detailsPath, logPath, viewPath } from "./app-route.js";
import { supportsInstanceFeature } from "./instance-nav.js";
import { appStore, useStore } from "./app-store.js";

/**
 * current: "chat" | "view" | "log" | "details". #1218: Log sits between View and Details. `data-label`: each tab is as
 * wide as its label in the current tab's weight (app.css), so the bar keeps its size whichever tab is current.
 */
export function InstanceSwitch({ name, current, guest = false, instance, held = false }) {
  // M-4327: a page that passes no record still shows only the views this agent has (a Windows agent has no View).
  instance ??= (appStore.get().instances || []).find(i => i.name === name);
  const pane = paneContext.usePane?.();
  const follow = (e, href) => {
    if (!pane?.navigate || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    e.preventDefault(); pane.navigate(href);
  };
  // #3731: an agent with no terminal pane (it runs over ACP) has nothing to show in View: the tab is off, and says why.
  const { instances } = useStore(appStore);
  const noPane = (instances || []).some((i) => i.name === name && i.pane_view === false);
  const seg = (key, href, label) => pane?.visibleTabs && !pane.visibleTabs.includes(key) ? null : key === "view" && noPane && current !== "view"
    ? html`<span key=${key} class="seg-item disabled" role="link" aria-disabled="true" tabindex="0" aria-label=${`${label}: ${acpText("noPaneTitle")}`} title=${acpText("noPaneTitle")} data-label=${label}>${label}</span>`
    : html`<a key=${key} class=${`seg-item${current === key ? " active" : ""}`} href=${href} onClick=${pane?.navigate ? (e) => follow(e, href) : undefined}
    aria-current=${current === key ? "page" : undefined} data-label=${label}>${label}</a>`;
  if (guest) return html`<nav class="inst-switch seg" inert=${held} aria-label=${t("app.instanceViews", name)}>
    ${seg("chat", chatPath(name), t("app.chat"))}${supportsInstanceFeature(instance,"view") ? seg("view", viewPath(name), t("app.view")) : null}<button key="search" type="button" class="seg-item"
      data-label=${t("app.search")} onClick=${() => openSearch({ instance: name })}>${t("app.search")}</button>
  </nav>`;
  return html`<nav class="inst-switch seg" inert=${held} aria-label=${t("app.instanceViews", name)}>
    ${seg("chat", chatPath(name), t("app.chat"))}${supportsInstanceFeature(instance,"view") ? seg("view", viewPath(name), t("app.view")) : null}${supportsInstanceFeature(instance,"log") ? seg("log", logPath(name), t("app.log")) : null}${supportsInstanceFeature(instance,"details") ? seg("details", detailsPath(name), t("app.details")) : null}
  </nav>`;
}
InstanceSwitch.workspaceVersion = 1;
