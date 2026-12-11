// Game scene runtime: world.
function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(text, action, className = "") {
  const node = element("button", className, text);
  node.type = "button";
  if (action) node.addEventListener("click", action);
  return node;
}
function onSurfacePress(surface, pick, press) {
  let pointer = null;
  let lastTouch = -Infinity;
  surface.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.pointerType !== "touch" && event.pointerType !== "pen") return;
    const target = pick(event);
    if (target == null) return;
    pointer = { id: event.pointerId, target, x: event.clientX, y: event.clientY };
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener("pointerup", (event) => {
    if (event.pointerId !== pointer?.id) return;
    const start = pointer;
    pointer = null;
    lastTouch = performance.now();
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 18) press(start.target, event, true);
  });
  function cancel(event) {
    if (event.pointerId === pointer?.id) pointer = null;
  }
  surface.addEventListener("pointercancel", cancel);
  surface.addEventListener("lostpointercapture", cancel);
  surface.addEventListener("click", (event) => {
    if (event.pointerType === "touch" || event.pointerType === "pen" || event.sourceCapabilities?.firesTouchEvents || !event.pointerType && event.detail > 0 && performance.now() - lastTouch < 750) return;
    const target = pick(event);
    if (target != null) press(target, event, false);
  });
}
const stateLabels = Object.freeze({
  idle: "待命",
  working: "工作中",
  needs: "需要你",
  paused: "已暫停",
  stopped: "已停止",
  crashed: "發生錯誤",
  stuck: "卡住",
  starting: "準備中",
  queued: "排隊中",
  missing: "不在名單",
  unknown: "狀態未知"
});
const mutedStates = /* @__PURE__ */ new Set(["paused", "stopped", "crashed", "stuck", "starting", "unknown"]);
function avatar(character) {
  const icon = element("span", "avatar-icon", [...character.name][0]);
  icon.setAttribute("aria-hidden", "true");
  const crop = content.artwork.avatars[character.id];
  const atlas = assets.get(content.artwork.atlas);
  if (crop && atlas) icon.replaceChildren(photoCanvas(atlas, "", crop));
  return icon;
}
function badge() {
  const mark = element("span", "badge", "！");
  mark.setAttribute("aria-label", "有待收回報");
  const art = content.artwork.layout.ui.alert;
  const image = art && assets.get(art.name);
  if (image) {
    mark.classList.add("art-badge");
    mark.replaceChildren(photoCanvas(image, "alert-icon"));
  }
  return mark;
}
const timeSlots = { morning: "早", noon: "午", evening: "傍晚", night: "夜" };
const periodNames = { morning: "早上", noon: "中午", evening: "傍晚", night: "夜晚" };
function localTimeSlot(hour = (/* @__PURE__ */ new Date()).getHours()) {
  if (hour < 5 || hour >= 19) return "night";
  if (hour < 11) return "morning";
  if (hour < 16) return "noon";
  return "evening";
}
function locationBackground(location, timeSlot, hasImage = (name) => assets.hasOriginal(name) && !assets.failed(name)) {
  const variant = timeSlot === "night" ? location?.nightBackground : timeSlot === "evening" ? location?.eveningBackground : null;
  return variant && hasImage(variant) ? variant : location?.background;
}
const canMeet = (person) => Boolean(person?.npc || person?.memberId);
function errandTimeLabel(seconds) {
  return seconds < 60 ? "不到 1 分鐘" : `約 ${Math.ceil(seconds / 60)} 分鐘`;
}
const mainWorld = document.getElementById("content")?.dataset.mainWorld || "main-world";
const locationWorld = (location) => location?.worldId ?? mainWorld;
function regionIsOpen(region, data) {
  return Boolean(region && !region.locked && (!region.unlockStory || hasCompletedStory(data, region.unlockStory)));
}
function readCharacterCasting(raw, characters) {
  if (!raw || typeof raw.assignments !== "object" || !raw.assignments || Array.isArray(raw.assignments)) return null;
  const validAgent = (agent) => typeof agent === "string" && agent.length > 0 && agent.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(agent);
  const assignments = Object.fromEntries(Object.entries(raw.assignments).filter(([character, agent]) => Object.hasOwn(characters, character) && !characters[character].storyOnly && validAgent(agent)));
  return { assignments, reviewed: typeof raw.reviewed === "string" && raw.reviewed.length <= 65536 ? raw.reviewed : "" };
}
function castingRoomIssues(assignments, members) {
  const present = new Set(members.map((member) => member.id));
  const assigned = new Set(Object.values(assignments));
  const missing = [...assigned].filter((id) => !present.has(id)).sort();
  const unassigned = [...present].filter((id) => !assigned.has(id)).sort();
  return { missing, unassigned, signature: JSON.stringify([missing, unassigned]) };
}
function createWorld(content2, chosenOutfit = () => null, storyProgress = () => ({})) {
  const characters = Object.values(content2.characters).filter((person) => !person.storyOnly);
  let members = /* @__PURE__ */ new Map();
  let mode = "live";
  const visitCandidates = characters.filter((character) => character.idleVisit);
  const idleSince = /* @__PURE__ */ new Map();
  let questHolds = /* @__PURE__ */ new Map();
  let storyHolds = /* @__PURE__ */ new Map();
  const capacity = new Map(Object.keys(content2.locations).map((id) => [id, content2.idleStage?.rooms[id]?.slots.length ?? 0]));
  const reserved = new Map(Object.keys(content2.locations).map((id) => [
    id,
    (content2.idleStage?.rooms[id]?.slots ?? []).filter((slot) => Array.isArray(slot.allowedCharacters)).map((slot) => slot.allowedCharacters)
  ]));
  let cached;
  const invalidate = () => {
    cached = void 0;
  };
  function canHold(people, locationId, proposed = questHolds) {
    if (!locationOpen(locationId)) return false;
    return canReserveLocation(new Map([...proposed, ...storyHolds]), people, locationId, capacity.get(locationId));
  }
  function setQuestHolds(next) {
    const changed = next.size !== questHolds.size || [...next].some(([id, location]) => questHolds.get(id) !== location);
    if (!changed) return false;
    questHolds = next;
    invalidate();
    return true;
  }
  const away = /* @__PURE__ */ new Map();
  const movement = /* @__PURE__ */ new Map();
  // Why a character cannot be sent anywhere now (null: it can). Its agent asks during its turn, so working is fine.
  const movementRefusal = (person) => !person ? "找不到這個角色" : !["idle", "working"].includes(person.state) ? `你目前的狀態（${stateLabels[person.state] ?? person.state}）不能讓角色移動` : !locationFor(person) ? "角色現在不在任何地點" : movement.get(person.id)?.kind === "errand" ? "角色正在跑腿：先取消跑腿" : storyHolds.has(person.id) ? "角色正在劇情裡：劇情結束才能移動" : questHolds.has(person.id) ? "角色被任務留在原地：任務結束才能移動" : null;
  const place = { worldId: mainWorld, regionId: null, locationId: null, buildingId: null, portalVisit: null, timeSlot: "morning" };
  const setMembers = (list) => {
    if (!Array.isArray(list)) return;
    members = new Map(list.filter((m) => typeof m?.id === "string").map((m) => [m.id, m]));
    // A character whose agent left the room stops following the player.
    for (const [id, move] of movement) {
      const character = content2.characters[id];
      if (move.kind === "follow" && (!character || !members.has(agentId(character)))) movement.delete(id);
    }
    invalidate();
  };
  const setState = (id, state) => {
    const member = members.get(id);
    if (!member || member.state === state || !Object.hasOwn(stateLabels, state)) return;
    members.set(id, { ...member, state });
    startWaitingErrands();
    invalidate();
  };
  let casting = null;
  const actingCharacters = /* @__PURE__ */ new Map();
  const talkLocations = /* @__PURE__ */ new Map();
  const workRouteResumeMs = 2500;
  const roster = () => [...members.values()];
  const agentId = (character) => !agentAllowed(character.id) ? void 0 : mode === "demo" ? character.demoAgentId : casting ? casting.assignments[character.id] : character.agentId;
  const defaults = () => Object.fromEntries(characters.flatMap((character) => {
    const agent = mode === "demo" ? character.demoAgentId : character.agentId;
    return agent ? [[character.id, agent]] : [];
  }));
  const setCasting = (value) => {
    const previous = new Map(characters.map((character) => [character.id, agentId(character)]));
    casting = readCharacterCasting(value, content2.characters);
    for (const id of /* @__PURE__ */ new Set([...movement.keys(), ...talkLocations.keys()])) {
      const character = content2.characters[id];
      if (character && (previous.get(id) !== agentId(character) || !members.has(agentId(character)))) {
        movement.delete(id);
        talkLocations.delete(id);
      }
    }
    invalidate();
  };
  const getCasting = () => casting;
  const character = (id) => {
    if (!Object.hasOwn(content2.characters, id)) return null;
    const character = content2.characters[id];
    const member = members.get(agentId(character));
    const npc = mode === "live" ? !member : character.npc || !member;
    let state = npc ? "idle" : Object.hasOwn(stateLabels, member.state) ? member.state : "unknown";
    const sharing = member && mode === "live" && ["working", "queued"].includes(state) && characters.some((other) => other.id !== id && agentId(other) === member.id);
    if (sharing && actingCharacters.get(member.id) !== id) state = "idle";
    return { ...character, npc, chosenOutfit: chosenOutfit(id), memberId: member?.id, state };
  };
  const regionOpen = (id) => regionIsOpen(content2.regions[id], storyProgress()) || Boolean(content2.regions[id]?.publicLocations?.length);
  const locationOpen = (id) => {
    const location = content2.locations[id];
    if (!location) return false;
    if (!location.regionId) return true;
    const region = content2.regions[location.regionId];
    return regionIsOpen(region, storyProgress()) || Boolean(region?.publicLocations?.includes(id));
  };
  const residence = (person, context) => person.residences?.findLast(({ when }) => requirementsMet(when, storyProgress(), context))?.locationId;
  const errandTravelMs = 2e3;
  // An errand sent during its agent's turn waits until the agent has answered: its clock starts when the character sets out.
  const errandTimes = (start, duration) => ({ arrives: start + errandTravelMs, leaves: start + errandTravelMs + duration, expires: start + 2 * errandTravelMs + duration });
  const startWaitingErrands = (now = Date.now()) => {
    let started = false;
    for (const [id, move] of movement) {
      if (move.kind !== "errand" || !move.waiting || character(id)?.state === "working") continue;
      Object.assign(move, { waiting: false }, errandTimes(now, move.duration));
      started = true;
    }
    return started;
  };
  function errandPhase(move, now = Date.now()) {
    if (now < move.arrives) return "outbound";
    if (now < move.leaves) return "doing";
    return "returning";
  }
  function placements(context = place) {
    const current = context === place;
    const data = storyProgress();
    const key = `${context.worldId}/${context.regionId}/${context.locationId}/${context.timeSlot}`;
    const now = Date.now();
    if (current && cached?.data === data && cached.key === key && now < cached.until) return cached.result;
    let until = Infinity;
    const rows = [];
    const period = context.timeSlot;
    const activeVisits = Object.entries(content2.locationVisits?.rules ?? {}).filter(([, rule]) => rule.timeSlots.includes(period)).map(([id, rule]) => [id, { ...rule, destinations: rule.destinations.filter((site) => locationOpen(site.locationId)) }]);
    const { forced, movement: travelling, schedule, routine, visit, home } = positionPriority;
    for (const { id } of characters) {
      const person = character(id);
      if (!canMeet(person) || openingHides(id) || person.absent?.includes(period)) continue;
      const choices = [];
      const add = (where, priority) => {
        if (locationOpen(where)) choices.push({ where, priority });
      };
      const held = storyHolds.get(id) ?? questHolds.get(id);
      add(held, forced);
      const move = movement.get(id);
      if (person.state !== "queued") {
        const guest = context.worldId !== mainWorld && context.portalVisit?.guestIds.includes(id);
        if (guest && person.state === "idle") add(context.locationId, travelling);
        const speaking = talkLocations.get(id);
        if (speaking && speaking.expires > now) until = Math.min(until, speaking.expires);
        // A character following the player stays with the player while its agent answers.
        if (person.state === "working" && !(move?.kind === "follow" && move.expires > now)) add(speaking?.expires > now ? speaking.where : person.workLocationId, travelling);
        else if (move?.expires > now) {
          until = Math.min(until, move.expires);
          if (move.kind === "errand") {
            until = Math.min(until, ...[move.arrives, move.leaves].filter((stamp) => stamp > now));
            if (errandPhase(move, now) === "doing") add(move.where, travelling);
          } else {
            const following = move.kind === "follow" && context.locationId && locationWorld(content2.locations[move.where]) === context.worldId;
            if (following && current) move.where = context.locationId;
            add(following ? context.locationId : move.where, travelling);
          }
        }
        const inTransit = move?.kind === "errand" && move.expires > now && errandPhase(move, now) !== "doing";
        if (!inTransit && person.state !== "working") {
          const plan = content2.characterRoutines?.characters[id];
          const fixed = person.schedule?.[period];
          add(residence(person, context), schedule);
          if (fixed !== plan?.retiredSchedule?.[period]) add(fixed, schedule);
          for (const where of weightedRoutineLocations(plan, id, data.day ?? "", period)) add(where, routine);
          if (!plan?.routineOnly) {
            add(away.get(id), visit);
            if (person.state === "idle") {
              const school = content2.characterDatabase?.people[id]?.school;
              for (const [ruleId, rule] of activeVisits) {
                add(scheduledVisit(ruleId, rule, id, school, data.day ?? "", period), visit);
              }
            }
            add(person.homeLocationId, home);
          }
        }
      }
      rows.push({ id, choices });
    }
    const result = allocateLocationPlaces(rows, capacity, data.day ?? "", context.timeSlot, reserved);
    if (current) cached = { data, key, until, result, rooms: /* @__PURE__ */ new Map() };
    return result;
  }
  const locationFor = (person, period = place.timeSlot) => person ? placements(period === place.timeSlot ? place : { ...place, timeSlot: period }).placed.get(person.id) ?? null : null;
  const atLocation = (id) => {
    if (!id) return [];
    const { attendance } = placements();
    const room = content2.idleStage.rooms[id];
    const people = (attendance.get(id) ?? []).map((personId) => {
      const person = character(personId);
      const appearance = resolveLocationOutfit(content2, person, id);
      return { ...person, appearance, idleImage: appearance.idleImage };
    });
    if (!people.length) return people;
    const background = locationBackground(content2.locations[id], place.timeSlot);
    const signature = JSON.stringify([background, people.map(({ id: id2, idleImage }) => [id2, idleImage])]);
    let ready = cached.rooms.get(id);
    if (ready?.signature !== signature) {
      const stage = content2.idleStage;
      const projections = assignIdleCharacters(
        room,
        people,
        /* @__PURE__ */ new Map(),
        stage.sprites,
        content2.characterDatabase?.people ?? {},
        room.backgrounds[background]?.occluders ?? [],
        stage.referenceCm
      );
      ready = { signature, projections };
      cached.rooms.set(id, ready);
    }
    return people.map((person) => ({ ...person, station: ready.projections.get(person.id) }));
  };
  const updateVisits = (gameTime, pending) => {
    let changed = false;
    for (const { id, idleVisit: visit } of visitCandidates) {
      let destination;
      const person = character(id);
      if (person.state === "idle" && !pending(id)) {
        if (!idleSince.has(id)) idleSince.set(id, gameTime);
        const elapsedSeconds = (gameTime - idleSince.get(id)) / 1e3;
        const period = visit.afterSeconds + visit.staySeconds;
        if (elapsedSeconds % period >= visit.afterSeconds) {
          const alternate = Math.floor(elapsedSeconds / period) % 2 === 1;
          destination = alternate ? visit.alternateLocationId ?? visit.locationId : visit.locationId;
        }
      } else idleSince.delete(id);
      if (destination === away.get(id)) continue;
      if (destination) away.set(id, destination);
      else away.delete(id);
      changed = true;
    }
    if (changed) invalidate();
    return changed;
  };
  const unbound = () => {
    const known = new Set(characters.map(agentId));
    return [...members.values()].filter((member) => !known.has(member.id));
  };
  const addCharacter = (person, order = []) => {
    if (person.storyOnly || characters.some(({ id }) => id === person.id)) return;
    const rank = (id) => {
      const at2 = order.indexOf(id);
      return at2 < 0 ? Infinity : at2;
    };
    const at = characters.findIndex(({ id }) => rank(id) > rank(person.id));
    characters.splice(at < 0 ? characters.length : at, 0, person);
    if (person.idleVisit) visitCandidates.push(person);
    invalidate();
  };
  return {
    place,
    characters,
    character,
    unbound,
    atLocation,
    locationFor,
    updateVisits,
    setMembers,
    setState,
    roster,
    defaults,
    getCasting,
    setCasting,
    addCharacter,
    focusAgent(agent, id) {
      if (this.byMember(agent, id) && actingCharacters.get(agent) !== id) {
        actingCharacters.set(agent, id);
        invalidate();
      }
    },
    holdWorkRoute(agent, id) {
      const where = locationFor(this.byMember(agent, id));
      if (where) {
        talkLocations.set(id, { where, expires: Infinity });
        invalidate();
      }
    },
    releaseWorkRoute(id) {
      const route = talkLocations.get(id);
      if (route?.expires === Infinity) {
        route.expires = Date.now() + workRouteResumeMs;
        invalidate();
      }
    },
    canHold,
    setQuestHolds,
    regionOpen,
    locationOpen,
    // Asked by the character's agent, during its turn (the room shows it working) or after it (idle).
    // Returns true, or the reason it cannot be done in words the agent can pass on.
    moveActor(person, kind, destination) {
      const refused = movementRefusal(person);
      if (refused) return refused;
      const current = locationFor(person);
      if (kind === "follow" && current !== place.locationId) return "角色和玩家不在同一個地點：要在同一個地點才能跟著走";
      const where = kind === "go_to" ? destination : current;
      if (!where || !locationOpen(where)) return "那個地點現在去不了";
      if (locationWorld(content2.locations[where]) !== locationWorld(content2.locations[current])) return "那個地點在另一個世界，走不過去";
      // Following lasts until the agent sends the character elsewhere (stay, go_to, an errand) or leaves the room.
      movement.set(person.id, { kind, where, expires: kind === "follow" ? Infinity : Date.now() + 9e4 });
      invalidate();
      return true;
    },
    startErrand(person, { locationId, description, durationSeconds }) {
      const refused = movementRefusal(person);
      if (refused) return refused;
      const origin = locationFor(person);
      if (origin === locationId) return "角色已經在那個地點了";
      if (!locationOpen(locationId)) return "那個地點現在去不了";
      if (locationWorld(content2.locations[origin]) !== locationWorld(content2.locations[locationId])) return "那個地點在另一個世界，走不過去";
      const duration = durationSeconds * 1e3, waiting = person.state === "working";
      movement.set(person.id, { kind: "errand", origin, where: locationId, description, duration, waiting, phase: "outbound", ...errandTimes(waiting ? Infinity : Date.now(), duration) });
      invalidate();
      return true;
    },
    cancelErrand(id) {
      const move = movement.get(id);
      if (move?.kind !== "errand" || errandPhase(move) === "returning") return false;
      if (move.waiting) {
        // Not set out yet: she simply stays.
        movement.delete(id);
        invalidate();
        return true;
      }
      const now = Date.now();
      Object.assign(move, { arrives: now, leaves: now, expires: now + errandTravelMs, phase: "returning" });
      invalidate();
      return true;
    },
    clearActorMove(id) {
      if (!movement.delete(id)) return false;
      invalidate();
      return true;
    },
    actorMove(id) {
      const move = movement.get(id);
      const now = Date.now();
      if (!move || move.expires <= now) return null;
      if (move.kind === "errand") {
        const phase = errandPhase(move, now);
        const until = phase === "outbound" ? move.arrives : phase === "doing" ? move.leaves : move.expires;
        return { kind: move.kind, phase, locationId: move.where, description: move.description, remaining: Math.ceil((move.waiting ? errandTravelMs : until - now) / 1e3) };
      }
      return { kind: move.kind, remaining: Number.isFinite(move.expires) ? Math.ceil((move.expires - now) / 1e3) : 0 };
    },
    expireActorMoves() {
      let changed = false;
      const now = Date.now();
      if (startWaitingErrands(now)) changed = true;
      for (const [id, location] of talkLocations) {
        if (location.expires <= now) {
          talkLocations.delete(id);
          changed = true;
        }
      }
      for (const [id, move] of movement) {
        if (move.expires <= now) {
          if (move.kind === "errand") movement.set(id, { kind: "stay", where: move.origin, expires: now + 9e4 });
          else movement.delete(id);
          changed = true;
        } else if (move.kind === "errand") {
          const phase = errandPhase(move, now);
          const timeLabel = errandTimeLabel(this.actorMove(id).remaining);
          if (move.phase !== phase || move.timeLabel !== timeLabel) {
            Object.assign(move, { phase, timeLabel });
            changed = true;
          }
        }
      }
      if (changed) invalidate();
      return changed;
    },
    setStoryHolds(people, location) {
      storyHolds = new Map(people.map((id) => [id, location]));
      invalidate();
    },
    byMember(id, characterId) {
      if (!members.has(id)) return null;
      if (characterId !== void 0) {
        const entry = Object.hasOwn(content2.characters, characterId) ? content2.characters[characterId] : null;
        return entry && !entry.storyOnly && agentId(entry) === id ? character(characterId) : null;
      }
      const matches = characters.filter((character) => agentId(character) === id);
      return matches.length === 1 ? character(matches[0].id) : null;
    },
    charactersForMember(id) {
      return members.has(id) ? characters.filter((entry) => agentId(entry) === id).map((entry) => character(entry.id)) : [];
    },
    setMode(value) {
      mode = value;
      invalidate();
    },
    get mode() {
      return mode;
    }
  };
}
function renderMap(host, content2, world, { overview, areaMaps, buildingMaps, dungeonMaps, selectedRegion, pending, hasEvent }) {
  const { worldId, regionId, locationId, buildingId } = world.place;
  if (regionId || worldId !== mainWorld) overview.suspend();
  for (const [id, map2] of areaMaps) if (id !== regionId || locationId || buildingId) map2.suspend();
  for (const [id, map2] of buildingMaps) if (id !== buildingId || locationId) map2.suspend();
  for (const [id, map2] of dungeonMaps) if (id !== worldId || locationId) map2.suspend();
  const heading = element("h1", "stage-heading", content2.buildings?.[buildingId]?.name ?? content2.regions[regionId]?.name ?? "世界地圖");
  if (locationId) {
    host.replaceChildren();
    return;
  }
  if (worldId === mainWorld && !regionId) {
    overview.render(host, heading, { pending, selectedRegion, timeSlot: world.place.timeSlot });
    return;
  }
  const map = worldId === mainWorld ? buildingId ? buildingMaps.get(buildingId) : areaMaps.get(regionId) : dungeonMaps.get(worldId);
  map?.render(host, worldId === mainWorld ? heading : null, world.place.timeSlot, (id) => {
    const people = world.atLocation(id);
    const hasStory = hasEvent(id);
    const hasReport = world.characters.some(({ id: personId }) => {
      const person = world.character(personId);
      return person.memberId && pending(personId) && world.locationFor(person) === id;
    });
    const atlas = assets.get(content2.artwork.atlas);
    const alert = content2.artwork.layout.ui.alert?.name;
    return {
      key: JSON.stringify([people.map(({ id: id2 }) => id2), hasStory, hasReport, Boolean(atlas), Boolean(alert && assets.get(alert))]),
      draw() {
        const avatars = people.map((person) => {
          const icon = avatar(person);
          icon.removeAttribute("aria-hidden");
          icon.setAttribute("role", "img");
          icon.setAttribute("aria-label", person.name);
          icon.title = person.name;
          return icon;
        });
        if (hasStory) {
          const event = element("span", "location-event", "◆");
          event.setAttribute("role", "img");
          event.setAttribute("aria-label", "有事件");
          event.title = "有事件";
          avatars.push(event);
        }
        if (hasReport) avatars.push(badge());
        return avatars;
      }
    };
  });
}
