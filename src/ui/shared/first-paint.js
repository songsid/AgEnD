// M-5491: a chat page's first paint. The server writes this file into the <head> of a signed-in member's chat page, after theme.js
// (web-api.ts withFirstPaint; its comment lines are left out there). It gives the page's first frame, drawn before any style sheet or
// module is there, the colours and sizes the chat had when it was last open here (first-look.js). Without them: AgEnD's own.
(function () {
  "use strict";
  var root = document.documentElement, look = null, path = location.pathname, name = null;
  try {
    var m = /^\/ui\/chat\/([^/]+)$/.exec(path);
    name = m ? decodeURIComponent(m[1]) : path === "/ui" || path === "/" ? localStorage.getItem("agend_last_instance") : null;
    look = JSON.parse(localStorage.getItem("agend_first_look") || "null");
  } catch (e) { return; }
  if (!name || !look || look.v !== 1 || look.name !== name || !look.paint) return;
  var mode = root.getAttribute("data-theme") || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  var p = Object.prototype.hasOwnProperty.call(look.paint, mode) ? look.paint[mode] : null;
  if (!p || (p.palette || "") !== (root.getAttribute("data-palette") || "")) return;
  var COLOR = /^rgba?\([0-9., ]{5,40}\)$/, colours = { head: "--look-head", main: "--look-main", box: "--look-box", text: "--look-text" }, k;
  for (k in colours) if (COLOR.test(p[k])) root.style.setProperty(colours[k], p[k]);
  // The sizes only at the width they were measured at: a turned phone or a resized window has others.
  var sizes = { headH: "--look-head-h", footH: "--look-foot-h", boxH: "--look-box-h", boxGap: "--look-box-gap" }, across = { mainL: "--look-main-l", boxL: "--look-box-l", boxW: "--look-box-w" };
  if (!look.size || look.size.width !== window.innerWidth) return;
  var set = function (to, v, below) { if (typeof v === "number" && v >= 0 && v < below) root.style.setProperty(to, Math.round(v) + "px"); };
  for (k in sizes) set(sizes[k], look.size[k], window.innerHeight / 2);
  for (k in across) set(across[k], look.size[k], window.innerWidth);
})();
