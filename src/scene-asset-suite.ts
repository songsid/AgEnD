import { sceneFontName } from "./ui/test-room-features.js";
import { configuredPackCount, skinFileNameOk, SKIN_LIMITS } from "./web-office-skins.js";

export function sceneLibraryPackLimit(value?: string): number {
  return configuredPackCount(value, 200, 1);
}
export const SCENE_LIBRARY_PACKS = sceneLibraryPackLimit(process.env.AGEND_SCENE_LIBRARY_PACK_LIMIT);
export const PACK_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const PACK_DIGEST = /^[a-f0-9]{32}$/;
const MARKER = /^meta\/build-[a-f0-9]{16}\.png$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export type SceneAssetMember = { id: string; sha: string; versionTag: string; files: string[]; label: string };
export type SceneAssetSuite = { catalog: boolean; shared: SceneAssetMember; byName: Map<string, SceneAssetMember> };

/** The asset declaration inside an uploaded HTML document. It can only name files and pinned versions. */
export function sceneAssetSuite(html: string, catalogEnabled: boolean, multiPackEnabled: boolean): SceneAssetSuite | null | undefined {
  if (!catalogEnabled && !multiPackEnabled) return undefined;
  const embedded = /<script id="content" type="application\/json">([^]*?)<\/script>/.exec(html)?.[1];
  if (!embedded) return undefined;
  let content: unknown;
  try { content = JSON.parse(embedded); } catch { return null; }
  if (!object(content) || !object(content.artwork) || content.artwork.packageSet === undefined) return undefined;
  const artwork = content.artwork;
  const set = artwork.packageSet;
  if (!object(set) || (set.version !== undefined && set.version !== 1 && set.version !== 2)) return null;
  const catalog = set.version === 2;
  if (catalog ? !catalogEnabled : !multiPackEnabled) return null;
  if (!Array.isArray(set.members) || typeof set.legacyId !== "string" || !PACK_ID.test(set.legacyId) ||
      artwork.packId !== `${set.legacyId}-common`) return null;
  const battle = artwork.battleSet;
  const legacyId = set.legacyId;
  if (battle !== undefined && (!object(battle) || !Array.isArray(battle.members))) return null;
  const battleMembers: unknown[] = object(battle) && Array.isArray(battle.members) ? battle.members : [];
  const max = catalog ? SCENE_LIBRARY_PACKS : SKIN_LIMITS.packs;
  if (!set.members.length || set.members.length + battleMembers.length > max) return null;

  const ids = new Set<string>();
  const byName = new Map<string, SceneAssetMember>();
  const add = (part: unknown, supplemental: boolean): boolean => {
    if (!object(part) || typeof part.id !== "string" || !PACK_ID.test(part.id) ||
        !part.id.startsWith(`${legacyId}-`) || ids.has(part.id) ||
        typeof part.sha !== "string" || !PACK_DIGEST.test(part.sha) ||
        typeof part.versionTag !== "string" || !MARKER.test(part.versionTag) ||
        !Array.isArray(part.files) || part.files.length > SKIN_LIMITS.files || !part.files.includes(part.versionTag)) return false;
    const shared = part.id === artwork.packId;
    const key = part.id.slice(legacyId.length + 1);
    const kind = /^(char|region)-([a-z][a-z0-9-]{0,23})$/.exec(key);
    const scope = part.scope;
    if (supplemental ? typeof scope !== "string" || !/^[a-z][a-z0-9-]{0,23}$/.test(scope) || key !== `battle-${scope}`
      : !shared && (!kind || (kind[1] === "region" && !catalog))) return false;
    const fallback = shared ? "Shared assets" : part.id;
    const label = typeof part.label === "string" && part.label.trim().length ? part.label.slice(0, 50) : fallback;
    const member = { id: part.id, sha: part.sha, versionTag: part.versionTag, files: part.files as string[], label };
    for (const name of member.files) {
      if (typeof name !== "string" || (!skinFileNameOk(name) && !(catalog && sceneFontName(name))) || byName.has(name)) return false;
      if (name !== member.versionTag && (name.startsWith("meta/") ||
          (supplemental && !name.startsWith(`battle/${scope}/`)) ||
          (kind?.[1] === "char" && !name.startsWith(`chars/${kind[2]}/`)) ||
          (shared && name.startsWith("chars/")))) return false;
      byName.set(name, member);
    }
    ids.add(member.id);
    return true;
  };
  if (!set.members.every(part => add(part, false))) return null;
  const shared = typeof artwork.versionTag === "string" ? byName.get(artwork.versionTag) : undefined;
  if (!shared || shared.id !== artwork.packId || shared.versionTag !== artwork.versionTag ||
      typeof artwork.atlas !== "string" || !skinFileNameOk(artwork.atlas) || !shared.files.includes(artwork.atlas) ||
      !Array.isArray(artwork.files) || artwork.files.length !== byName.size ||
      new Set(artwork.files).size !== byName.size || !artwork.files.every(name => byName.has(name))) return null;
  if (!battleMembers.every(part => add(part, true))) return null;
  return { catalog, shared, byName };
}
