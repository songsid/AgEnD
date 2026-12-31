// S-1555: a click on the dark area around a dialog closes it, but only a real one: pressed AND released there. A text
// selection dragged out of a field ends on the dark area too, and the browser then sends the dialog itself the click (the
// nearest element both ends share), which closed the dialog and lost what was typed.

// What is known of the press now down on a dialog: true (all on the dark area) or false. Kept by element, not in the
// listeners: a dialog that redraws between press and release attaches new ones.
const presses = new WeakMap();

/**
 * Call `close` for a click on the dark area of `dialog`. `isBackdrop(target)`: what counts as it (the dialog element itself,
 * outside its inner box). A click with no press seen (a script, a tool that only clicks) counts, as before. Returns the undo.
 */
export function onBackdropPress(dialog, close, isBackdrop = (target) => target === dialog) {
  const down = (e) => { if (e.isPrimary !== false) presses.set(dialog, isBackdrop(e.target)); };
  const up = (e) => { if (e.isPrimary !== false && presses.get(dialog) && !isBackdrop(e.target)) presses.set(dialog, false); };
  const click = (e) => {
    const there = presses.get(dialog) !== false && isBackdrop(e.target);
    presses.delete(dialog);
    if (there) close();
  };
  // Capture: seen even where something inside keeps its presses to itself.
  dialog.addEventListener("pointerdown", down, true);
  dialog.addEventListener("pointerup", up, true);
  dialog.addEventListener("click", click);
  return () => {
    dialog.removeEventListener("pointerdown", down, true);
    dialog.removeEventListener("pointerup", up, true);
    dialog.removeEventListener("click", click);
  };
}
