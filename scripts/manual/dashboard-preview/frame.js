// Runs ONLY in the opaque frame. Initialize preferences before importing the
// branch's stores. No dashboard bootstrap, session, router or API client.
let draw;
window.addEventListener("message", async ({ source, data }) => {
  if (source !== parent || !data || data.nonce !== globalThis.previewNonce) return;
  if (data.type === "list") { draw?.(data.items); return; }
  if (data.type !== "init" || globalThis.previewValues) return;
  globalThis.previewValues = data.values;
  globalThis.previewSave = (key, value) => parent.postMessage({ nonce: data.nonce, type: "pref", key, value }, "*");
  const { html, render } = await import("./app-html.js");
  const { InstanceNav } = await import("./instance-nav.js");
  const { Toasts } = await import("./ui-toast.js");
  const { ConfirmHost } = await import("./ui-confirm.js");
  const { setLang } = await import("./app-i18n.js");
  setLang(data.lang);
  const local = (en, zh) => data.lang === "zh-TW" ? zh : en;
  const root = document.getElementById("root");
  const note = document.getElementById("note");
  const theme = document.getElementById("theme");
  theme.value = data.values.theme || "system";
  document.documentElement.dataset.theme = theme.value;
  theme.onchange = () => {
    document.documentElement.dataset.theme = theme.value;
    globalThis.previewSave("theme", theme.value);
  };
  const preventNavigation = event => {
    if (event.target.closest("a")) { event.preventDefault(); note.textContent = local("List only", "僅預覽清單"); }
  };
  document.addEventListener("click", preventNavigation, true);
  document.addEventListener("auxclick", preventNavigation, true);
  draw = rows => {
    const items = rows.map(row => ({ ...row, capabilities: { details: false } }));
    const exec = Object.fromEntries(items.map(row => [row.name, row.execution_state]));
    const awaiting = Object.fromEntries(items.filter(row => row.state === "awaiting_input").map(row => [row.name, ""]));
    render(html`
    <aside id="sidebar" class="sidebar fleet-side">
      <div class="side-head"><strong class="brand">AgEnD</strong></div>
      <${InstanceNav} items=${items} exec=${exec} awaiting=${awaiting} route=${{ panel: "chat" }} />
    </aside>
    <${ConfirmHost} /><${Toasts} />`, root);
  };
  draw(data.items);
});
