// Game scene runtime: realtime battle.
import { battleCharacterStats } from "./battle-rules.mjs";
import { operationsSkillBonus, operationsSkillLevel } from "./operations-rules.mjs";
export function startRealtimeBattle(balance, mode, lineup, training, random = Math.random) {
  const rules = balance.realtime;
  const config = mode.realtime;
  const team = lineup.front.map((id) => {
    const { hp, attack, guard } = battleCharacterStats(balance, id, training?.[id]?.xp, mode.growthCaps, training?.[id]);
    return { id, hp, maxHp: hp, attack, guard, basicAt: rules.basic.initial, skillAt: rules.automatic.initial };
  });
  const profiles = Object.fromEntries([...lineup.front, ...lineup.support].map((id) => [id, balance.characters[id]]));
  const gain = (id, kind) => balance.operations ? operationsSkillBonus(balance, kind, operationsSkillLevel(balance, training?.[id] ?? {}, kind)) : 0;
  for (const [id, profile] of Object.entries(profiles)) {
    const stats = battleCharacterStats(balance, id, training?.[id]?.xp, mode.growthCaps, training?.[id]);
    profiles[id] = { ...profile, attack: stats.attack };
  }
  const deck = Object.entries(profiles).map(([owner, profile]) => ({
    owner,
    ...profile.skills.ex,
    ...rules.defaultCard,
    ...rules.cards[owner]
  }));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return createRealtimeRun(rules, config, team, lineup.support, profiles, deck, gain);
}
function createRealtimeRun(rules, config, team, support, profiles, deck, gain) {
  const state = {
    wave: -1,
    enemies: [],
    team,
    support,
    hand: [],
    points: config.energy.start,
    time: 0,
    remaining: config.seconds,
    transition: 0,
    outcome: null,
    activity: {},
    events: []
  };
  const living = (units) => units.filter((unit) => unit.hp > 0);
  const able = (owner) => support.includes(owner) || team.some((unit) => unit.id === owner && unit.hp > 0);
  const energyFactor = 1 + support.reduce((sum, id) => sum + ((rules.support[id]?.energyBonus ?? 0) + gain(id, "support")), 0);
  const supportDamage = 1 + support.reduce((sum, id) => sum + (rules.support[id]?.attackBonus ?? 0), 0);
  const event = (type, properties = {}) => state.events.push({ type, ...properties });
  function nextWave() {
    state.wave++;
    state.transition = 0;
    const wave = config.waves[state.wave];
    state.enemies = wave.enemies.map((unit, index) => ({
      ...unit,
      key: `${state.wave}-${index}`,
      maxHp: unit.hp,
      next: state.time + unit.interval,
      shield: unit.shield ?? 0
    }));
    state.cues = (wave.script ?? []).map((cue) => ({ ...cue, fired: false }));
    runCues();
  }
  function runCues() {
    for (const cue of state.cues) {
      if (cue.fired) continue;
      const enemy = state.enemies[cue.enemy ?? 0];
      if (cue.trigger === "hp" && (enemy.hp <= 0 || enemy.hp / enemy.maxHp > cue.at)) continue;
      cue.fired = true;
      if (cue.damage) for (const ally of living(team)) hit(ally, cue.damage, false, null, "interference");
      event("cue", { text: cue.text });
    }
  }
  function fillHand() {
    for (let i = state.hand.length - 1; i >= 0; i--) {
      if (!able(state.hand[i].owner)) state.hand.splice(i, 1);
    }
    while (state.hand.length < config.hand && deck.length) {
      const next = deck.shift();
      if (able(next.owner)) state.hand.push(next);
    }
  }
  function targets(card) {
    return living(card?.target !== "enemy" ? team : state.enemies);
  }
  function key(unit) {
    return unit.key ?? unit.id;
  }
  function autoTarget(card) {
    return targets(card).reduce((low, unit) => !low || (card.target !== "enemy" ? unit.hp / unit.maxHp < low.hp / low.maxHp : unit.hp < low.hp) ? unit : low, null);
  }
  function hit(unit, damage, enemy, owner, effect) {
    const protection = unit.protectedUntil > state.time ? unit.protect : 0;
    const amount = Math.min(unit.hp, Math.max(rules.minimumDamage, damage - (unit.guard ?? 0) - protection - (unit.shield ?? 0)));
    unit.hp = Math.max(0, unit.hp - amount);
    if (enemy && owner) state.activity[owner] = (state.activity[owner] ?? 0) + amount;
    event("hit", { target: key(unit), enemy, owner, amount, effect });
  }
  function apply(owner, card, target, kind = "ex") {
    const effects = card.effects;
    const factor = 1 + gain(owner, kind);
    const own = team.find((unit) => unit.id === owner);
    if (card.target !== "enemy") {
      const group = card.target === "all-allies" || effects.protectionTarget === "all-allies" ? living(team) : effects.protectionTarget === "self" ? own?.hp > 0 ? [own] : [] : [target];
      for (const ally of group) {
        const healed = Math.min(ally.maxHp - ally.hp, (effects.heal ?? 0) * factor);
        ally.hp += healed;
        state.activity[owner] = (state.activity[owner] ?? 0) + healed;
        if (effects.protect) ally.protect = effects.protect * factor;
        if (effects.protect) ally.protectedUntil = state.time + rules.protectionSeconds;
        event("skill", { owner, target: ally.id, effect: "support" });
      }
      return;
    }
    if (effects.shieldBreak) target.shield = 0;
    if (effects.interrupt) target.next = Math.max(target.next, state.time + rules.interruptSeconds);
    if (effects.protect) {
      const protectedAllies = effects.protectionTarget === "all-allies" ? living(team) : own?.hp > 0 ? [own] : [];
      for (const ally of protectedAllies) {
        ally.protect = effects.protect * factor;
        ally.protectedUntil = state.time + rules.protectionSeconds;
      }
    }
    const attack = own?.attack ?? profiles[owner].attack;
    hit(
      target,
      (attack * (card.multiplier ?? 1) + (effects.bonusDamage ?? 0)) * supportDamage * factor,
      true,
      owner,
      effects.interrupt || effects.shieldBreak ? "interference" : "strike"
    );
  }
  function cardCharge(card) {
    if (!card || !state.hand.includes(card) || state.outcome || state.transition || state.banner || state.points <= 0 || !able(card.owner) || !targets(card).length) return 0;
    if (card.cost <= state.points + 1e-8) return 1;
    return state.points / card.cost;
  }
  function ready(card) {
    return cardCharge(card) === 1;
  }
  function cast(card, targetKey, bannerPolicy, speed) {
    if (!ready(card)) return false;
    const target = targetKey === void 0 ? autoTarget(card) : targets(card).find((unit) => key(unit) === targetKey);
    if (!target) return false;
    state.points = Math.max(0, state.points - card.cost);
    state.hand.splice(state.hand.indexOf(card), 1);
    deck.push(card);
    fillHand();
    event("cast", { owner: card.owner, target: key(target), name: card.name, targetSide: card.target });
    const banner = bannerPolicy !== "off" && (bannerPolicy !== "once" || !shown.has(card.owner));
    if (banner) {
      shown.add(card.owner);
      pending = { card, target };
      state.banner = {
        owner: card.owner,
        name: card.name,
        theme: card.banner,
        remaining: rules.banner.seconds * (speed >= rules.banner.fastFrom ? rules.banner.fastFactor : 1)
      };
    } else {
      apply(card.owner, card, target);
      settle();
    }
    return true;
  }
  const shown = /* @__PURE__ */ new Set();
  let pending;
  function endBanner() {
    if (!pending) return;
    const { card, target } = pending;
    pending = null;
    state.banner = null;
    apply(card.owner, card, target);
    settle();
  }
  function settle() {
    fillHand();
    if (!living(team).length || state.remaining <= 0) state.outcome = "loss";
    else if (!living(state.enemies).length && !state.transition) {
      if (state.wave + 1 === config.waves.length) state.outcome = "win";
      else {
        state.transition = rules.waveSeconds;
        event("wave");
      }
    }
  }
  function advance(seconds) {
    if (state.outcome || state.banner) return;
    if (state.transition) {
      state.transition = Math.max(0, state.transition - seconds);
      if (!state.transition) nextWave();
      settle();
      return;
    }
    state.time += seconds;
    state.remaining = Math.max(0, state.remaining - seconds);
    state.points = Math.min(config.energy.cap, state.points + seconds * energyFactor / config.energy.secondsPerPoint);
    for (const ally of living(team)) {
      const target = autoTarget({ target: "enemy" });
      if (!target) break;
      if (ally.basicAt <= state.time) {
        ally.basicAt = state.time + rules.basic.interval;
        hit(target, ally.attack * rules.basic.multiplier * supportDamage * (1 + gain(ally.id, "passive")), true, ally.id);
      }
      if (ally.skillAt <= state.time && living(state.enemies).length) {
        ally.skillAt = state.time + rules.automatic.interval;
        const own = profiles[ally.id].skills.skill;
        apply(ally.id, { ...own, multiplier: rules.automatic.multiplier }, autoTarget(own), "skill");
      }
    }
    runCues();
    for (const enemy of living(state.enemies)) {
      if (enemy.next > state.time) continue;
      enemy.next = state.time + enemy.interval;
      const allies = living(team);
      const target = enemy.target === "lowest-hp" ? autoTarget({ target: "ally" }) : allies[0];
      for (const unit of enemy.target === "all" ? allies : target ? [target] : []) {
        hit(unit, enemy.attack, false, enemy.key, "interference");
      }
    }
    settle();
  }
  nextWave();
  fillHand();
  return { state, config, cardCharge, ready, targets, cast, advance, endBanner, key };
}
