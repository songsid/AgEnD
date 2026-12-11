// Game scene runtime: portrait layout.
const maxPortraitHeight = 720;
const storyPanelShare = 0.24;
export const storyPortraitSlots = ["back-1", "back-2", "back-3", "front-1", "front-2", "front-3", "front-4", "front-5"];
export function fitPortraitScale(width, height, maxWidth) {
  return Math.min(height / maxPortraitHeight, width / maxWidth);
}
export function largestPortraitWidth(content, images) {
  let width = 557;
  for (const person of Object.values(content.characters)) {
    for (const outfit of Object.values(person.outfits ?? {})) {
      for (const name of Object.values(outfit.expressions)) width = Math.max(width, images.get(name).width);
    }
  }
  return width;
}
export function storyPortraitSlot(slot, count) {
  if (slot === "left") return count < 3 ? "front-2" : "front-1";
  if (slot === "right") return count < 3 ? "front-4" : "front-5";
  return slot === "center" ? "front-3" : slot;
}
export function storyDialogueRect(width, height) {
  const mobile = width <= 620;
  const margin = mobile ? 7.2 : width * 0.05;
  return { left: margin, right: width - margin, top: height * (1 - storyPanelShare), bottom: height };
}
export function portraitLayout(width, height, layout, count, maxWidth) {
  if (layout === "location" || layout === "interaction") {
    const left = width * 0.42;
    const right = width * 0.98;
    const span = right - left;
    const two = count > 1;
    const scale2 = fitPortraitScale(Math.max(0, span / (two ? 2 : 1)), height * 0.96, maxWidth);
    return {
      stations: two ? {
        location: { center: left + span * 0.25, scale: scale2 },
        companion: { center: left + span * 0.75, scale: scale2 }
      } : {
        location: { center: left + span * 0.5, scale: scale2 }
      },
      reserved: [
        { left: 0, right: left, top: 0, bottom: height },
        { left: right, right: width, top: 0, bottom: height }
      ]
    };
  }
  const mobile = width <= 620;
  const front = count > 3 ? [0.13, 0.31, 0.5, 0.69, 0.87] : mobile ? [0.24, 0.29, 0.5, 0.71, 0.76] : [0.257, 0.29, 0.5, 0.71, 0.743];
  const back = count > 3 ? [0.21, 0.4, 0.79] : [0.23, 0.43, 0.77];
  const xPositions = [...back, ...front];
  const widthShare = count > 3 ? 0.28 : (mobile ? [0.96, 0.57, 0.52] : [0.94, 0.52, 0.514])[Math.max(1, count) - 1];
  const reading = storyDialogueRect(width, height);
  const edge = Math.min(...front, ...front.map((x) => 1 - x));
  const maxArtHeight = height * (count > 3 ? 0.52 : count === 3 ? 0.79 : 0.88);
  const scale = fitPortraitScale(width * Math.min(widthShare, edge * 2), maxArtHeight, maxWidth);
  const rearBaseline = Math.max(height * 0.55, maxPortraitHeight * scale + height * 0.035);
  const frontBaseline = count > 3 ? height * 0.86 : height;
  const stations = Object.fromEntries(storyPortraitSlots.map((slot, index) => {
    const rear = index < back.length;
    return [slot, {
      center: xPositions[index] * width,
      scale,
      bottom: rear ? rearBaseline : frontBaseline,
      fadeBottom: rear
    }];
  }));
  return { stations, reserved: [reading] };
}
export function portraitRectangle(width, height, sourceWidth, sourceHeight, station, offsetY = 0, dialogue = null) {
  const { center, scale } = station;
  const artWidth = sourceWidth * scale;
  const left = Math.min(width - artWidth, Math.max(0, center - artWidth / 2));
  const baseline = station.bottom ?? height;
  const shiftedBottom = baseline - offsetY * scale;
  const fadeHeight = Math.min(sourceHeight * 0.16, 80) * scale;
  const hiddenCut = dialogue && shiftedBottom - fadeHeight >= dialogue.top && shiftedBottom <= dialogue.bottom && left >= dialogue.left && left + artWidth <= dialogue.right;
  const offsetAllowed = offsetY <= 0 || station.fadeBottom || Boolean(hiddenCut);
  const bottom = offsetAllowed ? shiftedBottom : baseline;
  return {
    left,
    width: artWidth,
    height: sourceHeight * scale,
    bottom,
    offsetAllowed,
    fadeHeight: offsetY > 0 && offsetAllowed && !station.fadeBottom ? fadeHeight : 0
  };
}
