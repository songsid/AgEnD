// M-5491: a chat page's style sheets stand behind its first frame, in the body, so that the frame doesn't wait for them (web-api.ts withFirstPaint writes
// this file right after them, without its comment lines). What the app links later goes to the end of the head and must win over them, as on every other
// page. So each gets its place in the head, in the same order and before anything linked later (before the title), and the one in the body goes once that
// one is there. If it can't load, the first stays. Only after the first frame: WebKit draws nothing while a sheet in the head is loading, also one it has.
(function () {
  "use strict";
  var links = document.querySelectorAll('body > link[rel="stylesheet"]'), done = false;
  function move() {
    if (done) return;
    done = true;
    var place = document.querySelector("title");
    Array.prototype.forEach.call(links, function (link) {
      var own = link.cloneNode(false);
      own.addEventListener("load", function () { link.remove(); });
      own.addEventListener("error", function () { own.remove(); });
      document.head.insertBefore(own, place);
    });
  }
  requestAnimationFrame(function () { setTimeout(move, 0); });
  setTimeout(move, 1000); // a page in the background draws no frame
})();
