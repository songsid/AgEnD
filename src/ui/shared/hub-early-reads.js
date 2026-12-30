// M-5900: the Hub page's first read (/hub/v1/bootstrap), started in <head> before the stylesheets and modules load
// (web-api.ts withHubEarlyReads; comment lines are stripped there). Consumed at most once by hub-client.js bootstrap()
// when the path matches, with zero browser caching of chat data; aborted and removed on mismatch, abandonment, pagehide,
// or session retirement (sign-in, sign-out, 401).
(function () {
  "use strict";
  if (typeof fetch !== "function" || typeof AbortController !== "function") return;
  var UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  var ABANDON_MS = 30000;
  var path = "/hub/v1/bootstrap";
  try {
    var p = String(location.pathname || "").replace(/\/+$/, "");
    if (p === "/ui/hub" && typeof URLSearchParams === "function") {
      var q = new URLSearchParams(location.search || "");
      var view = q.get("view"), join = q.get("join"), room = q.get("room");
      if (q.get("joinInfo") !== "1" && !UUID.test(join || "") && (!view || view === "office") && UUID.test(room || "")) {
        path = "/hub/v1/bootstrap?room=" + room + "&limit=50";
      }
    }
  } catch (e) { /* keep /hub/v1/bootstrap */ }
  var abort = new AbortController(), taken = false;
  var done = fetch(path, {
    method: "GET",
    headers: { Accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    signal: abort.signal,
  }).then(
    function (r) {
      if (abort.signal.aborted) return { ok: false, response: null, json: null };
      return r.json().then(
        function (json) { return abort.signal.aborted ? { ok: false, response: null, json: null } : { ok: true, response: r, json: json }; },
        function () { return abort.signal.aborted ? { ok: false, response: null, json: null } : { ok: true, response: r, json: null }; }
      );
    },
    function () { return { ok: false, response: null, json: null }; }
  );
  function detach() {
    clearTimeout(timer);
    if (typeof window.removeEventListener === "function") window.removeEventListener("pagehide", discard);
    try { if (window.AgendHubFirstRead === handle) delete window.AgendHubFirstRead; } catch (e) { /* ignored */ }
  }
  function discard() {
    if (taken) return;
    taken = true;
    done = null;
    detach();
    try { abort.abort(); } catch (e) { /* ignored */ }
  }
  var timer = setTimeout(discard, ABANDON_MS);
  if (typeof window.addEventListener === "function") window.addEventListener("pagehide", discard, { once: true });
  var handle = {
    path: path,
    abort: discard,
    take: function (expectedPath) {
      if (taken) return null;
      taken = true;
      var pDone = done;
      done = null;
      detach();
      if (expectedPath !== path) {
        try { abort.abort(); } catch (e) { /* ignored */ }
        return null;
      }
      return {
        done: pDone,
        abort: function () { try { abort.abort(); } catch (e) { /* ignored */ } },
      };
    },
  };
  window.AgendHubFirstRead = handle;
})();
