// S-449: runs inside the page of every shell that is compared, the same text in each. It says when the signed-in
// dashboard shows its first content: the boot placeholder is gone, and the frame that shows it has been drawn. The
// time travels in the page's title, because every shell can see a title without giving the page a bridge.
(() => {
  if (window.top !== window || window.__agendReady) return;
  window.__agendReady = true;
  const shown = () => {
    const app = document.getElementById("app");
    return !location.pathname.startsWith("/signin") && app && app.childElementCount > 0 && !document.querySelector(".sk-boot");
  };
  const look = () => {
    if (!shown()) { requestAnimationFrame(look); return; }
    requestAnimationFrame(() => { document.title = `AGEND-READY ${Date.now()}`; });
  };
  look();
})();
