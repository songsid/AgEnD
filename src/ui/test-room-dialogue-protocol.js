import * as features from "./test-room-features.js";
// The uploaded scene chooses a position and bounded presentation data. Only the dashboard owns chat and its input.
const TOKEN = /^[a-z0-9_-]{1,64}$/i;
const FILE = /^(?:[a-z0-9][a-z0-9-]*\/){0,3}[a-z0-9][a-z0-9-]*\.(?:png|webp)$/;
const fields = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));
const text = (value, max) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, max) : "";

// Keep the scene out of arbitrary CSS, including URLs, functions and external fonts.
function faceColor(value, translucent = true) {
  if (typeof value !== "string") return false;
  if (/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(value)) return true;
  // Alpha must be at least 0x40 (short hex repeats the nibble). Keep body text opaque.
  return translucent && /^#(?:[a-f0-9]{3}[4-9a-f]|[a-f0-9]{6}[4-9a-f][a-f0-9])$/i.test(value);
}

function faceStyle(style) {
  const colors = ["color", "background", "edge", "primary", "hover", "marker", "historyBackground"];
  const ranges = { maxSize: [12, 40], radius: [0, 24], inputInset: [0, .5], leading: [1.2, 2], edgeWidth: [0, 3] };
  if (!fields(style, [...colors, ...Object.keys(ranges), "fontFile", "font", "disabled"])) return null;
  for (const [key, value] of Object.entries(style)) {
    if (colors.includes(key)) {
      if (!faceColor(value, key !== "color")) return null;
    } else if (key === "disabled") {
      if (!fields(value, ["background", "color"]) || !Object.keys(value).length ||
          !Object.values(value).every(v => faceColor(v))) return null;
    } else if (key === "fontFile") {
      if (!features.sceneFontName?.(value)) return null;
    } else if (key === "font") {
      if (!["serif", "sans-serif", "monospace", "system-ui", "cursive"].includes(value)) return null;
    } else {
      const [min, max] = ranges[key];
      if (!Number.isFinite(value) || value < min || value > max) return null;
    }
  }
  return style.disabled ? { ...style, disabled: { ...style.disabled } } : { ...style };
}

export function parseDialogueDock(value, features) {
  if (!value || typeof value !== "object") return null;
  const { mode, left, top, width, height } = value;
  if (![left, top, width, height].every(Number.isFinite) || left < 0 || top < 0 || width <= 0 || height <= 0 ||
      left + width > 1.001 || top + height > 1.001) return null;
  const rectangle = { mode, left, top, width, height };
  const rectKeys = ["mode", "left", "top", "width", "height"];
  if (mode === "face") {
    if (features.talkDock !== true || !fields(value, [...rectKeys, "style"]) || left < .015 || top < .50 ||
        width < .26 || width > .70 || height < .10 || height > .48) return null;
    if (value.style === undefined) return rectangle;
    const style = faceStyle(value.style);
    return style ? { ...rectangle, style } : null;
  }
  if (mode !== "phone" || features.talkPhone !== true || !fields(value, [...rectKeys, "speaker", "avatar", "card", "report", "canWrite"]) ||
      left < .015 || top < .02 || width < .24 || width > .83 || height < .25) return null;
  const { card: rawCard, avatar: rawAvatar, report: rawReport } = value;
  // Older scenes send a display string as reply. Keep it as presentation, without interpreting its language.
  const card = fields(rawCard, ["key", "kind", "title", "lines", "appointment", "accept", "reply", "canDefer", "bond", "finished", "notice"]) &&
    typeof rawCard.key === "string" && TOKEN.test(rawCard.key) &&
    typeof rawCard.kind === "string" && TOKEN.test(rawCard.kind) ? {
      key: rawCard.key,
      lines: Array.isArray(rawCard.lines) ? rawCard.lines.slice(0, 12).map(line => text(line, 400)).filter(Boolean) : [],
      appointment: text(rawCard.appointment, 150), accept: rawCard.accept === true,
      reply: rawCard.reply === "accept" || rawCard.reply === "later" ? rawCard.reply : null,
      replyText: rawCard.reply === "accept" || rawCard.reply === "later" ? "" : text(rawCard.reply, 64),
      canDefer: typeof rawCard.canDefer === "boolean" ? rawCard.canDefer :
        ["task", "invitation"].includes(rawCard.kind) && Object.hasOwn(rawCard, "reply"),
      bond: text(rawCard.bond, 96), finished: rawCard.finished === true, notice: text(rawCard.notice, 100),
    } : null;
  const report = fields(rawReport, ["key", "ref", "pending", "unread"]) && typeof rawReport.key === "string" &&
    /^work-\d{1,16}$/.test(rawReport.key) ? {
      key: rawReport.key, ref: typeof rawReport.ref === "string" && /^[\w.:-]{1,180}$/.test(rawReport.ref) ? rawReport.ref : "",
      pending: rawReport.pending === true,
    } : null;
  const avatar = fields(rawAvatar, ["name", "x", "y", "width", "height", "atlasWidth", "atlasHeight"]) &&
    typeof rawAvatar.name === "string" && rawAvatar.name.length <= 100 && FILE.test(rawAvatar.name) &&
    ["x", "y", "width", "height", "atlasWidth", "atlasHeight"].every(k => Number.isSafeInteger(rawAvatar[k])) &&
    rawAvatar.x >= 0 && rawAvatar.y >= 0 && rawAvatar.width > 0 && rawAvatar.height > 0 &&
    rawAvatar.x + rawAvatar.width <= rawAvatar.atlasWidth && rawAvatar.y + rawAvatar.height <= rawAvatar.atlasHeight &&
    rawAvatar.atlasWidth <= 8192 && rawAvatar.atlasHeight <= 8192 ? { ...rawAvatar } : null;
  return { ...rectangle, canWrite: value.canWrite === true, card, report, avatar, speaker: text(value.speaker, 32) };
}

export function phoneActionAllowed(dock, action, key) {
  if (dock?.mode !== "phone" || typeof key !== "string" || !TOKEN.test(key)) return false;
  if (action === "collect-report") return dock.report?.key === key && dock.report.pending;
  const card = dock.card;
  if (!card || card.key !== key) return false;
  if (action === "accept") return card.accept;
  if (action === "later") return card.accept && card.canDefer;
  return action === "story" && Boolean(card.bond) && !card.finished;
}
