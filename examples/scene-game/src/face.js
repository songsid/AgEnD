// Game scene runtime: face.
const faceIcons = { talk: "💬", pat: "✋", feed: "🍰", gift: "🎁", work: "▤", wardrobe: "", story: "▣", tasks: "◇", report: "✓" };
function faceAction(key, label, action, detail = "") {
  const control = button("", action, "face-action");
  control.dataset.control = key;
  control.setAttribute("aria-label", label);
  const icon = element("span", "face-action-icon", faceIcons[key] ?? "＋");
  icon.setAttribute("aria-hidden", "true");
  if (key === "wardrobe") icon.classList.add("face-wardrobe-hanger");
  const info = element("span", "face-action-info");
  const message = element("span", "face-action-detail", detail);
  message.id = `face-action-${key}`;
  control.setAttribute("aria-describedby", message.id);
  info.append(element("strong", "", label), message);
  control.append(icon, info);
  return control;
}
function makeAffectionWidget(person) {
  const level = progress.level(person.id);
  const score = progress.score(person.id);
  const start = affectionLevels[level - 1];
  const end = affectionLevels[level];
  const amount = end === void 0 ? 1 : Math.min(1, (score - start) / (end - start));
  const widget = element("div", "face-affection");
  widget.setAttribute("aria-label", `好感等級 ${level}`);
  const art = content.artwork.layout.affection;
  const badge2 = element("span", "face-affection-badge");
  const badgeArt = art && assets.get(art.badge);
  if (badgeArt) {
    badge2.append(photoCanvas(badgeArt));
    badge2.style.setProperty("--level-x", `${art.anchor[0] * 100}%`);
    badge2.style.setProperty("--level-y", `${art.anchor[1] * 100}%`);
  } else badge2.classList.add("has-no-art");
  badge2.append(element("strong", "", String(level)));
  const tracker = element("span", "face-affection-track");
  tracker.setAttribute("role", "progressbar");
  tracker.setAttribute("aria-label", "好感進度");
  tracker.setAttribute("aria-valuenow", String(Math.round(amount * 100)));
  const frame = art && assets.get(art.frame);
  const fill = art && assets.get(art.fill);
  if (frame && fill) {
    const strip = element("canvas");
    strip.setAttribute("aria-hidden", "true");
    strip.width = 192;
    strip.height = frame.height;
    const ctx = strip.getContext("2d");
    stretchAffection(ctx, frame, art.frameInsets, 0, 0, strip.width, frame.height);
    const [left, top, fillWidth, height] = art.fillRect;
    const width = strip.width - (frame.width - fillWidth);
    if (amount > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, width * amount, height);
      ctx.clip();
      stretchAffection(ctx, fill, art.fillInsets, left, top, width, height);
      ctx.restore();
    }
    tracker.append(strip);
  } else {
    const generic = element("span", "face-affection-placeholder");
    generic.style.width = `${amount * 100}%`;
    tracker.append(generic);
  }
  widget.append(badge2, tracker, element("span", "face-affection-caption", end === void 0 ? "已達最高等級" : `再 ${end - score} 點升級`));
  return widget;
}
function stretchAffection(ctx, bitmap, { left, right }, x, y, width, height) {
  const middle = bitmap.width - left - right;
  const room = width - left - right;
  ctx.drawImage(bitmap, 0, 0, left, bitmap.height, x, y, left, height);
  ctx.drawImage(bitmap, left, 0, middle, bitmap.height, x + left, y, room, height);
  ctx.drawImage(bitmap, bitmap.width - right, 0, right, bitmap.height, x + width - right, y, right, height);
}
function faceMood(person, head, forehead) {
  const mood = progress.mood(person.id);
  const chip = element("span", "face-mood");
  chip.dataset.mood = mood;
  chip.dataset.character = person.id;
  chip.dataset.forehead = JSON.stringify(forehead ?? [head.x + head.w / 2, head.y - head.h * 0.48, head.w * 1.9]);
  if (forehead?.[3] !== void 0) chip.dataset.eyeLine = String(forehead[3]);
  else if (!forehead) chip.dataset.eyeLine = String(head.y + head.h * 0.38);
  chip.setAttribute("role", "img");
  chip.setAttribute("aria-label", `${person.name}的心情：${sceneMoods[mood].label}`);
  return chip;
}
const moodContours = /* @__PURE__ */ new WeakMap();
let lastMoodChip;
function moodContour(image) {
  if (moodContours.has(image)) return moodContours.get(image);
  const canvas = image instanceof HTMLCanvasElement ? image : photoCanvas(image);
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  const rows = Array.from({ length: height }, (_, y) => {
    let left = width;
    let right = 0;
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= 16) continue;
      left = Math.min(left, x);
      right = x + 1;
    }
    return left < right ? [left / width, right / width] : null;
  });
  moodContours.set(image, rows);
  return rows;
}
function moodSideCenter(side, frames, portraitRows, portrait2, panelWidth, eyeLine, preferredCenter, bodyGap) {
  const right = side.side === "right";
  let min = right ? preferredCenter : 0;
  let max = right ? panelWidth : preferredCenter;
  for (const frame of frames) {
    if (frame.y < 0 || frame.y + frame.size > eyeLine) return null;
    min = Math.max(min, -frame.x);
    max = Math.min(max, panelWidth - frame.x - frame.size);
    const rowHeight = frame.size / side.rows.length;
    for (const [index, row] of side.rows.entries()) {
      if (!row) continue;
      const tailTip = index / side.rows.length >= side.v - 0.0625;
      const gap = tailTip ? bodyGap / 3 : bodyGap;
      const y = frame.y + index * rowHeight;
      const first = Math.max(0, Math.floor((y - portrait2.y - gap) * portraitRows.length / portrait2.height));
      const end = Math.min(
        portraitRows.length,
        Math.ceil((y + rowHeight + gap - portrait2.y) * portraitRows.length / portrait2.height)
      );
      const innerEdge = frame.x + row[right ? 0 : 1] * frame.size;
      for (let i = first; i < end; i++) {
        const outline = portraitRows[i];
        if (!outline) continue;
        const edge = portrait2.x + outline[right ? 1 : 0] * portrait2.width;
        if (right) min = Math.max(min, edge + gap - innerEdge);
        else max = Math.min(max, edge - gap - innerEdge);
      }
      if (min > max) return null;
    }
  }
  return min <= max ? right ? min : max : null;
}
function placeFaceMood(panel, chip, canvas) {
  if (!chip || !canvas) return;
  const config = content.artwork.layout.moodBubble;
  const icon = assets.get(moodAsset(chip.dataset.mood));
  if (!config || !icon) return;
  const size = chip.getBoundingClientRect().width;
  const fullSymbolSize = 63;
  const smallIcon = chip.dataset.mood === "tangle" && size < fullSymbolSize ? assets.get(config.smallTangle) : icon;
  if (!smallIcon) return;
  const panelRect = panel.getBoundingClientRect();
  const art = canvas.getBoundingClientRect();
  if (!art.width || !art.height) return;
  const portrait2 = { x: art.x - panelRect.x, y: art.y - panelRect.y, width: art.width, height: art.height };
  const [foreheadCenter, bangsTop, headWidth] = JSON.parse(chip.dataset.forehead);
  const centerX = portrait2.x + foreheadCenter * art.width;
  const foreheadY = portrait2.y + bangsTop * art.height;
  const headPixels = headWidth * art.width;
  const eyeY = chip.dataset.eyeLine === void 0 ? foreheadY + headPixels * 0.5 : portrait2.y + Number(chip.dataset.eyeLine) * art.height;
  const eyeLine = Math.min(panelRect.height, eyeY);
  const portraitRows = moodContour(canvas);
  const sides = config.sides.flatMap((side2) => {
    const bitmap = assets.get(side2.name);
    if (!bitmap) return [];
    const [u, v] = side2.tip.map((value, index) => value / config.size[index]);
    return [{ ...side2, bitmap, rows: moodContour(bitmap), u, v }];
  });
  const tailY = foreheadY + headPixels * 0.24;
  const heights = [0, -0.125, -0.25, -0.42, -0.58, -0.8, -1.05, -1.35];
  function atHeight(side2, offset, expanded2, panelWidth) {
    const peak = expanded2 ? 4 / 3 : 1;
    const keyframes = [[0.72, size / 16], [peak, -size / 12], [1, 0]];
    const { u, v } = side2;
    const frame = (scale, rise) => ({
      x: (u - 0.5) * size - u * size * scale,
      y: tailY + offset * size - v * size * scale + rise,
      size: size * scale
    });
    const frames = keyframes.slice(1).flatMap(([scale, rise], index) => {
      const [fromScale, fromRise] = keyframes[index];
      return [0, 0.25, 0.5, 0.75, 1].map((t) => frame(fromScale + (scale - fromScale) * t, fromRise + (rise - fromRise) * t));
    });
    const direction = side2.side === "right" ? 1 : -1;
    const preferred = centerX + direction * (headPixels * 0.35 + size / 2);
    const center = moodSideCenter(side2, frames, portraitRows, portrait2, panelWidth, eyeLine, preferred, size / 3);
    if (center === null) return null;
    const rest = frame(1, 0);
    return {
      side: side2,
      bounds: { x: center + rest.x, y: rest.y },
      expanded: expanded2,
      origin: `${u * 100}% ${v * 100}%`,
      distance: Math.abs(center - centerX)
    };
  }
  const preference = new Map(sides.map((side2) => [
    side2,
    atHeight(side2, 0, false, Infinity)?.distance ?? Infinity
  ]));
  sides.sort((a, b) => preference.get(a) - preference.get(b));
  let placement;
  for (const side2 of sides) {
    for (const expanded2 of [true, false]) {
      for (const offset of heights) {
        placement = atHeight(side2, offset, expanded2, panelRect.width);
        if (placement) break;
      }
      if (placement) break;
    }
    if (placement) break;
  }
  if (!placement) return;
  const { side, bounds, expanded, origin } = placement;
  const group = element("span", "face-mood-composition");
  const resting = photoCanvas(side.bitmap, "face-mood-art");
  resting.getContext("2d").drawImage(smallIcon, ...config.icon);
  group.style.transformOrigin = origin;
  group.append(resting);
  chip.classList.toggle("is-compact-pop", !expanded);
  if (expanded && size * 4 / 3 >= fullSymbolSize && smallIcon !== icon) {
    const expanded2 = photoCanvas(side.bitmap, "face-mood-art face-mood-peak");
    expanded2.getContext("2d").drawImage(icon, ...config.icon);
    group.append(expanded2);
  }
  chip.append(group);
  chip.style.left = `${bounds.x}px`;
  chip.style.top = `${bounds.y}px`;
  chip.dataset.side = side.side;
  chip.classList.add("is-positioned");
  const id = `${chip.dataset.character}/${chip.dataset.mood}`;
  if (!chip.dataset.idleMood) {
    if (lastMoodChip !== id) chip.classList.add("is-new");
    lastMoodChip = id;
  }
}
function placeLocationMoods(panel) {
  const focus = panel.querySelector("canvas.face-art");
  const focusMood = panel.querySelector(".face-mood:not([data-idle-mood])");
  if (!focus || !focusMood) lastMoodChip = null;
  placeFaceMood(panel, focusMood, focus);
  for (const chip of panel.querySelectorAll("[data-idle-mood]")) {
    const sprite = panel.querySelector(`[data-idle-character="${chip.dataset.idleMood}"] canvas`);
    placeFaceMood(panel, chip, sprite);
  }
}
let idleScene;
function releaseFaceIdleArt() {
  idleScene = null;
}
function paintIdleFurniture(scene, occluders, background) {
  const backdrop = assets.get(background);
  const sources = occluders.map(({ image }) => backdrop && assets.get(image));
  if (scene.occluders === occluders && sources.every((image, index) => image === scene.furnitureSources[index])) return;
  for (const node of scene.layer.querySelectorAll(".face-idle-furniture")) node.remove();
  scene.occluders = occluders;
  scene.furnitureSources = sources;
  occluders.forEach(({ id, name, depth }, index) => {
    const bitmap = sources[index];
    if (!bitmap) return;
    const canvas = photoCanvas(bitmap, "face-idle-furniture");
    canvas.style.zIndex = String(Math.round(depth * 1e4) + 1);
    canvas.dataset.idleFurniture = id;
    canvas.setAttribute("aria-label", name);
    scene.layer.append(canvas);
  });
}
const faceRosterOneRow = 138;
function prepareFaceIdle(location) {
  stage.classList.toggle("fit-location-scene", Boolean(location));
  if (!location) {
    releaseFaceIdleArt();
    return;
  }
  if (idleScene?.location !== location.id) {
    idleScene = {
      location: location.id,
      layer: element("div", "face-idle-art"),
      figures: /* @__PURE__ */ new Map(),
      rosterScroll: 0,
      furnitureSources: []
    };
  }
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const artWidth = Math.min(width, height * 16 / 9);
  const artHeight = artWidth * 9 / 16;
  const [, , right, bottom] = content.idleStage.rooms[location.id].rosterClearance;
  const sidebarLeft = Math.max(12, Math.min(48, innerWidth * 0.03));
  const sidebarTop = height * 0.02;
  const dialogueHeight = innerHeight <= 510 ? Math.max(height * 0.3, 160) : Math.max(height * 0.24, 148 + innerHeight * 0.07);
  idleScene.rosterWidth = Math.max(0, (width - artWidth) / 2 + right * artWidth - sidebarLeft);
  const shortLandscape = width > height && innerHeight <= 510;
  const clearance = (height - artHeight) / 2 + bottom * artHeight - sidebarTop;
  const availableHeight = Math.max(0, height - sidebarTop - 8);
  const compactRoster = availableHeight < 220;
  idleScene.rosterHeight = Math.max(0, Math.min(
    204,
    innerHeight * 0.44,
    availableHeight,
    shortLandscape ? Math.max(compactRoster ? faceRosterOneRow : 128, clearance) : clearance
  ));
  idleScene.rosterDialogueRoom = Math.max(0, availableHeight - dialogueHeight);
  idleScene.compactRoster = shortLandscape && compactRoster;
  idleScene.shortRoster = shortLandscape;
}
function faceIdleArt(panel, location, characters, selectedId, background) {
  const { layer, figures } = idleScene;
  const present = new Set(characters.map(({ id }) => id));
  const returning = idleScene.focus !== selectedId ? idleScene.focus : null;
  idleScene.focus = selectedId;
  panel.append(layer);
  const stageData = content.idleStage;
  const room = stageData?.rooms[location.id];
  if (!room) return;
  paintIdleFurniture(idleScene, room.backgrounds[background]?.occluders ?? [], background);
  for (const [id, { node }] of figures) {
    if (!present.has(id)) {
      node.remove();
      figures.delete(id);
    }
  }
  characters.forEach((character) => {
    const { slot, placement } = character.station;
    const bitmap = assets.get(character.idleImage) ?? null;
    let figure = figures.get(character.id);
    if (character.id === selectedId) {
      if (!figure || figure.exit) return;
      const { node: node2 } = figure;
      node2.inert = true;
      const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280;
      const exit = node2.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: "ease-out", fill: "forwards" });
      figure.exit = exit;
      exit.finished.then(() => {
        if (figures.get(character.id) !== figure || figure.exit !== exit) return;
        node2.remove();
        figures.delete(character.id);
        if (idleScene?.figures === figures) scheduleRender();
      }).catch(() => {
      });
      return;
    }
    if (!figure || figure.bitmap !== bitmap) {
      figure?.node.remove();
      const node2 = button("", () => select(character.id), "face-idle-anchor");
      node2.tabIndex = -1;
      node2.dataset.idleCharacter = character.id;
      node2.setAttribute("aria-label", `找${character.name}`);
      const sprite2 = bitmap ? photoCanvas(bitmap) : element("span", "face-figure-fallback", character.name);
      node2.append(sprite2);
      figure = { bitmap, node: node2, sprite: sprite2 };
      figures.set(character.id, figure);
      layer.append(node2);
      if (character.id === returning && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        node2.animate([{ opacity: 0 }, { opacity: 1 }], { duration: portraitFadeMs, easing: "ease-out" });
      }
    }
    const { node, sprite } = figure;
    if (figure.exit) {
      figure.exit.cancel();
      figure.exit = null;
      node.inert = false;
    }
    node.dataset.idleSlot = slot.id;
    node.dataset.costume = character.appearance.outfit ?? character.appearance.kind ?? "";
    node.dataset.idleImage = character.idleImage ?? "";
    node.style.left = `${placement.left * 100}%`;
    node.style.top = `${placement.top * 100}%`;
    node.style.height = `${placement.height * 100}%`;
    node.style.width = `${placement.width * 100}%`;
    node.style.zIndex = String(Math.round((placement.depth ?? placement.y) * 1e4));
    node.style.setProperty("--idle-foot-x", `${placement.feet[0] * 100}%`);
    node.style.setProperty("--idle-foot-y", `${placement.feet[1] * 100}%`);
    const forehead = content.artwork.layout.moodBubble?.forehead?.[character.idleImage];
    if (forehead && bitmap) {
      const [x, top, width, eyes] = forehead;
      const heightRatio = bitmap.height / sprite.height;
      const headAnchor = [x, top * heightRatio, width];
      if (eyes !== void 0) headAnchor.push(eyes * heightRatio);
      const chip = faceMood(character, null, headAnchor);
      chip.dataset.idleMood = character.id;
      panel.append(chip);
    }
  });
}
let faceArtwork;
const portraitFadeMs = 200;
let leavingPortrait = null;
let portraitFadeIn = null;
function crossFadePortrait(previous, next) {
  leavingPortrait?.animation.cancel();
  leavingPortrait?.canvas.remove();
  leavingPortrait = null;
  portraitFadeIn = null;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    previous?.remove();
    return;
  }
  if (previous?.isConnected) {
    const from = Number(getComputedStyle(previous).opacity) || 0;
    for (const running of previous.getAnimations()) running.cancel();
    previous.classList.add("is-leaving");
    const animation = previous.animate(
      [{ opacity: from }, { opacity: 0 }],
      { duration: portraitFadeMs * from, easing: "ease-out", fill: "forwards" }
    );
    leavingPortrait = { canvas: previous, animation };
    animation.finished.then(() => {
      if (leavingPortrait?.animation !== animation) return;
      previous.remove();
      leavingPortrait = null;
    }).catch(() => {
    });
  }
  portraitFadeIn = performance.now();
  continuePortraitFade(next);
}
function continuePortraitFade(canvas) {
  if (portraitFadeIn === null || canvas.getAnimations().length) return;
  const elapsed = performance.now() - portraitFadeIn;
  if (elapsed >= portraitFadeMs) {
    portraitFadeIn = null;
    return;
  }
  const animation = canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: portraitFadeMs, easing: "ease-out" });
  animation.currentTime = elapsed;
}
let faceEntrance;
function drawFacePortrait(panel, person, picture, expression, pose) {
  const bitmap = assets.get(picture);
  if (!bitmap) {
    faceArtwork = null;
    panel.append(element("span", "face-portrait-fallback", person.name));
    return;
  }
  const body = pose?.body && assets.get(pose.body);
  if (faceArtwork?.bitmap !== bitmap || faceArtwork?.body !== body) {
    let source = bitmap;
    if (body) {
      source = photoCanvas(body);
      source.getContext("2d").drawImage(bitmap, ...pose.faceOffset);
    }
    faceArtwork = { bitmap, body, canvas: portraitCanvas(source, "face-art") };
  }
  const { canvas } = faceArtwork;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const station = portraitLayout(width, height, "location", 1, content.artwork.portraitWidth).stations.location;
  const sitting = expression?.pose === "sit" && Boolean(pose);
  if (pose && !sitting) station.scale = Math.min(station.scale, width * 0.56 / canvas.width, height * (pose.supportY === void 0 ? 0.96 : 0.65) / canvas.height);
  const location = content.locations[world.place.locationId];
  const background = locationBackground(location, world.place.timeSlot);
  const floor = content.artwork.layout.standing[background]?.rect;
  if (floor) {
    const artWidth = Math.min(width, height * 16 / 9);
    const edge = (width - artWidth) / 2;
    station.center = Math.max(edge + floor.x * artWidth, Math.min(station.center, edge + (floor.x + floor.w) * artWidth));
  }
  if (sitting) station.center = width * 0.7;
  else if (pose) {
    const half = canvas.width * station.scale / 2;
    station.center = Math.min(width * 0.98 - half, Math.max(width * 0.42 + half, station.center));
  }
  const offset = Math.min(0, pose?.offsetY ?? 0);
  const firstInk = moodContour(canvas).findIndex(Boolean);
  const topMargin = Math.max(6, height * 0.025);
  const dialogueHeight = innerHeight <= 510 ? Math.max(height * 0.3, 160) : Math.max(height * 0.24, 148 + innerHeight * 0.07);
  const supported = pose?.supportY !== void 0 && !activeGift && (dialogue || requestedTalk || faceLine(person));
  const visibleAboveBase = (supported ? pose.supportY + 1 : canvas.height + offset) - Math.max(0, firstInk);
  if (visibleAboveBase > 0) {
    const base = supported ? height - dialogueHeight : height;
    station.scale = Math.min(station.scale, Math.max(1, base - topMargin) / visibleAboveBase);
  }
  placePortrait(canvas, width, height, station, pose?.offsetY ?? 0);
  if (supported) {
    const below = (canvas.height - pose.supportY - 1) * station.scale;
    canvas.style.setProperty("--portrait-bottom", `calc(var(--face-dialogue-height) - ${below}px)`);
  }
  canvas.dataset.scale = String(station.scale);
  const entering = faceEntrance !== selected;
  const previous = entering ? document.querySelector("canvas.face-art:not(.is-leaving)") : null;
  panel.append(canvas);
  if (entering) {
    faceEntrance = selected;
    crossFadePortrait(previous === canvas ? null : previous, canvas);
  } else continuePortraitFade(canvas);
  if (leavingPortrait) canvas.after(leavingPortrait.canvas);
  const rect = portraitRectangle(width, height, canvas.width, canvas.height, station, pose?.offsetY ?? 0);
  const key = person.appearance?.normal ?? picture;
  const bounds = content.artwork.layout.heads[key] ?? { x: 0.28, y: 0.22, w: 0.42, h: 0.43 };
  const head = !pose ? bounds : body && pose.faceOffset ? {
    x: pose.faceOffset[0] / canvas.width,
    y: pose.faceOffset[1] / canvas.height,
    w: bitmap.width / canvas.width,
    h: bitmap.height / canvas.height
  } : bounds;
  const forehead = content.artwork.layout.moodBubble?.forehead?.[pose ? picture : key];
  if (!activeGift && !idleScene?.figures.get(person.id)?.exit) panel.append(faceMood(person, head, forehead));
  if (activeGift || dialogue || requestedTalk || pose) return;
  const x = rect.left + (bounds.x - 0.035) * rect.width;
  const y = rect.bottom - rect.height + (bounds.y - 0.08) * rect.height;
  if (!faceLine(person) && !faceSubmenu && openingAllows("pat", person.id) && content.interactions.pat) {
    const head2 = button("", () => interact(person.id, "pat"), "face-head");
    head2.setAttribute("aria-label", `摸摸${person.name}的頭`);
    head2.dataset.control = "pat-head";
    head2.style.left = `${x}px`;
    head2.style.top = `${y}px`;
    head2.style.width = `${(bounds.w + 0.07) * rect.width}px`;
    head2.style.height = `${(bounds.h + 0.08) * rect.height}px`;
    panel.append(head2);
  }
  if (expression?.action === "pat" && clock.time() < expression.until - 4100) {
    const burst = element("div", "face-pat-burst");
    burst.setAttribute("aria-hidden", "true");
    const center = x + (bounds.w + 0.07) * rect.width / 2;
    const headWidth = bounds.w * rect.width;
    burst.style.left = `${center}px`;
    burst.style.top = `${y + bounds.h * rect.height * 0.54}px`;
    const paths = [[-0.99, -106, 56], [0.99, -103, 54], [-0.79, -145, 45], [0.79, -142, 46], [-1.18, -81, 42]];
    for (const [index, [side, dy, size]] of paths.entries()) {
      const dx = Math.max(size - center, Math.min(width - center - size, side * headWidth));
      const heart = element("span", "face-pat-heart", "♥");
      heart.style.setProperty("--heart-x", `${dx}px`);
      heart.style.setProperty("--heart-y", `${dy}px`);
      heart.style.setProperty("--heart-size", `${size}px`);
      heart.style.setProperty("--heart-delay", `${index * 50}ms`);
      burst.append(heart);
    }
    panel.append(burst);
  }
}
function faceRosterPortraitSource(character) {
  return content.rosterPortraits?.[character.id]?.image;
}
function faceRosterAvatar(character) {
  const source = faceRosterPortraitSource(character);
  const bitmap = source && assets.get(source);
  const [x, y, width, height] = content.rosterPortraits?.[character.id]?.rect ?? [];
  if (!bitmap || !(x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= bitmap.width && y + height <= bitmap.height)) return avatar(character);
  const icon = element("span", "avatar-icon");
  icon.setAttribute("aria-hidden", "true");
  const canvas = document.createElement("canvas");
  const size = 144;
  const scale = (size - 8) / Math.hypot(width, height);
  const drawWidth = width * scale, drawHeight = height * scale;
  canvas.width = canvas.height = size;
  canvas.dataset.portraitSource = source;
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    bitmap,
    x,
    y,
    width,
    height,
    (size - drawWidth) / 2,
    (size - drawHeight) / 2,
    drawWidth,
    drawHeight
  );
  icon.append(canvas);
  return icon;
}
function faceRoster(roster, person) {
  const group = element("div", "face-roster-group");
  const heading = element("div", "face-roster-heading");
  const title = element("h2", "face-roster-title", "在場角色");
  const hint = element("span", "face-roster-scroll-hint", "左右滑動");
  hint.hidden = true;
  heading.append(title, hint);
  group.append(heading);
  const characters = element("div", "face-roster");
  characters.setAttribute("aria-label", "在場角色");
  if (!roster.length) characters.append(element("p", "face-empty", "現在沒有人在這裡。"));
  for (const character of roster) {
    const selectCharacter = button("", () => {
      if (person?.id !== character.id) select(character.id);
    }, "face-character");
    selectCharacter.dataset.control = `character-${character.id}`;
    selectCharacter.setAttribute("aria-pressed", String(person?.id === character.id));
    const name = element("span", "face-character-name", character.name);
    name.style.setProperty("--roster-name-length", String([...character.name].length));
    selectCharacter.append(faceRosterAvatar(character), name);
    const move = world.actorMove(character.id);
    if (move?.kind === "errand") {
      selectCharacter.title = `${move.description}中・${errandTimeLabel(move.remaining)}`;
      selectCharacter.append(element("small", "face-character-errand", "跑腿中"));
    }
    if (character.memberId && progress.pending(character.id)) selectCharacter.append(badge());
    characters.append(selectCharacter);
  }
  const scene = idleScene;
  const scrollLeft = scene.rosterScroll;
  characters.addEventListener("scroll", () => {
    scene.rosterScroll = characters.scrollLeft;
  });
  characters.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    if (characters.scrollWidth <= characters.clientWidth + 1) return;
    event.preventDefault();
    characters.scrollLeft += event.deltaY;
  }, { passive: false });
  requestAnimationFrame(() => {
    if (!characters.isConnected) return;
    if (scrollLeft) characters.scrollLeft = scrollLeft;
    hint.hidden = characters.scrollWidth <= characters.clientWidth + 1;
  });
  group.append(characters);
  return group;
}
function faceQuestions(person) {
  const actions = element("div", "face-actions face-questions");
  actions.setAttribute("aria-label", "問答");
  const entries = openingQuestions(person);
  if (!entries.length) actions.append(element("p", "face-empty", "對方看起來沒什麼想說的。"));
  for (const entry of entries) {
    const ask = button("", () => {
      if (!selectedCharacter(person.id)) return;
      progress.asked(person.id, openingQuestionAffection());
      queueSpeech({ id: person.id, action: "question", line: entry.answer.join("\n"), expression: entry.expression ?? "normal" });
      render();
      portrait.querySelector("[data-control=dismiss-face-line]")?.focus({ preventScroll: true });
    }, "face-action face-question");
    ask.dataset.control = `question-${entry.id}`;
    ask.dataset.question = entry.id;
    const icon = element("span", "face-action-icon", "？");
    icon.setAttribute("aria-hidden", "true");
    const info = element("span", "face-action-info");
    info.append(element("strong", "", entry.ask));
    ask.append(icon, info);
    actions.append(ask);
  }
  return actions;
}
function faceCommands(person, events, waiting, hasTasks) {
  const closed = openingLocked();
  if (closed && !openingAllows("agent", person.id) && !openingAllows("pat", person.id) && !openingAllows("outfit", person.id))
    return faceQuestions(person);
  const actions = element("div", "face-actions");
  if (closed) actions.classList.add("face-questions");
  const agent = !closed || openingAllows("agent", person.id);
  if (agent) faceTalkCommand(actions, person);
  for (const pack of Object.values(content.interactions).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    if (closed && !(pack.id === "pat" && openingAllows("pat", person.id))) continue;
    const browse = pack.id === "feed" || pack.id === "gift";
    const action = faceAction(pack.id, pack.name, () => browse ? openGift(pack.id) : interact(person.id, pack.id));
    action.dataset.action = pack.id;
    if (browse) action.dataset.browse = "true";
    actions.append(action);
  }
  if (agent) faceWorkCommands(actions, person);
  if (!closed || openingAllows("outfit", person.id)) faceWardrobeCommand(actions, person);
  if (closed) {
    actions.append(...faceQuestions(person).querySelectorAll(".face-question"));
    return actions;
  }
  const storyButton = faceAction(
    "story",
    "劇情",
    () => showFaceSubmenu("story"),
    events.length ? "" : waiting.length ? "查看劇情時段" : "目前無可看劇情"
  );
  storyButton.disabled = !events.length && !waiting.length;
  storyButton.classList.toggle("is-ready", events.length > 0);
  if (events.length) storyButton.append(element("span", "face-action-ready", "可觀看"));
  actions.append(storyButton);
  if (hasTasks) actions.append(faceAction("tasks", "小遊戲", () => showFaceSubmenu("tasks")));
  return actions;
}
const faceAgentUnable = (person) => !person.memberId || mutedStates.has(person.state) || !progress.canAct;
const faceAgentReason = (person) => !person.memberId ? "此角色沒有串接 Agent" : !progress.canAct ? "本時段行動已用完" : faceAgentUnable(person) ? "目前無法對話" : "";
function faceTalkCommand(actions, person) {
  const talk = faceAction("talk", "說話", () => beginFaceTalk(person, true), faceAgentReason(person));
  talk.disabled = faceAgentUnable(person);
  talk.setAttribute("aria-pressed", String(dialogue?.id === person.memberId && dialogue?.intent === "talk"));
  const move = world.actorMove(person.id);
  if (move?.kind === "errand") {
    const activity = element("p", "face-empty", `${move.description}中・${errandTimeLabel(move.remaining)}`);
    activity.dataset.activity = "errand";
    actions.append(activity);
  }
  actions.append(talk);
}
function faceWorkCommands(actions, person) {
  const work = faceAction(
    "work",
    "交代工作",
    () => beginFaceTalk(person, false),
    person.state === "working" ? "正在整理工作" : !person.memberId ? "此角色無法交代工作" : faceAgentReason(person) || "目前待命"
  );
  work.disabled = faceAgentUnable(person);
  actions.append(work);
  if (person.memberId && progress.pending(person.id)) {
    const report = faceAction("report", "收下回報", () => collectReport(person.id), person.state === "idle" ? "" : "待她有空");
    report.disabled = person.state !== "idle" || progress.broken(person.id);
    actions.append(report);
  }
}
function faceWardrobeCommand(actions, person) {
  const canChange = hasWardrobe(person);
  const change = faceAction("wardrobe", "換裝", () => openWardrobe(person.id), canChange ? "" : "只有一套造型");
  change.disabled = !canChange;
  if (!canChange) {
    const lock = element("span", "face-action-lock", "🔒");
    lock.setAttribute("aria-hidden", "true");
    change.append(lock);
  }
  actions.append(change);
}
function showFaceSubmenu(name) {
  faceSubmenu = name;
  render();
  portrait.querySelector("[data-control=activities-close]")?.focus({ preventScroll: true });
}
function faceActivities(events, waiting) {
  const list = element("div", "face-activity-list");
  for (const pack of events) {
    const row = button(pack.name, () => {
      if (story.open(pack.id)) faceSubmenu = null;
    });
    row.setAttribute("aria-label", `開始劇情：${pack.name}`);
    list.append(row);
  }
  if (!events.length) for (const message of new Set(waiting)) list.append(element("p", "face-empty", message));
  return list;
}
function faceTaskActivities() {
  const list = element("div", "face-activity-list");
  list.setAttribute("aria-label", "小遊戲");
  const here = world.place.locationId;
  const games = minigames.list();
  const isHere = (game) => !minigames.entryLocation(game) || minigames.entryLocation(game) === here;
  for (const pack of [...games.filter(isHere), ...games.filter((game) => !isHere(game))]) {
    const location = content.locations[minigames.entryLocation(pack)];
    const available = minigames.canStart(pack.id, false);
    const detail = isHere(pack) ? available ? "" : progress.canAct ? "尚未達到條件" : "本時段行動已用完" : `地點：${location.name}`;
    const row = button("", () => {
      faceSubmenu = null;
      if (!launchMinigame(pack.id)) showFaceSubmenu("tasks");
    });
    row.dataset.control = `location-game-${pack.id}`;
    row.disabled = !available;
    row.append(element("strong", "", minigames.label(pack)));
    if (detail) row.append(element("span", "face-task-detail", detail));
    list.append(row);
  }
  return list;
}
function giftCount(id, gift, person) {
  if (gift.kind === "gift") return bounded(progress.data.items[id]);
  return Math.max(0, content.interactions.feed.dailyLimit - progress.activityState(person.id, "feed").uses);
}
function giftPreference(gift, person) {
  if (gift.lovedBy?.includes(person.id)) return element("span", "face-favorite is-loved", "♥♥ 大喜歡");
  if (gift.likedBy.includes(person.id)) return element("span", "face-favorite", "★ 喜歡");
  return null;
}
function giftArtwork(gift, className) {
  const slot = element("span", className);
  slot.setAttribute("aria-hidden", "true");
  const bitmap = gift.image && assets.get(gift.image);
  if (bitmap) slot.append(photoCanvas(bitmap));
  return slot;
}
function filteredGifts(person, filter = activeGift.filter) {
  return Object.entries(content.world.gifts).filter(([, gift]) => {
    if (gift.kind !== activeGift.action) return false;
    if (filter === "all") return true;
    const loved = gift.lovedBy?.includes(person.id);
    return filter === "loved" ? loved : gift.likedBy.includes(person.id) && !loved;
  });
}
function buildGiftWindow(person) {
  const section = element("section", "face-gift");
  section.setAttribute("role", "dialog");
  section.setAttribute("aria-modal", "true");
  section.setAttribute("aria-labelledby", "face-gift-title");
  const title = element("h2", "", activeGift.action === "feed" ? "選擇點心" : "選擇禮物");
  title.id = "face-gift-title";
  const close = button("關閉", closeGift);
  close.dataset.control = "gift-close";
  const top = element("header", "face-gift-heading");
  const heads = element("div", "face-gift-title-row");
  heads.append(title, element("span", "face-gift-recipient", `送給 ${person.name}`));
  top.append(heads, close);
  const guide = element("div", "face-gift-guide");
  const filters = element("div", "face-gift-filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "依喜好篩選");
  for (const [id2, text] of [["all", "全部"], ["loved", "大喜歡"], ["liked", "喜歡"]]) {
    const filter = button(text, () => {
      if (activeGift.filter === id2) return;
      activeGift.filter = id2;
      const goods = filteredGifts(person);
      if (!goods.some(([giftId]) => giftId === activeGift.id)) activeGift.id = goods[0]?.[0];
      render();
      const grid2 = portrait.querySelector(".face-gift-grid");
      if (grid2) grid2.scrollTop = 0;
    });
    filter.dataset.control = `gift-filter-${id2}`;
    filter.setAttribute("aria-pressed", String(activeGift.filter === id2));
    filters.append(filter);
  }
  guide.append(filters);
  section.append(top, guide);
  const scroll = element("div", "face-gift-scroll");
  const grid = element("div", "face-gift-grid");
  grid.setAttribute("aria-label", "可捲動的禮物清單");
  grid.tabIndex = 0;
  const gifts = filteredGifts(person);
  for (const [id2, gift2] of gifts) {
    const card = button("", () => {
      activeGift.id = id2;
      render();
    }, "face-gift-card");
    card.dataset.control = `gift-${id2}`;
    card.setAttribute("aria-pressed", String(activeGift.id === id2));
    const icon = giftArtwork(gift2, "face-gift-icon");
    const name = element("strong", "face-gift-name", quests.itemLabel(id2));
    name.title = quests.itemLabel(id2);
    card.append(
      icon,
      name,
      element("span", "face-gift-count", `× ${giftCount(id2, gift2, person)}`)
    );
    const preference = giftPreference(gift2, person);
    if (preference) card.append(preference);
    grid.append(card);
  }
  if (!gifts.length) grid.append(element("p", "face-gift-empty", "這個分類目前沒有禮物。"));
  const fade = () => scroll.classList.toggle("has-more", grid.scrollTop + grid.clientHeight < grid.scrollHeight - 2);
  grid.addEventListener("scroll", fade);
  requestAnimationFrame(fade);
  scroll.append(grid);
  section.append(scroll);
  const id = activeGift.id;
  const gift = content.world.gifts[id];
  const detail = element("div", "face-gift-detail");
  if (gift) {
    const summary = element("div", "face-gift-selected");
    summary.append(element("strong", "", `${gift.kind === "feed" ? "今日持有" : "持有"} ${giftCount(id, gift, person)} 份`));
    const topLine = element("div", "face-gift-detail-top");
    topLine.append(element("h3", "", quests.itemLabel(id)));
    const preference = giftPreference(gift, person);
    if (preference) topLine.append(preference);
    detail.append(
      summary,
      giftArtwork(gift, "face-gift-large"),
      topLine,
      element("p", "face-gift-description", gift.description)
    );
    const sources = gift.kind === "feed" ? ["每日點心供應"] : [
      ...Object.values(content.quests).filter(({ rewards }) => rewards.some((reward) => reward.itemId === id)).map((quest) => `任務「${quest.name}」`),
      ...minigames.list().filter(({ rewards }) => rewards.some((reward) => reward.itemId === id)).map((pack) => content.locations[pack.entryLocationId]?.name ?? minigames.label(pack, false))
    ];
    const source = element("p", "face-gift-source");
    source.append(
      element("strong", "face-gift-source-label", "取得地點"),
      element("span", "", [...new Set(sources)].join("、") || "目前沒有供應")
    );
    detail.append(source);
    const send = button("贈送", () => interact(person.id, activeGift.action, id), "face-gift-send");
    send.dataset.control = "gift-send";
    detail.append(send, element("p", "face-gift-error"));
    section.append(detail);
  }
  section.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeGift();
    }
    if (event.key !== "Tab") return;
    const controls = [...section.querySelectorAll('button:enabled, [tabindex="0"]')];
    const first = controls[0];
    const last = controls.at(-1);
    if (document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  });
  return section;
}
function buildFaceLocation(person, roster, events, waiting, picture, expression, pose, background, idleCharacters) {
  const panel = element("section", "face-location");
  panel.setAttribute("aria-label", "地點互動");
  panel.dataset.character = person?.id ?? "";
  panel.dataset.costume = person?.appearance?.outfit ?? person?.appearance?.kind ?? "";
  const room = content.locations[world.place.locationId];
  faceIdleArt(panel, room, idleCharacters, person?.id, background);
  const line = faceLine(person);
  const chatting = Boolean(dialogue || requestedTalk);
  const speaking = !activeGift && (chatting || Boolean(line));
  const side = element("aside", "face-commands");
  const rosterHeight = speaking ? Math.min(idleScene.rosterHeight, idleScene.rosterDialogueRoom) : idleScene.rosterHeight;
  side.style.setProperty("--face-roster-height", `${rosterHeight}px`);
  side.style.setProperty("--face-roster-width", `${idleScene.rosterWidth}px`);
  const faceColumn = Math.min(stage.clientWidth * 0.29, 260, idleScene.rosterWidth);
  side.style.setProperty("--face-column-width", `${faceColumn}px`);
  if (person && idleCharacters.some((character) => character.id !== person.id)) {
    const artWidth = Math.min(stage.clientWidth, stage.clientHeight * 16 / 9);
    const left = Math.min(...idleCharacters.filter((character) => character.id !== person.id).map((character) => character.station.placement.left));
    const sidebarLeft2 = Math.max(12, Math.min(48, innerWidth * 0.03));
    const width = (stage.clientWidth - artWidth) / 2 + artWidth * left - sidebarLeft2 - 6;
    side.style.setProperty("--face-action-width", `${Math.max(136, width)}px`);
  }
  const rosterGroup = faceRoster(roster, person);
  rosterGroup.inert = Boolean(activeGift);
  side.append(rosterGroup);
  const hasTasks = minigames.hasEntryAt(world.place.locationId);
  if (person && !speaking && !activeGift && !faceSubmenu) {
    side.append(faceCommands(person, events, waiting, hasTasks));
  }
  if (faceSubmenu && !speaking && !activeGift) {
    const opener = faceSubmenu === "tasks" ? person ? "tasks" : "location-tasks" : person ? "story" : "location-activities";
    const list = faceSubmenu === "tasks" ? faceTaskActivities() : faceActivities(events, waiting);
    const close = button("返回", () => {
      faceSubmenu = null;
      render();
      portrait.querySelector(`[data-control="${opener}"]`)?.focus({ preventScroll: true });
    });
    close.dataset.control = "activities-close";
    list.prepend(close);
    side.append(list);
  }
  side.classList.toggle("is-roster-only", side.children.length === 1);
  if (!speaking || rosterHeight >= faceRosterOneRow) panel.append(side);
  if (!person && !faceSubmenu && !openingLocked()) {
    const shortcuts = element("div", "face-location-activities");
    if (events.length || waiting.length) {
      const stories = button("地點活動", () => showFaceSubmenu("story"));
      stories.dataset.control = "location-activities";
      shortcuts.append(stories);
    }
    if (hasTasks) {
      const tasks = button("小遊戲", () => showFaceSubmenu("tasks"));
      tasks.dataset.control = "location-tasks";
      shortcuts.append(tasks);
    }
    for (const gateway of Object.values(content.gateways)) {
      if (gateway.from.worldId !== world.place.worldId || gateway.from.locationId !== world.place.locationId) continue;
      const available = portalAvailable(gateway);
      if (!available && gateway.unavailable === "hidden") continue;
      const entry = button(
        available ? gateway.name : `${gateway.name}・尚未開放`,
        () => available ? void enterPortal(gateway) : announce(gateway.lockedLabel ?? "入口條件尚未達成。")
      );
      entry.dataset.control = `gateway-${gateway.id}`;
      if (!available && gateway.lockedLabel) entry.title = gateway.lockedLabel;
      shortcuts.append(entry);
    }
    if (shortcuts.childElementCount) panel.append(shortcuts);
  }
  if (person && speaking) {
    if (chatting) panel.append(element("div", "face-dialogue-backdrop"));
    else {
      const dismiss = button("", () => dismissFaceLine(person), "face-dismiss-line");
      dismiss.setAttribute("aria-label", "收起對話");
      dismiss.setAttribute("aria-describedby", "face-visible-line");
      dismiss.dataset.control = "dismiss-face-line";
      panel.append(dismiss);
    }
  }
  const figures = element("div", "face-portrait-stations");
  const focused = element("div", "face-portrait-station");
  focused.dataset.station = "location";
  const companion = element("div", "face-portrait-station");
  companion.dataset.station = "companion";
  companion.hidden = true;
  figures.append(companion, focused);
  panel.append(figures);
  if (person) drawFacePortrait(focused, person, picture, expression, pose);
  else faceArtwork = null;
  const sidebarLeft = Math.max(12, Math.min(48, innerWidth * 0.03));
  side.style.setProperty("--face-strip-width", `${Math.max(faceColumn, stage.clientWidth - sidebarLeft * 2)}px`);
  if (person && speaking) {
    const conversation = element("section", chatting ? "face-dialogue" : "face-dialogue face-single-line");
    const heading = element("header", "face-identity");
    heading.append(element("h2", "face-nameplate", person.name), ...openingAllows("affection", person.id) ? [makeAffectionWidget(person)] : []);
    conversation.append(heading);
    const dock = element("div", "face-talk-dock");
    if (!chatting) {
      const words = element("p", "face-line", line.line);
      words.id = "face-visible-line";
      words.setAttribute("aria-live", "polite");
      dock.append(words);
    }
    conversation.append(dock);
    panel.append(conversation);
  }
  if (person && activeGift) panel.append(buildGiftWindow(person));
  return panel;
}
