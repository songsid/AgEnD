// Game scene runtime: operations rules.
export function operationsCharacter(data, id) {
  return data.battle?.characters?.[id] ?? {};
}
export function updateOperationsCharacter(data, id, fields) {
  const battle = data.battle ?? {};
  data.battle = { ...battle, characters: {
    ...battle.characters,
    [id]: { ...operationsCharacter(data, id), ...fields }
  } };
}
export function operationsShard(data, id, amount) {
  const character = operationsCharacter(data, id);
  updateOperationsCharacter(data, id, { shards: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, safeCount(character.shards) + amount)) });
}
function safeCount(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
export function operationsStars(balance, character) {
  return Math.min(balance.operations.starLevels.length, Math.max(1, safeCount(character.stars)));
}
export function operationsSkillLevel(balance, character, kind) {
  return Math.min(operationsSkillCap(balance, character, kind), Math.max(1, safeCount(character.skillRanks?.[kind])));
}
export function operationsSkillCap(balance, character, kind) {
  return Math.min(balance.operations.growthSkills[kind].max, operationsStars(balance, character));
}
export function operationsSkillBonus(balance, kind, rank) {
  const spec = balance.operations.growthSkills[kind];
  return (rank - 1) / (spec.max - 1) * spec.maximumBonus;
}
export function operationsUpgradeStar(balance, data, id, stars) {
  const character = operationsCharacter(data, id);
  const next = balance.operations.starLevels[stars];
  const currency = balance.starShards.exchange.currency;
  const credits = safeCount(data.items?.[currency]);
  const shards = safeCount(character.shards);
  if (!next || operationsStars(balance, character) !== stars || shards < next.cost || credits < next.credits) return false;
  data.items = { ...data.items, [currency]: credits - next.credits };
  updateOperationsCharacter(data, id, { stars: stars + 1, shards: shards - next.cost });
  return true;
}
export function operationsTrainSkill(balance, data, id, kind, rank) {
  const character = operationsCharacter(data, id);
  const { skillMaterial, skillUpgradeCosts } = balance.operations;
  const price = skillUpgradeCosts[rank - 1];
  const currency = balance.starShards.exchange.currency;
  const materialCount = safeCount(data.items?.[skillMaterial]);
  const credits = safeCount(data.items?.[currency]);
  if (!price || operationsSkillLevel(balance, character, kind) !== rank || rank >= operationsSkillCap(balance, character, kind) || materialCount < price.materials || credits < price.credits) return false;
  data.items = { ...data.items, [skillMaterial]: materialCount - price.materials, [currency]: credits - price.credits };
  updateOperationsCharacter(data, id, { skillRanks: { ...character.skillRanks, [kind]: rank + 1 } });
  return true;
}
export function operationsMigrateSkillRanks(balance, data) {
  if (!balance?.operations || !data.battle?.characters) return false;
  const { growthSkills, skillMaterial } = balance.operations;
  const currency = balance.starShards.exchange.currency;
  let materials = 0, credits = 0;
  let changed = false;
  const characters = { ...data.battle.characters };
  for (const [id, character] of Object.entries(characters)) {
    if (!Object.hasOwn(balance.characters, id) || !character?.skillRanks) continue;
    const skillRanks = { ...character.skillRanks };
    for (const [kind, spec] of Object.entries(growthSkills)) {
      const oldRank = Math.min(safeCount(skillRanks[kind]), spec.legacyMaterials.length + 1);
      const cap = operationsSkillCap(balance, character, kind);
      if (safeCount(skillRanks[kind]) <= cap) continue;
      skillRanks[kind] = cap;
      changed = true;
      for (let prior = cap; prior < oldRank; prior++) {
        materials += spec.legacyMaterials[prior - 1];
        credits += spec.legacyCreditPerLevel * prior;
      }
      characters[id] = { ...character, skillRanks };
    }
  }
  if (!changed) return false;
  data.battle = { ...data.battle, characters };
  data.items = {
    ...data.items,
    [skillMaterial]: Math.min(Number.MAX_SAFE_INTEGER, safeCount(data.items?.[skillMaterial]) + materials),
    [currency]: Math.min(Number.MAX_SAFE_INTEGER, safeCount(data.items?.[currency]) + credits)
  };
  return true;
}
export function operationsPurchaseCount(balance, data, id) {
  const ledger = data.battle?.shop?.[id];
  if (!ledger || balance.starShards.exchange.reset === "game-week" && ledger.week !== operationsWeek(data.day)) return 0;
  return safeCount(ledger.count);
}
function operationsWeek(day) {
  const time = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(time)) return 0;
  return Math.floor((time + 3 * 864e5) / 6048e5);
}
export function operationsQuote(balance, data, item, count, characterId) {
  if (!Number.isSafeInteger(count) || count < 1) return null;
  const config = balance.starShards.exchange;
  const bought = characterId ? operationsPurchaseCount(balance, data, characterId) : 0;
  const first = characterId ? config.basePrice + bought * config.increasePerPurchase : balance.operations.shopItems[item];
  const last = first + (characterId ? (count - 1) * config.increasePerPurchase : 0);
  const cost = (first + last) * count / 2;
  return Number.isSafeInteger(cost) && cost > 0 ? { cost, first, last, bought, currency: config.currency } : null;
}
export function operationsPurchase(balance, data, item, count, characterId) {
  const quote = operationsQuote(balance, data, item, count, characterId);
  if (!quote || safeCount(data.items?.[quote.currency]) < quote.cost) return false;
  data.items = { ...data.items, [quote.currency]: data.items[quote.currency] - quote.cost };
  if (!characterId) data.items[item] = Math.min(Number.MAX_SAFE_INTEGER, safeCount(data.items[item]) + count);
  else {
    operationsShard(data, characterId, count);
    const battle = data.battle;
    data.battle = { ...battle, shop: {
      ...battle.shop,
      [characterId]: { count: quote.bought + count, week: operationsWeek(data.day) }
    } };
  }
  return true;
}
