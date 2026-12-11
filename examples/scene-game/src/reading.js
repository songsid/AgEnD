// Game scene runtime: reading.
function createReadingPreferences(onChange, onVisibilityChange) {
  const dialog = document.getElementById("reading-preferences");
  const speed = document.getElementById("reading-speed");
  const automatic = document.getElementById("reading-auto");
  const display = { slow: 58, normal: 28, fast: 14, instant: 0 };
  let trigger = null;
  const persist = () => {
    onChange({ speed: speed.value, auto: automatic.checked });
  };
  speed.addEventListener("change", persist);
  automatic.addEventListener("change", persist);
  for (const entry of document.querySelectorAll(".reading-launch")) {
    entry.addEventListener("click", () => {
      trigger = entry;
      dialog.dataset.from = entry.id;
      dialog.showModal();
      speed.focus();
      onVisibilityChange();
    });
  }
  for (const close of dialog.querySelectorAll("[data-reading-close]")) {
    close.addEventListener("click", () => dialog.close());
  }
  dialog.addEventListener("close", () => {
    trigger?.focus({ preventScroll: true });
    trigger = null;
    onVisibilityChange();
  });
  return {
    get delay() {
      return display[speed.value];
    },
    get auto() {
      return automatic.checked;
    },
    toggle() {
      automatic.checked = !automatic.checked;
      persist();
    },
    load(preferences) {
      if (preferences && Object.hasOwn(display, preferences.speed)) speed.value = preferences.speed;
      if (typeof preferences?.auto === "boolean") automatic.checked = preferences.auto;
    }
  };
}
