export type SceneFeature = "startupContext" | "startupSave" | "memberUpdates" | "visibilityUpdates"
  | "talkOpenId" | "assetBytes" | "actionMessage";
export type SceneFeatures = Partial<Record<SceneFeature, boolean>>;
export const SCENE_FEATURE_KEYS: readonly SceneFeature[];
export function parseSceneFeaturePatch(value: unknown): SceneFeatures | null;
export function enabledSceneFeatures(previous?: SceneFeatures | null, patch?: SceneFeatures): SceneFeatures;
