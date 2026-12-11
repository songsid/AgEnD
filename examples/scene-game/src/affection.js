// Game scene runtime: affection.
const affectionLevels = [0, 20, 50, 100, 170, 260, 380, 530, 720, 950];
const minute = 6e4;
const legacyCooldowns = { pat: 1e4, feed: 6e4 };
const isSleep = (state) => state === "paused" || state === "stopped";
function gameClock() {
  let stored = 0;
  let since = null;
  return {
    time() {
      return stored + (since === null ? 0 : performance.now() - since);
    },
    active(active) {
      if (active && since === null) since = performance.now();
      if (!active && since !== null) {
        stored += performance.now() - since;
        since = null;
      }
    }
  };
}
function localDay(date = /* @__PURE__ */ new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value, i) => String(value).padStart(i ? 2 : 4, "0")).join("-");
}
function readDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = /* @__PURE__ */ new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
}
function nextGameDay(day) {
  const date = /* @__PURE__ */ new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function bounded(value, max = Number.MAX_SAFE_INTEGER) {
  return Number.isFinite(value) ? Math.max(0, Math.min(max, Math.floor(value))) : 0;
}
function addAffection(row, amount, id) {
  if (!openingAllows("affection", id)) return;
  row.score = Math.min(Number.MAX_SAFE_INTEGER, row.score + amount);
}
function levelForScore(score) {
  return affectionLevels.findLastIndex((threshold) => score >= threshold) + 1;
}
function readTaskCycle(value) {
  if (!isRecord(value)) return null;
  const number = (key, min, max) => Number.isInteger(value[key]) && value[key] >= min && value[key] <= max;
  if (value.mode === "game") return { mode: "game" };
  if (value.mode === "hours" && number("intervalHours", 1, 168)) return { mode: "hours", intervalHours: value.intervalHours };
  if (!number("resetHour", 0, 23)) return null;
  if (value.mode === "real") return { mode: "real", resetHour: value.resetHour };
  if (value.mode === "week" && number("weekDay", 0, 6)) return { mode: "week", resetHour: value.resetHour, weekDay: value.weekDay };
  return null;
}
function taskPeriod(data, cycle = data.taskCycle ?? content.world.taskCycle ?? { mode: "game" }, now = /* @__PURE__ */ new Date()) {
  if (cycle.mode === "game") return `game/${data.day}`;
  if (cycle.mode === "hours") return `hours:${cycle.intervalHours}/${String(Math.floor(+now / (cycle.intervalHours * 36e5))).padStart(12, "0")}`;
  const latest = /* @__PURE__ */ new Date(+now);
  latest.setHours(cycle.resetHour, 0, 0, 0);
  if (latest > now) latest.setDate(latest.getDate() - 1);
  if (cycle.mode === "week") latest.setDate(latest.getDate() - (latest.getDay() + 7 - cycle.weekDay) % 7);
  const prefix = cycle.mode === "week" ? `week:${cycle.weekDay}:${cycle.resetHour}` : `real:${cycle.resetHour}`;
  return `${prefix}/${localDay(latest)}`;
}
const legacyGamePeriod = (day) => readDay(day) ? `game/${day}` : "";
function newTaskPeriod(previous, current) {
  return typeof previous !== "string" || !previous || previous !== current && (previous.split("/")[0] !== current.split("/")[0] || current > previous);
}
function resetDaily(data, previousDay, now, rebase) {
  const activity = data.questActivity;
  const daily = data.dailyQuests;
  const counts = { ...activity?.counts }, records = { ...daily?.records }, claimed = { ...daily?.claimed };
  const periods = { ...activity?.periods };
  for (const quest of Object.values(content.quests)) {
    const current = taskPeriod(data, quest.cycle, now);
    const before = periods[quest.id] ?? legacyGamePeriod(activity?.day ?? daily?.day ?? previousDay);
    if (rebase && !quest.cycle) {
      periods[quest.id] = current;
    } else if (newTaskPeriod(before, current)) {
      delete counts[quest.id];
      delete records[quest.id];
      delete claimed[quest.id];
      periods[quest.id] = current;
    } else periods[quest.id] = before;
  }
  data.questActivity = { day: data.day, counts, periods };
  data.dailyQuests = { day: data.day, records, claimed };
}
function requestSettings(raw, defaults, templates) {
  const ids = Object.keys(templates);
  const list = (value, fallback) => [...new Set((Array.isArray(value) ? value : fallback ?? []).filter((id) => ids.includes(id)))];
  const number = (key) => Number.isSafeInteger(raw?.[key]) && raw[key] >= 0 && raw[key] <= 6 ? raw[key] : defaults[key];
  const flag = (key) => typeof raw?.[key] === "boolean" ? raw[key] : defaults[key];
  const exclude = list(raw?.exclude, defaults.exclude);
  return {
    count: number("count"),
    affection: flag("affection"),
    absence: flag("absence"),
    free: flag("free"),
    include: list(raw?.include, defaults.include).filter((id) => !exclude.includes(id)),
    exclude
  };
}
function createDailyRequests(content2, world, progress) {
  const setup = content2.world.dailyRequests;
  const templates = setup?.templates ?? {};
  const config = () => requestSettings(progress.data.dailyRequestSettings, setup ?? {}, templates);
  const local = /* @__PURE__ */ new Map();
  const notifying = /* @__PURE__ */ new Map();
  const current = () => progress.data.dailyRequests ?? {};
  const entries = () => Object.entries(current().cards ?? {}).flatMap(([id, card]) => Object.hasOwn(templates, id) && card?.delivered === true ? [{ id, ...card, ...templates[id] }] : []);
  const changeCard = (id, change) => progress.edit((next) => {
    const data = current();
    const card = data.cards?.[id];
    if (!card) return false;
    const updated = { ...card };
    if (change(updated, next) === false) return false;
    next.dailyRequests = { ...data, cards: { ...data.cards, [id]: updated } };
  });
  function roll() {
    if (!setup) return;
    const previous = current();
    const period = progress.data.quotaPeriod;
    if (!newTaskPeriod(previous.period, period)) return;
    const settings = config();
    const sequence = bounded(previous.sequence) + 1;
    const counts = previous.streak ?? {};
    const contact = previous.contact ?? {};
    const candidates = Object.entries(templates).flatMap(([id, template]) => {
      const person = world.character(id);
      if (!canMeet(person) || settings.exclude.includes(id) || bounded(counts[id]) >= setup.maxConsecutive) return [];
      const quest = content2.quests[template.questId];
      const slots = quest.target?.timeSlots ?? Object.keys(timeSlots);
      const free = person.state === "idle" && (!quest.target?.presentCharacters.includes(id) || slots.some((slot) => world.locationFor(person, slot) === quest.target.locationId));
      if (settings.free && !free) return [];
      const weight = 1 + (settings.affection ? progress.level(id) / 5 : 0) + (settings.absence ? Math.min(5, Math.max(0, sequence - (contact[id] ?? 0))) : 0);
      return [{ id, preferred: settings.include.includes(id), ticket: -Math.log(1 - Math.random()) / weight }];
    }).sort((a, b) => Number(b.preferred) - Number(a.preferred) || a.ticket - b.ticket);
    const selected = candidates.slice(0, settings.count).map(({ id }) => id);
    progress.edit((next) => {
      next.dailyRequests = {
        period,
        sequence,
        contact,
        streak: Object.fromEntries(selected.map((id) => [id, bounded(counts[id]) + 1])),
        cards: Object.fromEntries(selected.map((id) => [id, { delivered: false, read: false, decision: "" }]))
      };
    });
  }
  return {
    entries,
    configureInto(next, value) {
      next.dailyRequestSettings = requestSettings(value, setup, templates);
    },
    config,
    forCharacter(id) {
      const card = current().cards?.[id], template = templates[id];
      return card && template ? { event: "daily_request_ready", quest_id: template.questId, period: current().period, delivered: card.delivered } : null;
    },
    sync(send) {
      roll();
      const data = current();
      for (const [id, card] of Object.entries(data.cards ?? {})) {
        if (!Object.hasOwn(templates, id) || card?.delivered) continue;
        const character = world.character(id);
        if (!canMeet(character)) continue;
        if (!character.memberId || world.mode === "demo") {
          this.deliver(id, data.period);
          continue;
        }
        const key = `${data.period}/${id}`;
        const agent = character.memberId;
        const pending = notifying.get(agent);
        if (!send || (local.get(key) ?? 0) > Date.now() || pending?.period === data.period && pending.id !== id) continue;
        local.set(key, Date.now() + 1e4);
        notifying.set(agent, { id, period: data.period });
        send({ id: agent, characterId: id, event: "daily_request_ready", period: data.period, value: templates[id].questId });
      }
      for (const key of local.keys()) if (!key.startsWith(`${data.period}/`)) local.delete(key);
      for (const [agent, pending] of notifying) {
        if (pending.period !== data.period || world.character(pending.id)?.memberId !== agent) notifying.delete(agent);
      }
    },
    deliverForAgent(agent, period) {
      const pending = notifying.get(agent);
      if (!pending || pending.period !== period || world.character(pending.id)?.memberId !== agent) return false;
      notifying.delete(agent);
      return this.deliver(pending.id, period);
    },
    deliver(id, period) {
      if (period !== current().period || current().cards?.[id]?.delivered) return false;
      return changeCard(id, (card) => {
        card.delivered = true;
      });
    },
    read(id) {
      if (current().cards?.[id]?.read !== true) changeCard(id, (card) => {
        card.read = true;
      });
    },
    answer(id, decision, acceptQuest) {
      if (!["accept", "later"].includes(decision)) return false;
      return changeCard(id, (card, next) => {
        if (!card.delivered || card.decision || decision === "accept" && !acceptQuest(next, templates[id].questId)) return false;
        Object.assign(card, { decision, read: true });
      });
    },
    contact(id, next) {
      if (!current().period || !Object.hasOwn(templates, id) || current().contact?.[id] === current().sequence) return;
      next.dailyRequests = { ...current(), contact: { ...current().contact, [id]: current().sequence } };
    }
  };
}
function storedMood(value) {
  const legacy = { happy: "note", neutral: "dots", unhappy: "tangle" };
  if (typeof value !== "string") return null;
  return Object.hasOwn(sceneMoods, value) ? value : Object.hasOwn(legacy, value) ? legacy[value] : null;
}
function createProgress(save, world, clock, onLevelUp) {
  const actionsPerSlot = content.world.actionsPerSlot ?? 3;
  const slots = Object.keys(timeSlots);
  const working = /* @__PURE__ */ new Set();
  const freshRoom = () => ({
    version: 1,
    day: "",
    timeSlot: "morning",
    actionsLeft: actionsPerSlot,
    locationId: null,
    regionId: null,
    characters: {},
    quests: {},
    items: { ...content.world.initialItems },
    rewardsClaimed: {},
    outfits: {},
    moods: {},
    met: {}
  });
  let room = freshRoom();
  let invalid = /* @__PURE__ */ new Set();
  let at = 0;
  let nextCheckpoint = 0;
  function normalize(raw, legacy) {
    const score = typeof raw?.score === "string" && /^\d+$/.test(raw.score.trim()) ? Number(raw.score) : raw?.score;
    if (!isRecord(raw) || !Number.isSafeInteger(score) || score < 0) return null;
    const { patAt, feedAt, patMs, feedMs, feeds, reportArmed, ...old } = raw;
    const activities = /* @__PURE__ */ Object.create(null);
    if (isRecord(raw.activities)) {
      for (const [id, value] of Object.entries(raw.activities)) {
        if (!isRecord(value)) continue;
        const pack = Object.hasOwn(content.interactions, id) ? content.interactions[id] : null;
        const max = pack ? pack.cooldownSeconds * 1e3 : 2147483e3;
        activities[id] = { remainingMs: bounded(value.remainingMs, max), uses: bounded(value.uses, pack?.dailyLimit) };
        if (pack?.oncePerTimeSlot && Array.isArray(value.slotsUsed)) {
          activities[id].slotsUsed = Object.keys(timeSlots).filter((slot) => value.slotsUsed.includes(slot));
        }
      }
    }
    for (const [id, remaining, time, uses] of [["pat", patMs, patAt, 0], ["feed", feedMs, feedAt, feeds]]) {
      if (Object.hasOwn(activities, id) || remaining === void 0 && time === void 0 && uses === void 0) continue;
      const max = legacyCooldowns[id];
      const remainingMs = legacy ? bounded(time) > 0 ? max : 0 : bounded(remaining, max);
      activities[id] = { remainingMs, uses: bounded(uses, id === "feed" ? 5 : 0) };
    }
    return {
      ...old,
      score,
      day: readDay(raw.day),
      workAwards: bounded(raw.workAwards, 60),
      workMs: bounded(raw.workMs, minute - 1),
      pendingReport: raw.pendingReport === true,
      activities
    };
  }
  function load() {
    room = freshRoom();
    const original = save.current.roomB;
    const migrated = save.current.affection;
    const legacy = !original && migrated?.version === void 0;
    const source = original ?? migrated;
    if (original) {
      room = {
        ...room,
        ...original,
        characters: { ...original.characters },
        quests: isRecord(original.quests) ? original.quests : {},
        items: isRecord(original.items) ? original.items : room.items,
        rewardsClaimed: isRecord(original.rewardsClaimed) ? original.rewardsClaimed : {},
        outfits: isRecord(original.outfits) ? original.outfits : {},
        // Who the player has talked with (a game pack that hides the names of those not met: pack.json unmetNames).
        met: isRecord(original.met) ? Object.fromEntries(Object.keys(original.met).filter((id) => original.met[id] === true && Object.hasOwn(content.characters, id)).map((id) => [id, true])) : {},
        moods: isRecord(original.moods) ? Object.fromEntries(Object.entries(original.moods).flatMap(([id, value]) => {
          const mood = storedMood(value);
          return Object.hasOwn(content.characters, id) && mood ? [[id, mood]] : [];
        })) : {}
      };
    }
    const migratedTime = !Object.hasOwn(timeSlots, source?.timeSlot);
    room.timeSlot = migratedTime ? source ? localTimeSlot() : "morning" : source.timeSlot;
    room.actionsLeft = migratedTime || !Number.isInteger(source?.actionsLeft) ? actionsPerSlot : bounded(source.actionsLeft, actionsPerSlot);
    room.day = readDay(source?.day) || localDay();
    invalid = /* @__PURE__ */ new Set();
    for (const character of world.characters) {
      const key = original ? character.id : character.agentId;
      if (!key || !isRecord(source?.characters) || !Object.hasOwn(source.characters, key)) continue;
      const row2 = normalize(source.characters[key], legacy);
      if (!row2) {
        invalid.add(character.id);
        continue;
      }
      room.characters[character.id] = row2;
      if (migratedTime && row2.day > room.day) room.day = row2.day;
    }
    room.taskCycle = readTaskCycle(room.taskCycle) ?? content.world.taskCycle ?? { mode: "game" };
    room.quotaPeriod = typeof room.quotaPeriod === "string" ? room.quotaPeriod : legacyGamePeriod(room.day);
    resetDaily(room, room.day, /* @__PURE__ */ new Date(), false);
    const adjusted = { ...room };
    if (operationsMigrateSkillRanks(content.battleBalance, adjusted) && save.change(adjusted)) room = adjusted;
    at = clock.time();
    nextCheckpoint = at + saveInterval;
    syncWork();
  }
  function rowFor(next, id) {
    return next.characters[id] ??= {
      score: 0,
      day: next.day,
      workAwards: 0,
      workMs: 0,
      activities: {},
      pendingReport: false
    };
  }
  function transact(change, { timeSlot = room.timeSlot, day = room.day, actionsLeft = room.actionsLeft, taskCycle = room.taskCycle, rebaseCycle = false } = {}) {
    const now = clock.time();
    const elapsed = Math.max(0, Math.floor(now - at));
    const next = { ...room, day, timeSlot, actionsLeft, taskCycle, characters: { ...room.characters } };
    const wallTime = /* @__PURE__ */ new Date();
    const quota = taskPeriod(next, taskCycle, wallTime);
    const quotaChanged = !rebaseCycle && newTaskPeriod(room.quotaPeriod, quota);
    if (quotaChanged || rebaseCycle) next.quotaPeriod = quota;
    resetDaily(next, room.day, wallTime, rebaseCycle);
    if (rebaseCycle) {
      next.minigameRewardDays = Object.fromEntries(Object.entries(next.minigameRewardDays ?? {}).map(([id, previous2]) => [
        id,
        (legacyGamePeriod(previous2) || previous2) === room.quotaPeriod ? quota : previous2
      ]));
    }
    for (const { id } of world.characters) {
      if (invalid.has(id) || !next.characters[id] && !working.has(id)) continue;
      const row2 = next.characters[id] = { ...rowFor(next, id) };
      const newDay = row2.day < next.day;
      if (newDay) Object.assign(row2, { day: next.day, workAwards: 0, workMs: 0 });
      const rowQuotaChanged = quotaChanged || (typeof row2.activityPeriod === "string" ? newTaskPeriod(row2.activityPeriod, next.quotaPeriod) : newDay && taskCycle.mode === "game");
      row2.activityPeriod = next.quotaPeriod;
      row2.activities = Object.fromEntries(Object.entries(row2.activities).map(([key, value]) => [key, {
        ...value,
        remainingMs: rowQuotaChanged && !rebaseCycle ? 0 : Math.max(0, value.remainingMs - elapsed),
        uses: rowQuotaChanged && !rebaseCycle ? 0 : value.uses,
        ...newDay && value.slotsUsed ? { slotsUsed: [] } : {}
      }]));
      if (working.has(id) && row2.workAwards < 60) {
        const accumulated = row2.workMs + elapsed;
        const awards = Math.min(60 - row2.workAwards, Math.floor(accumulated / minute));
        row2.workAwards += awards;
        row2.workMs = row2.workAwards === 60 ? 0 : accumulated - awards * minute;
        addAffection(row2, awards, id);
      }
    }
    if (change?.(next) === false) return false;
    if (!save.change(next)) return false;
    const previous = room;
    room = next;
    at = now;
    nextCheckpoint = now + saveInterval;
    for (const { id } of world.characters) {
      if (invalid.has(id)) continue;
      const before = levelForScore(previous.characters[id]?.score ?? 0);
      const after = levelForScore(next.characters[id]?.score ?? 0);
      for (let level = before + 1; level <= after; level++) onLevelUp(id, level);
    }
    return true;
  }
  function syncWork() {
    const active = world.characters.map(({ id }) => world.character(id)).filter((person) => person.state === "working" && !invalid.has(person.id)).map(({ id }) => id);
    if (working.size) transact();
    working.clear();
    for (const id of active) working.add(id);
  }
  function row(id) {
    return !invalid.has(id) && room.characters[id] || {};
  }
  function activityState(personId, activityId) {
    const data = row(personId);
    const activity = data.activities?.[activityId];
    if (!activity) return { remainingMs: 0, uses: 0 };
    return {
      remainingMs: Math.max(0, activity.remainingMs - (clock.time() - at)),
      uses: activity.uses,
      slotsUsed: data.day === room.day ? activity.slotsUsed : void 0
    };
  }
  function award(next, id, amount) {
    if (invalid.has(id)) return false;
    const data = next.characters[id] = { ...rowFor(next, id) };
    addAffection(data, amount, id);
    return true;
  }
  function grantRewards(next, rewards) {
    const items = { ...next.items };
    for (const reward of rewards) {
      if (reward.type === "affection") {
        if (!award(next, reward.characterId, reward.amount)) return false;
      } else items[reward.itemId] = Math.min(Number.MAX_SAFE_INTEGER, bounded(items[reward.itemId]) + reward.amount);
    }
    next.items = items;
    return true;
  }
  function addCharacterHistory(id, kind, at2 = Date.now(), text = "", ref = "") {
    if (!world.character(id) || !["pat", "gift", "sent", "answered"].includes(kind) || !Number.isSafeInteger(at2) || at2 <= 0) return false;
    return transact((next) => {
      const history = Array.isArray(next.characterHistory) ? next.characterHistory.slice(-79) : [];
      if (ref && history.some((row2) => row2?.id === id && row2?.kind === kind && row2.ref === ref)) return false;
      next.characterHistory = [...history, {
        id,
        kind,
        at: at2,
        ...typeof text === "string" && text ? { text: text.slice(0, 160) } : {},
        ...typeof ref === "string" && ref ? { ref: ref.slice(0, 100) } : {}
      }];
    });
  }
  return {
    load,
    syncWork,
    addCharacterHistory,
    characterHistory(id) {
      return Array.isArray(room.characterHistory) ? room.characterHistory.filter((row2) => row2?.id === id) : [];
    },
    edit: transact,
    get actionsPerSlot() {
      return actionsPerSlot;
    },
    get canAct() {
      return room.actionsLeft > 0 && !save.blocked;
    },
    spendAction(change) {
      return room.actionsLeft > 0 && !save.blocked && transact(change, { actionsLeft: room.actionsLeft - 1 });
    },
    spendActions(count, change) {
      return Number.isSafeInteger(count) && count >= 0 && room.actionsLeft >= count && !save.blocked && transact(change, { actionsLeft: room.actionsLeft - count });
    },
    advanceTime(change) {
      const index = slots.indexOf(room.timeSlot);
      const timeSlot = slots[(index + 1) % slots.length];
      return transact(change, { timeSlot, day: timeSlot === "morning" ? nextGameDay(room.day) : room.day, actionsLeft: actionsPerSlot });
    },
    setTaskCycle(value, change = null) {
      const cycle = readTaskCycle(value);
      if (!cycle) return false;
      if (JSON.stringify(cycle) === JSON.stringify(room.taskCycle)) return change ? transact(change) : true;
      return transact(change, { taskCycle: cycle, rebaseCycle: true });
    },
    get data() {
      return room;
    },
    award,
    grantRewards,
    outfit(id) {
      return typeof room.outfits[id] === "string" ? room.outfits[id] : null;
    },
    knows(id) {
      return room.met?.[id] === true;
    },
    meet(id) {
      if (!Object.hasOwn(content.characters, id) || room.met?.[id] === true) return true;
      return transact((next) => {
        next.met = { ...next.met, [id]: true };
      });
    },
    chooseOutfit(id, outfit) {
      if (outfit !== null && !Object.hasOwn(content.characters[id]?.outfits ?? {}, outfit)) return false;
      return transact((next) => {
        next.outfits = { ...next.outfits };
        if (outfit === null) delete next.outfits[id];
        else next.outfits[id] = outfit;
      });
    },
    mood(id) {
      return room.moods[id] ?? "dots";
    },
    setMood(id, mood) {
      if (!Object.hasOwn(content.characters, id) || typeof mood !== "string" || !Object.hasOwn(sceneMoods, mood)) return false;
      if (room.moods[id] === mood) return true;
      return transact((next) => {
        next.moods = { ...next.moods, [id]: mood };
      });
    },
    get place() {
      return {
        worldId: room.worldId ?? mainWorld,
        locationId: room.locationId,
        regionId: room.regionId,
        buildingId: room.buildingId ?? null,
        portalVisit: room.portalVisit
      };
    },
    grantOnce(next, key, rewards) {
      if (Object.hasOwn(next.rewardsClaimed, key)) return false;
      if (!grantRewards(next, rewards)) return false;
      next.rewardsClaimed = { ...next.rewardsClaimed, [key]: true };
      return true;
    },
    score(id) {
      return row(id).score ?? 0;
    },
    broken(id) {
      return save.blocked || invalid.has(id);
    },
    level(id) {
      return levelForScore(row(id).score ?? 0);
    },
    pending(id) {
      return row(id).pendingReport === true;
    },
    report(id) {
      const data = row(id);
      if (!data.pendingReport && !data.latestReport) return null;
      return {
        key: `work-${bounded(data.lastAnsweredAt)}`,
        ref: data.latestReport?.ref ?? "",
        pending: data.pendingReport === true,
        unread: data.pendingReport === true && data.latestReport?.read !== true
      };
    },
    readReport(id) {
      if (!this.report(id)?.unread) return;
      transact((next) => {
        const data = rowFor(next, id);
        data.latestReport = { ...data.latestReport, read: true };
      });
    },
    setPlace({ worldId, locationId, regionId, buildingId = null, portalVisit }, onVisit) {
      if (room.worldId === worldId && room.locationId === locationId && room.regionId === regionId && (room.buildingId ?? null) === buildingId && room.portalVisit === portalVisit && !onVisit) return true;
      return transact((next) => {
        Object.assign(next, { worldId, locationId, regionId, buildingId, portalVisit });
        if (locationId) onVisit?.(next);
      });
    },
    activityState,
    recordActivity(next, personId, pack) {
      const data = rowFor(next, personId);
      const previous = data.activities[pack.id];
      data.activities = { ...data.activities, [pack.id]: {
        remainingMs: pack.cooldownSeconds * 1e3,
        uses: pack.dailyLimit === void 0 ? 0 : (previous?.uses ?? 0) + 1,
        ...pack.oncePerTimeSlot ? { slotsUsed: [.../* @__PURE__ */ new Set([...previous?.slotsUsed ?? [], world.place.timeSlot])] } : {}
      } };
    },
    requestWork(id) {
      if (invalid.has(id)) return false;
      return transact((next) => {
        rowFor(next, id).workRequested = "sending";
      });
    },
    // The first written question asked of this character on a game day, at a start that gives affection for it.
    asked(id, amount) {
      if (invalid.has(id) || !amount) return false;
      return transact((next) => {
        const data = rowFor(next, id);
        if (data.askedDay === next.day) return false;
        data.askedDay = next.day;
        addAffection(data, amount, id);
      });
    },
    heard(person) {
      if (invalid.has(person.id)) return;
      transact((next) => {
        const data = rowFor(next, person.id);
        if (data.workRequested === "sending") data.workRequested = "working";
        if (!isSleep(person.state)) addAffection(data, 3, person.id);
      });
    },
    answered(person, at2, ref) {
      const current = row(person.id);
      const reportRef = typeof ref === "string" && /^[\w.:-]{1,180}$/.test(ref) ? ref : "";
      if (invalid.has(person.id) || current.workRequested !== "working" || bounded(at2) <= bounded(current.lastAnsweredAt) || reportRef && current.latestReport?.ref === reportRef) return false;
      const wasPending = current.pendingReport === true;
      return transact((next) => {
        const data = rowFor(next, person.id);
        delete data.workRequested;
        if (wasPending) return;
        data.pendingReport = true;
        data.lastAnsweredAt = at2;
        data.latestReport = { ref: reportRef, read: false };
      }) && !wasPending;
    },
    collect(person, onCollected, remote = false) {
      if (!remote && person.state !== "idle" || !row(person.id).pendingReport) return false;
      return transact((next) => {
        const data = rowFor(next, person.id);
        data.pendingReport = false;
        data.latestReport = { ...data.latestReport, read: true };
        addAffection(data, 10, person.id);
        onCollected?.(next);
      });
    },
    tick(force = false) {
      const now = clock.time();
      const elapsed = now - at;
      const readyToAward = [...working].some((id) => (row(id).workAwards ?? 0) < 60 && (row(id).workMs ?? 0) + elapsed >= minute);
      const ticking = working.size || world.characters.some(({ id }) => Object.values(row(id).activities ?? {}).some(({ remainingMs }) => remainingMs > 0));
      const wallTime = /* @__PURE__ */ new Date();
      const periodChanged = newTaskPeriod(room.quotaPeriod, taskPeriod(room, room.taskCycle, wallTime)) || Object.values(content.quests).some((quest) => quest.cycle && newTaskPeriod(room.questActivity.periods[quest.id], taskPeriod(room, quest.cycle, wallTime)));
      if (periodChanged || ticking && elapsed > 0 && (force || readyToAward || now >= nextCheckpoint)) {
        transact();
        return true;
      }
      return false;
    }
  };
}
