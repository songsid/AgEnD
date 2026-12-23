// S-449: runs from the start of every page in every shell that is compared, the same text in each: an initialization
// script in Tauri, a preload in Electron. It says when the signed-in dashboard of an empty fleet shows its content: the
// "New agent" button on the chat page, which appears only when the data has arrived. A loading or an error panel does not
// count. It is an estimate of "content ready", not of the first pixel. The result travels in the page's title, because
// every shell can see a title without giving the page a bridge.
(() => {
  if (window.top !== window) return;
  const shown = () => {
    const button = location.pathname.startsWith("/ui") && document.body?.dataset.mode === "full" ? document.querySelector("#main .p-chat .empty .btn-primary") : null;
    if (!button) return false;
    const box = button.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(button).visibility === "visible";
  };
  const look = () => {
    if (!shown()) { requestAnimationFrame(look); return; }
    // Two more frames: the one that shows it has then been drawn. If it is gone again, it was not the end state.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!shown()) { look(); return; }
      document.title = `AGEND-READY ${Date.now()} ${innerWidth}x${innerHeight}@${devicePixelRatio}`;
    }));
  };
  requestAnimationFrame(look);
})();
