// Game scene runtime: quests.
function hasCompletedStory(data, id) {
  return data.stories?.[id]?.completed === true || Object.hasOwn(data.rewardsClaimed ?? {}, `story:${id}`);
}
function requirementsMet(conditions, data, place) {
  if (!conditions) return true;
  if (conditions.eventFlag !== void 0 && data.eventFlags?.[conditions.eventFlag] !== true) return false;
  if (conditions.timeSlot !== void 0 && conditions.timeSlot !== place.timeSlot) return false;
  if (conditions.timeSlots !== void 0 && !conditions.timeSlots.includes(place.timeSlot)) return false;
  if (conditions.locationId !== void 0 && conditions.locationId !== place.locationId) return false;
  if (conditions.questCompleted !== void 0 && !questClaimed(data, conditions.questCompleted)) return false;
  if (conditions.minigameWon !== void 0) {
    const game = content.minigames[conditions.minigameWon];
    const prefix = game?.engine === "hidden-find" ? "minigameWon" : "minigame";
    if (!Object.hasOwn(data.rewardsClaimed, `${prefix}:${conditions.minigameWon}`)) return false;
  }
  if (conditions.storyCompleted !== void 0 && !hasCompletedStory(data, conditions.storyCompleted)) return false;
  const affection = conditions.minAffection;
  return !affection || (data.characters[affection.characterId]?.score ?? 0) >= affectionLevels[affection.level - 1];
}
function questClaimed(data, id) {
  return Object.hasOwn(data.rewardsClaimed, `quest:${id}`) || data.dailyQuests?.day === data.day && Object.hasOwn(data.dailyQuests.claimed, id);
}
function createQuests(content2, world, progress) {
  const packs = Object.values(content2.quests);
  const timeNames = { morning: "早上", noon: "中午", evening: "傍晚", night: "夜間" };
  function targetInfo(quest) {
    const target = quest.target;
    if (!target) return null;
    const location = content2.locations[target.locationId];
    if (!world.locationOpen(location.id)) return { open: false, location, text: content2.regions[location.regionId]?.unlockHint ?? `${location.name}尚未開放。` };
    const hours = target.timeSlots.map((key) => timeNames[key]).join("或");
    const people = target.presentCharacters.map((id) => content2.characters[id].name).join("、");
    const onTime = target.timeSlots.includes(world.place.timeSlot);
    const attending = target.holdCharacter ? world.canHold(target.presentCharacters, location.id) && target.presentCharacters.every((id) => canMeet(world.character(id))) : target.presentCharacters.every((id) => world.locationFor(world.character(id)) === location.id);
    const open = onTime && attending && requirementsMet(quest.when, progress.data, { ...world.place, locationId: location.id });
    const text = open ? `${hours}到${location.name}找${people}。` : `目前無法在${location.name}找${people}，請在${hours}且條件達成時再來。`;
    return { open, location, text };
  }
  function activeHolds(data) {
    const holds = [];
    const bound = /* @__PURE__ */ new Map();
    for (const quest of packs) {
      const target = quest.target;
      if (!target?.holdCharacter || !world.locationOpen(target.locationId)) continue;
      const status = questState(quest, data);
      if (status.status !== "active") continue;
      const records = quest.daily ? data.dailyQuests.records : data.quests;
      const accepted = Boolean(records[quest.id]);
      if (!accepted && !target.timeSlots.includes(world.place.timeSlot)) continue;
      holds.push({ quest, status, accepted });
    }
    holds.sort((a, b) => Number(b.accepted) - Number(a.accepted));
    const allowed = [];
    for (const entry of holds) {
      const { presentCharacters, locationId } = entry.quest.target;
      if (!world.canHold(presentCharacters, locationId, bound)) continue;
      for (const id of presentCharacters) bound.set(id, locationId);
      allowed.push(entry);
    }
    return { bound, allowed };
  }
  function updateHolds() {
    const { bound, allowed } = activeHolds(progress.data);
    for (const { quest, status, accepted } of allowed) {
      if (!accepted) progress.edit((next) => writeProgress(next, quest, status.counts));
    }
    return world.setQuestHolds(bound);
  }
  function questState(quest, data = progress.data) {
    const records = quest.daily ? data.dailyQuests.records : data.quests;
    const record2 = Object.hasOwn(records, quest.id) ? records[quest.id] : null;
    if (questClaimed(data, quest.id)) return { status: "claimed", counts: quest.objectives.map(({ count }) => count) };
    const accepted = Array.isArray(record2?.counts) && !record2.abandoned;
    const canAccept = requirementsMet(quest.when, data, world.place);
    const tracked = quest.retroactive !== false && data.questActivity?.day === data.day ? data.questActivity.counts[quest.id] : null;
    const counts = quest.objectives.map((objective, index) => {
      if (accepted) return bounded(record2.counts[index], objective.count);
      if (objective.event === "storyCompleted") return Number(hasCompletedStory(data, objective.storyId));
      const legacyUses = !quest.cycle && quest.retroactive !== false && objective.event === "interaction" && objective.interactionId === "feed" ? Object.entries(data.characters).reduce((sum, [id, row]) => sum + (row?.day === data.day && (!objective.characterId || objective.characterId === id) ? bounded(row.activities?.feed?.uses) : 0), 0) : 0;
      return bounded(Math.max(tracked?.[index] ?? 0, legacyUses), objective.count);
    });
    if (!accepted && !(canAccept && !record2?.abandoned && (quest.daily || quest.autoAccept))) {
      return { status: canAccept ? "available" : "locked", counts };
    }
    return { status: counts.every((count, index) => count >= quest.objectives[index].count) ? "ready" : "active", counts };
  }
  function writeProgress(next, quest, counts) {
    if (quest.daily) {
      next.dailyQuests = { ...next.dailyQuests, records: { ...next.dailyQuests.records, [quest.id]: { counts } } };
    } else next.quests = { ...next.quests, [quest.id]: { counts } };
  }
  function acceptInto(next, id, allowExisting = false) {
    if (!Object.hasOwn(content2.quests, id)) return false;
    const quest = content2.quests[id];
    const state = questState(quest, next);
    if (quest.target?.holdCharacter && (!quest.target.timeSlots.includes(world.place.timeSlot) || !world.canHold(quest.target.presentCharacters, quest.target.locationId, activeHolds(next).bound))) return false;
    if (state.status !== "available") return allowExisting && state.status !== "locked";
    writeProgress(next, quest, state.counts);
    return true;
  }
  function accept(id) {
    return progress.edit((next) => acceptInto(next, id));
  }
  function claim(id) {
    const quest = content2.quests[id];
    if (!quest || !Object.hasOwn(content2.quests, id)) return false;
    return progress.edit((next) => {
      if (questState(quest, next).status !== "ready") return false;
      if (!quest.daily) return progress.grantOnce(next, `quest:${id}`, quest.rewards);
      if (!progress.grantRewards(next, quest.rewards)) return false;
      next.dailyQuests = { ...next.dailyQuests, claimed: { ...next.dailyQuests.claimed, [id]: true } };
    });
  }
  function matches(objective, event) {
    if (objective.event !== event.event) return false;
    if (objective.characterId !== void 0 && !event.characters?.includes(objective.characterId)) return false;
    if (objective.minigameId !== void 0 && !event.minigames?.includes(objective.minigameId)) return false;
    return ["locationId", "interactionId", "storyId"].every((key) => objective[key] === void 0 || objective[key] === event[key]);
  }
  function record(next, event) {
    for (const quest of packs) {
      const state = questState(quest, next);
      if (state.status === "claimed") continue;
      const target = quest.target;
      if (target && (world.place.locationId !== target.locationId || !target.timeSlots.includes(world.place.timeSlot) || !requirementsMet(quest.when, next, world.place) || !target.presentCharacters.every((id) => world.locationFor(world.character(id)) === target.locationId))) continue;
      if (!quest.objectives.some((objective) => matches(objective, event))) continue;
      const stored = quest.daily ? next.dailyQuests.records[quest.id] : next.quests[quest.id];
      if (stored?.abandoned) continue;
      const prior = stored?.counts ?? next.questActivity.counts[quest.id] ?? quest.objectives.map(() => 0);
      const counts = quest.objectives.map((objective, index) => {
        const count = bounded(prior[index], objective.count);
        return count < objective.count && matches(objective, event) ? count + 1 : count;
      });
      if (stored || state.status === "active" || state.status === "ready") {
        writeProgress(next, quest, counts.map((count, index) => Math.max(count, state.counts[index])));
      } else if (quest.retroactive !== false) {
        next.questActivity = { ...next.questActivity, counts: { ...next.questActivity.counts, [quest.id]: counts } };
      }
    }
  }
  function objectiveText(objective) {
    const character = content2.characters[objective.characterId]?.name;
    switch (objective.event) {
      case "visit":
        return `走訪${content2.locations[objective.locationId].name}${character ? `（${character}在場）` : ""}`;
      case "interaction":
        return `${character ? `對${character}使用` : ""}${content2.interactions[objective.interactionId].name}`;
      case "greet":
        return `和${character ?? "角色"}打招呼`;
      case "reportCollected":
        return `收下${character ?? "角色"}的回報`;
      case "storyCompleted":
        return `完成「${content2.stories[objective.storyId].name}」`;
      case "minigamePassed":
        return `通過「${content2.minigames[objective.minigameId].name}」`;
    }
  }
  function itemLabel(id) {
    return content2.world.itemNames?.[id] ?? id;
  }
  return {
    accept,
    acceptInto,
    claim,
    record,
    objectiveText,
    itemLabel,
    targetInfo,
    updateHolds,
    abandon(id) {
      const quest = content2.quests[id];
      if (!quest?.target?.holdCharacter || questState(quest).status !== "active") return false;
      return progress.edit((next) => {
        const records = quest.daily ? next.dailyQuests.records : next.quests;
        const copy = { ...records, [id]: { counts: questState(quest, next).counts, abandoned: true } };
        if (quest.daily) next.dailyQuests = { ...next.dailyQuests, records: copy };
        else next.quests = copy;
      });
    },
    itemSources(id) {
      const givesItem = (pack) => pack.rewards.some((reward) => reward.type === "item" && reward.itemId === id);
      const priorities = ["ready", "active", "available", "locked"];
      return {
        quests: packs.filter(givesItem).map((quest) => ({ quest, ...questState(quest) })).filter(({ status }) => status !== "claimed").sort((a, b) => priorities.indexOf(a.status) - priorities.indexOf(b.status)),
        games: Object.values(content2.minigames).filter((game) => givesItem(game) && !Object.hasOwn(progress.data.rewardsClaimed, `${game.engine === "hidden-find" ? "minigameWon" : "minigame"}:${game.id}`))
      };
    },
    list() {
      return packs.map((quest) => ({ quest, ...questState(quest) }));
    },
    inventory() {
      return Object.entries(progress.data.items).filter(([, count]) => bounded(count) > 0).map(([id, count]) => `${itemLabel(id)} × ${bounded(count)}`);
    },
    rewardSummary(rewards) {
      const totals = /* @__PURE__ */ new Map();
      for (const reward of rewards) {
        const id = reward.type === "item" ? reward.itemId : reward.characterId;
        const key = `${reward.type}:${id}`;
        const previous = totals.get(key);
        totals.set(key, { ...reward, amount: (previous?.amount ?? 0) + reward.amount });
      }
      return [...totals.values()].map((reward) => reward.type === "item" ? `${itemLabel(reward.itemId)} +${reward.amount}（現有 ${bounded(progress.data.items[reward.itemId])}）` : `${content2.characters[reward.characterId].name}好感 +${reward.amount}`).join("、");
    },
    rewardText(reward) {
      return reward.type === "item" ? `${itemLabel(reward.itemId)} × ${reward.amount}` : `${content2.characters[reward.characterId].name}好感 +${reward.amount}`;
    }
  };
}
