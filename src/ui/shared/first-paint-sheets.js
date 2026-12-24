// M-5491: a chat page's style sheets stand behind its first frame, in the body, so that the frame doesn't wait for them (web-api.ts withFirstPaint writes
// this file right after them, without its comment lines). What the app links later goes to the end of the head and must win over them, as on every other
// page. So each gets its place in the head, in the same order, and the one in the body goes once that one is there. If it can't load, the first stays.
(function () {
  "use strict";
  Array.prototype.forEach.call(document.querySelectorAll('body > link[rel="stylesheet"]'), function (link) {
    var own = link.cloneNode(false);
    own.addEventListener("load", function () { link.remove(); });
    own.addEventListener("error", function () { own.remove(); });
    document.head.appendChild(own);
  });
})();
