// Game scene runtime: battle rules.
import { operationsStars } from "./operations-rules.mjs";
export function battleRoster(balance, limits) {
  return Object.entries(balance.characters).filter(([id, person]) => (!limits.schools || limits.schools.includes(person.school)) && (!limits.characters || limits.characters.includes(id)));
}
export function battleRosterCanFill(balance, mode) {
  const available = battleRoster(balance, mode.team);
  const front = available.filter(([, person]) => person.position !== "support").length;
  return available.length >= mode.team.min && front >= mode.realtime.front && available.length - front >= mode.realtime.support;
}
export function battleTeamValid(balance, limits, ids) {
  if (!Array.isArray(ids) || ids.length < limits.min || ids.length > limits.max || new Set(ids).size !== ids.length) return false;
  const available = new Set(battleRoster(balance, limits).map(([id]) => id));
  return ids.every((id) => available.has(id)) && (limits.required ?? []).every((id) => ids.includes(id));
}
export function battlePrecision(balance, value) {
  return Number(value.toFixed(balance.precision));
}
export function battleGrowth(balance, xp) {
  const { maxLevel, levels } = balance.growth;
  const cap = levels[maxLevel - 1].xp;
  const total = Number.isSafeInteger(xp) && xp >= 0 ? Math.min(cap, xp) : 0;
  const current = levels.findLast((row) => row.level <= maxLevel && row.xp <= total);
  const next = current.level === maxLevel ? null : levels[current.level];
  return { ...current, xp: total, next, cap };
}
export function battleCharacterStats(balance, id, xp, limits = balance.growth.caps, character = {}) {
  const profile = balance.characters[id];
  const growth = battleGrowth(balance, xp);
  const stats = {};
  const keys = ["hp", "attack", "guard"];
  const starBonus = balance.operations?.starLevels[operationsStars(balance, character) - 1]?.bonus ?? [];
  for (const [index, key] of keys.entries()) {
    const cappedGrowth = Math.min(balance.growth.caps[key], limits[key] ?? Infinity, growth.bonus[key]);
    const gain = cappedGrowth + (starBonus[index] ?? 0);
    stats[key] = battlePrecision(balance, profile[key] * (1 + gain / 100));
  }
  return { ...stats, level: growth.level };
}
export function battleTraining(balance, id, itemId, room) {
  const item = balance.growth.items[itemId];
  if (!Object.hasOwn(balance.characters, id) || !Object.hasOwn(balance.growth.items, itemId)) return false;
  const have = Number.isSafeInteger(room.items?.[itemId]) ? room.items[itemId] : 0;
  const before = battleGrowth(balance, room.battle?.characters?.[id]?.xp);
  if (have < 1 || !before.next) return false;
  const newXp = Math.min(before.cap, before.xp + item.xp);
  const battle = room.battle ?? {};
  const previous = battle.characters?.[id];
  room.items = { ...room.items, [itemId]: have - 1 };
  room.battle = { ...battle, characters: { ...battle.characters, [id]: { ...previous, xp: newXp } } };
  return true;
}
export function battleStart(balance, difficulty, ids, training = {}) {
  return {
    round: 0,
    points: difficulty.command.start,
    characters: ids.map((id) => {
      const { hp, attack, guard, level } = battleCharacterStats(balance, id, training?.[id]?.xp, difficulty.growthCaps);
      return { id, hp, maxHp: hp, attack, guard, level, exReadyAt: balance.characters[id].skills.ex.initialCooldown };
    }),
    enemies: difficulty.enemies.map(({ id, stability }) => ({ id, stability, maxStability: stability }))
  };
}
export function battleRound(difficulty, state) {
  return difficulty.rounds[Math.min(state.round, difficulty.rounds.length - 1)];
}
export function battleIntents(difficulty, state) {
  const round = battleRound(difficulty, state);
  const characters = state.characters.filter(({ hp }) => hp > 0);
  if (!round || !characters.length) return [];
  return state.enemies.flatMap(({ id, stability }) => {
    const intent = round.intents[id];
    if (!intent || stability <= 0) return [];
    const priority = {
      front: () => characters[0],
      "lowest-hp": () => characters.reduce((a, b) => b.hp < a.hp ? b : a),
      "highest-attack": () => characters.reduce((a, b) => b.attack > a.attack ? b : a)
    };
    const targets = intent.target === "all" ? characters : [priority[intent.target]()];
    return [{ id, ...intent, targets: targets.map(({ id: id2 }) => id2) }];
  });
}
export function battleCommand(balance, actorId, id) {
  if (id === "basic") return balance.basicAttack;
  if (id === "skill" || id === "ex") return balance.characters[actorId]?.skills[id];
  return null;
}
export function battleTargets(difficulty, state, command) {
  const characters = state.characters.filter(({ hp }) => hp > 0).map(({ id }) => id);
  const enemies = state.enemies.filter(({ stability }) => stability > 0).map(({ id }) => id);
  if (command?.target === "ally") {
    const threatened = new Set(battleIntents(difficulty, state).flatMap(({ targets }) => targets));
    return [...characters.filter((id) => threatened.has(id)), ...characters.filter((id) => !threatened.has(id))];
  }
  return command?.target === "enemy" ? enemies : [];
}
export function battlePreview(balance, difficulty, state, actorId, id, target) {
  const actor = state.characters.find((character) => character.id === actorId && character.hp > 0);
  const command = battleCommand(balance, actorId, id);
  if (!actor || !command || command.cost > state.points || state.outcome || id === "ex" && state.round < actor.exReadyAt) return null;
  const choices = battleTargets(difficulty, state, command);
  if (target !== void 0 && !choices.includes(target)) return null;
  const selected = target ?? choices[0];
  const intents = battleIntents(difficulty, state);
  const characters = state.characters.filter(({ hp }) => hp > 0);
  const enemyId = command.target === "enemy" ? selected : null;
  const enemy = state.enemies.find(({ id: id2 }) => id2 === enemyId);
  if (command.target === "enemy" && !enemy) return null;
  const { bonusDamage = 0, shieldBreak, interrupt, protect = 0, protectionTarget } = command.effects;
  const focus = intents.find(({ id: id2 }) => id2 === enemyId);
  const shield = shieldBreak ? 0 : focus?.shield ?? 0;
  const attack = enemy ? battlePrecision(balance, Math.max(0, actor.attack + bonusDamage - shield)) : 0;
  const broken = Boolean(shieldBreak && focus?.shield);
  const interrupted = Boolean(interrupt && focus?.interruptible);
  const defeated = enemy && attack >= enemy.stability;
  const protectedIds = protectionTarget === "all-allies" ? characters.map(({ id: id2 }) => id2) : protectionTarget === "target" ? [selected] : protectionTarget === "self" ? [actorId] : [];
  const incoming = Object.fromEntries(characters.map(({ id: id2 }) => [id2, 0]));
  for (const intent of intents) {
    if (intent.id === enemyId && (defeated || interrupted)) continue;
    for (const characterId of intent.targets) {
      const { guard } = characters.find(({ id: id2 }) => id2 === characterId);
      const protection = protectedIds.includes(characterId) ? protect : 0;
      incoming[characterId] += Math.max(0, intent.pressure - guard - protection);
    }
  }
  for (const character of characters) incoming[character.id] = battlePrecision(balance, incoming[character.id]);
  return { actorId, enemyId, attack, incoming, selected, broken, interrupted, protectedIds, cost: command.cost };
}
export function battleStep(balance, difficulty, state, actorId, id, target) {
  const preview = battlePreview(balance, difficulty, state, actorId, id, target);
  if (!preview) return null;
  const round = state.round + 1;
  const characters = state.characters.map((character) => ({
    ...character,
    hp: battlePrecision(balance, Math.max(0, character.hp - (preview.incoming[character.id] ?? 0))),
    exReadyAt: id === "ex" && character.id === actorId ? round + battleCommand(balance, actorId, id).cooldown : character.exReadyAt
  }));
  const enemies = state.enemies.map((enemy) => ({
    ...enemy,
    stability: battlePrecision(
      balance,
      Math.max(0, enemy.stability - (enemy.id === preview.enemyId ? preview.attack : 0))
    )
  }));
  const outcome = characters.every(({ hp }) => hp === 0) ? "loss" : enemies.every(({ stability }) => stability === 0) ? "win" : null;
  const points = Math.min(difficulty.command.cap, state.points - preview.cost + (outcome ? 0 : difficulty.command.regen));
  return { ...state, characters, enemies, round, points, outcome, previous: { id, ...preview } };
}
