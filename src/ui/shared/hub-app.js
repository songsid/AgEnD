// Dedicated Hub-only browser entry (M-4849 W2-9): boots the Hub workspace without importing Fleet-only modules.
import { html, render } from "./app-html.js";
import { HubShell, Outlet, retryable } from "./hub-shell.js";
import { closeDrawer, handleKey, isMacLike, openDrawer, shellStore } from "./shell-core.js";
import { installSwipe } from "./app-swipe.js";
import { installTextUndo } from "./text-undo.js";
import { startRouter } from "./app-nav.js";
import { appStore } from "./app-store.js";
import * as install from "./app-install.js";
import { SessionLoading } from "./ui-states.js";
import { initTextSize } from "./text-size.js";
import { warmModules } from "./module-warm.js";
import { slowLoops } from "./idle-work.js";

initTextSize();
slowLoops();                                   // M-5936: before anything that pulses is drawn
appStore.set({ viewOnly: false, connection: "none" });
install.startInstall();

const retryUrl = (path, attempt) => (attempt ? `${path}?retry=${attempt}` : (warmModules(path), path));
const loadHub = retryable((a) => import(retryUrl("/ui/js/panel-hub.js", a)));
const panels = new Map([["hub", { load: () => loadHub().then((m) => m.HubPanel) }]]);
const hubStartup = new Map([["hub", { load: () => loadHub().then((m) => {
  if (typeof m.HubWorkspace !== "function") throw new SyntaxError("Hub module does not provide the HubWorkspace export");
  panels.get("hub").Component = m.HubPanel;
  return () => html`<${m.HubWorkspace}><${HubShell} panels=${panels} hubModule=${m} /></${m.HubWorkspace}>`;
}) }]]);

if (!location.pathname.startsWith("/ui/hub")) history.replaceState(history.state, "", "/ui/hub");

startRouter(window);
document.addEventListener("keydown", handleKey);
installTextUndo({ mac: isMacLike() });
installSwipe({
  isDrawer: () => typeof matchMedia === "function" && matchMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)").matches,
  isOpen: () => shellStore.get().drawer, open: openDrawer, close: closeDrawer,
});

const root = document.getElementById("app");
root?.replaceChildren();
render(html`<${Outlet} route=${{ panel: "hub" }} seq=${0} panels=${hubStartup} loading=${html`<${SessionLoading} />`} />`, root);
