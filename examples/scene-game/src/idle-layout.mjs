// Game scene runtime: idle layout.
export const idleFallbackHeightCm = 160;
export function projectIdleCharacter(room, slot, sprite, heightCm, referenceCm) {
  const [[farY, farHeight], [nearY, nearHeight]] = room.reference;
  const [x, y] = slot.feet;
  const part = Math.max(0, Math.min(1, (y - farY) / (nearY - farY)));
  const referenceHeight = farHeight + (nearHeight - farHeight) * part;
  const height = referenceHeight * (heightCm ?? idleFallbackHeightCm) * sprite.poseRatio / (referenceCm * (sprite.feet[1] - sprite.crown));
  const width = height * sprite.width / sprite.height * 9 / 16;
  const left = x - width * sprite.feet[0];
  const top = y - height * sprite.feet[1];
  const [l, t, r, b] = sprite.bounds;
  const headHalf = Math.min(width / 2, height * (sprite.chin - sprite.crown) * 0.43 * 9 / 16);
  const headX = left + width * sprite.headX;
  return {
    left,
    top,
    width,
    height,
    x,
    y,
    depth: slot.drawDepth ?? y,
    body: [
      left + width * l / sprite.width,
      top + height * t / sprite.height,
      left + width * r / sprite.width,
      top + height * b / sprite.height
    ],
    head: [headX - headHalf, top + height * sprite.crown, headX + headHalf, top + height * sprite.chin]
  };
}
function overlap(a, b) {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const area = Math.max(Number.EPSILON, (a[2] - a[0]) * (a[3] - a[1]));
  return width * height / area;
}
function sameSilhouetteDepth(a, b) {
  const [behind, front] = a.y < b.y ? [a, b] : [b, a];
  return overlap(behind.head, front.body) * 7 + overlap(behind.body, front.body) * 0.9;
}
export function pointInIdlePolygon(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[j];
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}
function furnitureRisk(placement, occluders) {
  const [left, top, right, bottom] = placement.head;
  return occluders.some(({ depth, outline }) => depth >= (placement.depth ?? placement.y) && [left, (left + right) / 2, right].some((x) => [top, (top + bottom) / 2, bottom].some((y) => pointInIdlePolygon(x, y, outline))));
}
const portraitIdleProfile = {
  width: 557,
  height: 720,
  feet: [0.5, 1],
  crown: 0.02,
  chin: 0.43,
  headX: 0.5,
  pose: "stand",
  poseRatio: 0.62,
  bounds: [0, 0, 557, 720]
};
function fitIdleProjection(projected) {
  const { x, y, left, top, width, height, body, head } = projected;
  const scale = Math.min(
    1,
    x / Math.max(1e-3, x - body[0]),
    y / Math.max(1e-3, y - body[1]),
    (1 - x) / Math.max(1e-3, body[2] - x),
    (1 - y) / Math.max(1e-3, body[3] - y)
  );
  const box = (bounds, amount) => bounds.map((value, i) => (i % 2 ? y : x) + (value - (i % 2 ? y : x)) * amount);
  return {
    ...projected,
    left: x + (left - x) * scale,
    top: y + (top - y) * scale,
    width: width * scale,
    height: height * scale,
    body: box(body, scale),
    head: box(head, scale),
    scale
  };
}
export function assignIdleCharacters(room, characters, previous, sprites, heights, occluders, referenceCm, crop = [0, 0]) {
  const roster = new Map(characters.map((character) => [character.id, character]));
  const used = /* @__PURE__ */ new Set();
  const chosen = /* @__PURE__ */ new Map();
  const reservedArea = room.rosterClearance;
  const profile = (character) => sprites[character.idleImage] ?? (reservedArea ? portraitIdleProfile : null);
  const place = (character, slot) => {
    const sprite = profile(character);
    const projected = projectIdleCharacter(room, slot, sprite, heights[character.id]?.heightCm, referenceCm);
    const placement = reservedArea ? fitIdleProjection(projected) : projected;
    return { ...placement, feet: sprite.feet };
  };
  const rosterRisk = (placement) => reservedArea ? overlap(placement.body, reservedArea) : 0;
  function fits(placement) {
    const [left, top, right, bottom] = placement.body;
    const [cropX, cropY] = crop;
    return left >= Math.max(8e-3, cropX) && top >= Math.max(0.045, cropY) && right <= 1 - Math.max(8e-3, cropX) && bottom <= 1 - Math.max(0.01, cropY);
  }
  for (const [id, { slot }] of previous) {
    const character = roster.get(id);
    if (!character || !profile(character)) continue;
    const placement = place(character, slot);
    if (!fits(placement) || rosterRisk(placement) > 0) continue;
    used.add(slot.id);
    chosen.set(id, { slot, placement });
  }
  const waiting = characters.filter((character) => profile(character) && !chosen.has(character.id));
  waiting.sort((a, b) => Number(Boolean(room.preferred[b.id])) - Number(Boolean(room.preferred[a.id])) || a.id.localeCompare(b.id));
  for (const character of waiting) {
    const sprite = profile(character);
    const preferred = room.preferred[character.id];
    const candidates = room.slots.flatMap((slot, index) => {
      if (used.has(slot.id) || slot.allowedCharacters && !slot.allowedCharacters.includes(character.id) || slot.pose !== sprite.pose && !(sprite.pose === "wheel" && slot.pose === "stand")) return [];
      const placement = place(character, slot);
      if (!fits(placement) || furnitureRisk(placement, occluders)) return [];
      const risk = [...chosen.values()].reduce((sum, other) => sum + sameSilhouetteDepth(placement, other.placement), 0);
      const duplicateDepth = [...chosen.values()].filter((other) => other.slot.depth === slot.depth).length;
      const reserved = slot.id !== preferred && Object.entries(room.preferred).some(([id, point]) => point === slot.id && roster.has(id));
      return [{ slot, placement, risk, rosterRisk: rosterRisk(placement), score: risk + duplicateDepth * 0.15 + index * 6e-3 + (1 - (placement.scale ?? 1)) * 3 + (reserved ? 3 : 0) - (slot.id === preferred ? 10 : 0) }];
    });
    candidates.sort((a, b) => a.rosterRisk - b.rosterRisk || a.score - b.score);
    const adequate = candidates.find(({ slot, risk, rosterRisk: rosterRisk2 }) => !rosterRisk2 && (slot.id === preferred || risk < 1.7));
    const best = adequate ?? (reservedArea && candidates[0]) ?? (reservedArea && room.slots.filter((slot) => !used.has(slot.id)).map((slot) => ({ slot, placement: place(character, slot) })).sort((a, b) => rosterRisk(a.placement) - rosterRisk(b.placement) || b.placement.scale - a.placement.scale)[0]);
    if (!best) continue;
    used.add(best.slot.id);
    chosen.set(character.id, best);
  }
  return chosen;
}
