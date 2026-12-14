export type SceneFeature = "startupContext" | "startupSave" | "memberUpdates" | "visibilityUpdates"
  | "talkOpenId" | "assetBytes" | "actionMessage" | "agentSave" | "actionReceipt" | "liveActionState" | "actionCancel" | "arrayParams" | "expandedEnums" | "objectState" | "durationParam" | "sceneEvents" | "multiPack" | "assetCatalog"
  | "talkDock" | "talkPhone" | "talkAnchor" | "talkClose" | "dialoguePhases" | "talkResult" | "talkPhoneActions" | "talkCharacter";
export type SceneFeatures = Partial<Record<SceneFeature, boolean>>;
export const MAX_SCENE_STATE_BYTES: number;
export const MAX_SCENE_SAVE_BYTES: number;
export const SCENE_FEATURE_KEYS: readonly SceneFeature[];
export function parseSceneFeaturePatch(value: unknown): SceneFeatures | null;
export function enabledSceneFeatures(previous?: SceneFeatures | null, patch?: SceneFeatures): SceneFeatures;
export function hasEnhancedDialogue(features?: SceneFeatures | null): boolean;
export const SCENE_FONT_BYTES: number;
export function sceneFontName(name: unknown): name is string;
