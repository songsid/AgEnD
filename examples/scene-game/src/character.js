// Game scene runtime: character.
function reactionFor(person, key, level, fallback, timeSlot) {
  const table = person.openingReactions?.[currentOpening()]?.[key] ?? person.reactions?.[key];
  const tier = table?.findLast(({ minLevel }) => minLevel <= level);
  if (!tier) return fallback;
  const timed = tier.lines.filter((line2) => line2.timeSlots?.includes(timeSlot));
  const lines = timed.length ? timed : tier.lines.filter((line2) => !line2.timeSlots);
  if (!lines.length) return fallback;
  const line = lines[Math.floor(Math.random() * lines.length)];
  return { line: line.text, expression: line.expression ?? fallback.expression };
}
function outfitId(person, requested) {
  const outfits = person?.outfits;
  if (!outfits) return null;
  if (requested && Object.hasOwn(outfits, requested)) return requested;
  return person.defaultOutfit;
}
function outfitPicture(person, requested, expression, hasImage = () => true) {
  const id = outfitId(person, requested);
  const outfit = id && person.outfits[id];
  if (!outfit) return null;
  if (Object.hasOwn(outfit.expressions, expression) && hasImage(outfit.expressions[expression])) {
    return outfit.expressions[expression];
  }
  return outfit.expressions.normal;
}
function outfitPosePicture(outfit, pose, expression, hasImage) {
  const variant = pose && Object.hasOwn(outfit.poses ?? {}, pose) ? outfit.poses[pose] : null;
  if (!variant || variant.body && !hasImage(variant.body)) return null;
  const { images, ...layout } = variant;
  const expressive = Object.hasOwn(images, expression) ? images[expression] : null;
  const image = expressive && hasImage(expressive) ? expressive : images.normal;
  return image && hasImage(image) ? { ...layout, image } : null;
}
function moodExpression(person, outfit, pose) {
  const mood = progress.mood(person.id);
  const { expression, alternative } = sceneMoods[mood];
  const images = outfit.poses?.[pose]?.images ?? outfit.expressions;
  if (alternative && !assets.hasOriginal(images[expression]) && assets.hasOriginal(images[alternative])) return alternative;
  return expression;
}
function locationPortraitPictures(person, location, expression, pose) {
  const appearance = person?.appearance ?? resolveLocationOutfit(content, person, location?.id);
  if (!appearance) return null;
  const { outfit: id, normal, idleImage } = appearance;
  const outfit = person.outfits?.[id];
  if (!outfit) return { outfit: id ?? appearance.kind, normal, standing: normal, idleImage };
  const mood = expression ?? appearance.expression ?? moodExpression(person, outfit, pose);
  const standing = outfitPicture(person, id, mood, (name) => assets.hasOriginal(name) && !assets.failed(name));
  const posed = outfitPosePicture(outfit, pose, mood, assets.hasOriginal);
  return { outfit: id, normal, standing, posed, idleImage };
}
function portraitName(person, location, reaction) {
  if (!person?.outfits) return null;
  return locationPortraitPictures(person, location, reaction)?.standing;
}
function createLocationPanel(host) {
  let panel = null;
  return (next) => {
    if (!next && !panel) return;
    const focused = panel?.contains(document.activeElement) ? document.activeElement.dataset.control : null;
    const scrollable = [".face-actions", ".face-gift-grid", ".face-activity-list"];
    const positions = scrollable.map((selector) => panel?.querySelector(selector)?.scrollTop ?? 0);
    const sameCharacter = next?.dataset.character === panel?.dataset.character;
    host.replaceChildren(...next ? [next] : []);
    host.hidden = !next;
    if (next) placeLocationMoods(next);
    if (next && sameCharacter) {
      scrollable.forEach((selector, index) => {
        const section = next.querySelector(selector);
        if (section) section.scrollTop = positions[index];
      });
      if (focused) next.querySelector(`[data-control="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    panel = next;
  };
}
function paintPanelArt(menu) {
  const panel = content.artwork.layout.ui.panel;
  const bitmap = panel && assets.get(panel.name);
  if (!bitmap) return;
  menu.classList.add("has-panel-art");
  if (panel.text) {
    menu.style.paddingInline = `max(.8rem, ${panel.text.x * 100}%) max(.8rem, ${(1 - panel.text.x - panel.text.w) * 100}%)`;
  }
  const canvas = element("canvas", "menu-paper");
  canvas.setAttribute("aria-hidden", "true");
  menu.prepend(canvas);
  const w = canvas.width = menu.clientWidth;
  const h = canvas.height = menu.clientHeight;
  if (!w || !h) return;
  const ctx = canvas.getContext("2d");
  if (!panel.insets) {
    ctx.drawImage(bitmap, 0, 0, w, h);
    return;
  }
  const { left, top, right, bottom } = panel.insets;
  const edge = Math.min(1, w / (left + right || 1), h / (top + bottom || 1));
  const sx = [0, left, panel.width - right, panel.width];
  const sy = [0, top, panel.height - bottom, panel.height];
  const dx = [0, left * edge, w - right * edge, w];
  const dy = [0, top * edge, h - bottom * edge, h];
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) {
      ctx.drawImage(
        bitmap,
        sx[x],
        sy[y],
        sx[x + 1] - sx[x],
        sy[y + 1] - sy[y],
        dx[x],
        dy[y],
        dx[x + 1] - dx[x],
        dy[y + 1] - dy[y]
      );
    }
  }
}
