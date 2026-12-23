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

  // ── The agents' browsers: a panel in place of the dashboard, opened from the bar. Every row is built from what
  // the main process says, as text. A click sends the agent's name; what happens is decided there. ──
  let panelOpen = false;
  /** The app's settings switch the agents' browsers off: there is no button for them then. */
  let browsersOff = false;
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function renderBrowsers(view) {
    if (!view) return;
    browsersOff = view.enabled === false;
    $("browsers-toggle").hidden = browsersOff || setupShown;
    $("browsers-toggle").textContent = panelOpen ? view.closeText : view.openText;
    $("browsers-intro").textContent = view.intro;
    $("browsers-empty").textContent = view.empty;
    $("browsers-empty").hidden = !view.empty;
    const list = $("browser-list");
    list.replaceChildren(...view.rows.map(row => {
      const item = el("li", "browser-row");
      item.dataset.agent = row.agent;
      item.dataset.state = row.state;
      const head = el("div", "browser-head");
      // The given name may be cut short by the page; the agent's own name beside it never is: it says which agent this is.
      head.append(el("span", "browser-agent", row.label));
      if (row.ownName) head.append(el("span", "browser-own-name", `(${row.ownName})`));
      head.append(el("span", "browser-state", row.stateText));
      const turn = el("button", "browser-turn", row.actionText);
      turn.type = "button";
      turn.disabled = row.action === null;
      turn.addEventListener("click", () => { api.turnBrowser(row.agent, row.action === "on").then(renderBrowsers); });
      head.append(turn);
      item.append(head);
      if (row.detail) item.append(el("p", "browser-detail", row.detail));
      if (row.configPath) {
        const file = el("div", "browser-file");
        const copy = el("button", "browser-copy", view.copyText);
        copy.type = "button";
        copy.addEventListener("click", () => { api.copyBrowserConfig(row.agent); });
        file.append(el("span", "browser-file-label", view.configLabel), el("code", "browser-path", row.configPath), copy);
        item.append(file, el("p", "browser-how", row.howTo));
        if (row.restartNote) item.append(el("p", "browser-how", row.restartNote));
      }
      return item;
    }));
  }
  function showPanel(open) {
    panelOpen = open;
    $("browsers").hidden = !open;
    $("main").hidden = open;
    $("browsers-toggle").setAttribute("aria-expanded", String(open));
    api.panel(open).then(renderBrowsers);
  }
  // ── The first page: where AgEnD runs on this PC. Shown until a choice is made; the bar's button opens it again. ──
  let setupShown = false;
  function renderSetup(setup) {
    if (!setup) return;
    const { view } = setup;
    setupShown = setup.open;
    $("setup").hidden = !setup.open;
    // The page takes the whole window below the bar: the other two are behind it while it shows.
    if (setup.open) { $("main").hidden = true; $("browsers").hidden = true; }
    else { $("main").hidden = panelOpen; $("browsers").hidden = !panelOpen; }
    $("setup-toggle").hidden = !setup.required || setup.chosen === null;
    $("setup-toggle").textContent = view.openText;
    $("browsers-toggle").hidden = setup.open || browsersOff;
    $("setup-title").textContent = view.title;
    $("setup-intro").textContent = view.intro;
    $("setup-options").replaceChildren(...view.options.map(option => {
      const card = el("div", "setup-option");
      card.dataset.where = option.where;
      card.dataset.chosen = String(option.chosen);
      const use = el("button", "setup-use", option.button);
      use.type = "button";
      use.addEventListener("click", () => { api.chooseSetup(option.where).then(renderSetup); });
      card.append(el("h2", "setup-name", option.name), el("p", "setup-text", option.text), use);
      return card;
    }));
    $("setup-wsl-note").textContent = view.wslNote;
    $("setup-wsl-note").hidden = !view.wslNote;
    $("setup-wsl-steps").replaceChildren(...view.wslSteps.map(step => el("li", "", step)));
    $("setup-wsl-steps").hidden = view.wslSteps.length === 0;
    $("setup-pc-title").textContent = view.pcTitle;
    $("setup-pc").replaceChildren(...view.pc.flatMap(line => [el("dt", "", line.what), el("dd", "", line.found)]));
  }
  api.setup().then(renderSetup);
  api.onSetup(renderSetup);
  $("setup-toggle").addEventListener("click", () => { api.openSetup(!setupShown).then(renderSetup); });

  api.browsers().then(renderBrowsers);
  api.onBrowsers(renderBrowsers);
  $("browsers-toggle").addEventListener("click", () => { showPanel(!panelOpen); });

  $("start").addEventListener("click", () => { api.start().then(render); });
  $("stop").addEventListener("click", () => { api.stop().then(render); });
  $("retry").addEventListener("click", () => { api.retryDashboard().then(render); });
})();
