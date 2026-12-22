// M-5149: a chat page's first read, asked for before the styles and the modules. The server writes this file into the <head>
// of a signed-in member's chat page (web-api.ts withEarlyReads; its comment lines are left out there). The chat this page is about to open, the fleet status it is drawn with
// and where both end come in one answer (GET /ui/history?…&status=1), while the page's own code is still loading. Before
// it, that read waited for the code, then for the stream, then for the stream's first status.
//
// `AgendFirstRead`: { instance, done } — `done` settles with the answer, or null (refused, failed, too slow): the page
// then reads everything the way it does without this file.
(function () {
  "use strict";
  var LIMIT_MS = 4000;
  function chat() {
    var path = location.pathname, m = /^\/ui\/chat\/([^/]+)$/.exec(path);
    try {
      if (m) return decodeURIComponent(m[1]);
      return path === "/ui" || path === "/" ? localStorage.getItem("agend_last_instance") : null;     // app.js opens it
    } catch (e) { return null; }
  }
  var name = chat();
  if (!name || typeof fetch !== "function" || typeof AbortController !== "function") return;
  var abort = new AbortController();
  var limit = setTimeout(function () { abort.abort(); }, LIMIT_MS);
  // The same number of messages as the chat's own read (chat-store.js LIVE_HELD).
  var done = fetch("/ui/history?instance=" + encodeURIComponent(name) + "&limit=200&status=1", { credentials: "same-origin", cache: "no-store", signal: abort.signal })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) { return d && Array.isArray(d.messages) && d.status && typeof d.cursor === "string" ? d : null; })
    .catch(function () { return null; })
    .then(function (d) { clearTimeout(limit); return d; });
  window.AgendFirstRead = { instance: name, done: done };
})();
