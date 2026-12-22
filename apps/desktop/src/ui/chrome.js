// The shell's own page: shows what the main process says and sends three kinds of click back. It decides nothing:
// which words, which buttons and whether "Try again" shows are worked out in the main process (src/view.ts). It never
// sees a token, a code or an address that carries one.
(() => {
  "use strict";
  const api = window.agendShell;
  const $ = id => document.getElementById(id);

  function render(view) {
    if (!view) return;
    $("state").dataset.state = view.state;
    $("state").textContent = view.stateText;
    $("label").textContent = view.label;
    $("label").title = view.labelTitle;
    $("start").disabled = !view.startEnabled;
    $("stop").disabled = !view.stopEnabled;
    $("hint").textContent = view.hint;
    // The reason for a problem has a row of its own under the bar, as wide as the window, and "Try again" is in the
    // bar. The dashboard starts below both: it never covers them (the main process moves it down while a reason shows).
    $("detail").textContent = view.detail;
    $("detail").title = view.detail;
    $("reason").hidden = !view.detail;
    $("retry").hidden = !view.retryVisible;
  }

  api.get().then(({ strings, view }) => {
    document.title = strings.title;
    document.documentElement.lang = strings.lang;
    $("title").textContent = strings.title;
    $("start").textContent = strings.start;
    $("stop").textContent = strings.stop;
    $("retry").textContent = strings.retry;
    $("note").textContent = strings.closeNote;
    render(view);
  });
  api.onStatus(render);

  $("start").addEventListener("click", () => { api.start().then(render); });
  $("stop").addEventListener("click", () => { api.stop().then(render); });
  $("retry").addEventListener("click", () => { api.retryDashboard().then(render); });
})();
