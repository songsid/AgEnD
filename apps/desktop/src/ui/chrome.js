// The shell's own page: shows what the main process says and sends three kinds of click back. It holds no state of
// its own beyond the last status, and it never sees a token, a code or an address that carries one.
(() => {
  "use strict";
  const api = window.agendShell;
  const $ = id => document.getElementById(id);
  let strings = null;

  function render(status) {
    if (!strings || !status) return;
    const state = status.state;
    $("state").dataset.state = state;
    $("state").textContent = strings.state[state] || state;
    $("label").textContent = status.label;
    $("label").title = status.label + " · " + status.origin;
    $("start").disabled = !(state === "stopped" || state === "failed");
    $("stop").disabled = !(state === "running" || state === "starting");

    const dashboardFailed = state === "running" && status.dashboard === "failed";
    const detail = status.detail || (state === "running" && (status.dashboard === "failed" || status.dashboard === "signin-page") ? status.dashboardDetail : "");
    $("hint").textContent = strings.hint[state] || "";
    $("hint").hidden = dashboardFailed;
    $("detail").textContent = detail;
    $("detail").hidden = !detail;
    $("retry").hidden = !dashboardFailed;
  }

  api.get().then(({ strings: table, status }) => {
    strings = table;
    document.title = table.title;
    document.documentElement.lang = table.lang;
    $("title").textContent = table.title;
    $("start").textContent = table.start;
    $("stop").textContent = table.stop;
    $("retry").textContent = table.retry;
    $("note").textContent = table.closeNote;
    render(status);
  });
  api.onStatus(render);

  $("start").addEventListener("click", () => { api.start().then(render); });
  $("stop").addEventListener("click", () => { api.stop().then(render); });
  $("retry").addEventListener("click", () => { api.retryDashboard().then(render); });
})();
