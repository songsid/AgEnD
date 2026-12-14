// Scene settings are chosen by the owner. A scene cannot opt into a feature in its upload or over the port.
export const MAX_SCENE_STATE_BYTES = 32 * 1024;
export const MAX_SCENE_SAVE_BYTES = 1024 * 1024;

export const SCENE_FEATURE_KEYS = Object.freeze([
  "startupContext", "startupSave", "memberUpdates", "visibilityUpdates",
  "talkOpenId", "assetBytes", "actionMessage", "agentSave", "actionReceipt", "liveActionState", "actionCancel", "arrayParams", "expandedEnums", "objectState", "durationParam", "sceneEvents", "multiPack", "assetCatalog",
  "talkDock", "talkPhone", "talkAnchor", "talkClose", "dialoguePhases", "talkResult", "talkPhoneActions", "talkCharacter",
]);

/** Return a checked partial update. Omitted keys leave the other settings alone. */
export function parseSceneFeaturePatch(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.some(([key, flag]) => !SCENE_FEATURE_KEYS.includes(key) || typeof flag !== "boolean")) return null;
  return Object.fromEntries(entries);
}

/** Persist only enabled features; old records and absent flags both mean off. */
export function enabledSceneFeatures(previous, patch = {}) {
  return Object.fromEntries(SCENE_FEATURE_KEYS
    .filter(key => (Object.hasOwn(patch, key) ? patch[key] : previous?.[key]) === true)
    .map(key => [key, true]));
}

/** Enhanced dialogue tracks an active room contact. The remaining switches only affect its controls or protocol. */
export function hasEnhancedDialogue(features) {
  return features?.talkDock === true || features?.talkPhone === true ||
    features?.dialoguePhases === true || features?.talkResult === true;
}

export const SCENE_FONT_BYTES = 2 * 1024 * 1024;
export function sceneFontName(name) {
  return typeof name === "string" && name.length <= 200 &&
    /^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/){0,3}[a-zA-Z0-9][a-zA-Z0-9_-]*\.woff2$/.test(name);
}
