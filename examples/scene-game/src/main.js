// Game scene runtime: main.
const content = JSON.parse(document.getElementById("content").textContent);
const bridge = window.AgendScene && createAgend(window.AgendScene);
const world = createWorld(content, (id) => progress.outfit(id), () => progress.data);
const gameBar = document.getElementById("game-bar");
const locationMenu = document.getElementById("location-menu");
const gameMenu = document.getElementById("location-menu-contents");
const castingDialog = document.getElementById("character-casting");
const castingButton = document.getElementById("character-casting-button");
const castingNotices = document.getElementById("character-casting-notices");
const castingSearch = document.getElementById("character-casting-search");
const castingFilter = document.getElementById("character-casting-filter");
const castingList = document.getElementById("character-casting-list");
const castingStatus = document.getElementById("character-casting-status");
let castingDraft;
let castingContinuation;
const interactionCharacter = /* @__PURE__ */ new Map();
const errandCharacter = /* @__PURE__ */ new Map();
const pendingCharacterNotices = [];
let interactionNotices = /* @__PURE__ */ new Set();
const routeBack = document.getElementById("route-back");
const routePlace = document.getElementById("route-place");
const worldReturn = document.getElementById("world-return");
const worldTransition = document.getElementById("world-transition");
const titleScreen = document.getElementById("title-screen");
const startButton = document.getElementById("new-start");
const continueButton = document.getElementById("continue-start");
const view = document.getElementById("view");
const outsideNav = element("nav", "outside-navigation");
outsideNav.setAttribute("aria-label", "校外商店區導覽");
outsideNav.hidden = true;
document.getElementById("game").append(outsideNav);
let outsideNavKey;
const stage = document.getElementById("stage");
const trainArrows = element("nav", "image-layer train-arrows");
trainArrows.setAttribute("aria-label", "車廂導覽");
trainArrows.hidden = true;
stage.append(trainArrows);
const canvas = document.getElementById("backdrop");
const timeStatus = document.getElementById("time-status");
const timeNotice = document.getElementById("time-notice");
const timeOverride = document.getElementById("time-override");
const passTimeConfirm = document.getElementById("pass-time-confirm");
const cycleButton = document.getElementById("task-cycle-settings");
const cycleDialog = document.getElementById("task-cycle-dialog");
const guide = document.getElementById("welcome-guide");
const phoneHost = document.getElementById("phone");
const phoneButton = document.getElementById("phone-button");
const questButton = document.getElementById("quest-button");
const memoryButton = document.getElementById("memory-button");
const gameReadingButton = document.getElementById("reading-settings-game");
const readingDialog = document.getElementById("reading-preferences");
const rotatePhone = matchMedia("(pointer: coarse) and (orientation: portrait) and (max-width: 760px)");
const saveButton = document.getElementById("save-button");
const quickSaveButton = document.getElementById("quick-save-button");
const saveSlots = document.getElementById("save-slots");
const saveStatus = document.getElementById("save-status");
const packStatus = document.getElementById("pack-status");
const titlePackStatus = document.getElementById("title-pack-status");
const notice = document.getElementById("notice");
const storyResponse = document.getElementById("story-response");
const storyHost = document.getElementById("story-player");
const minigameHost = document.getElementById("minigame");
const wardrobeHost = document.getElementById("wardrobe");
const portrait = document.getElementById("portrait");
const showLocationPanel = createLocationPanel(portrait);
const missingPacks = /* @__PURE__ */ new Set();
const assets = createAssets(bridge, content.artwork, scheduleRender, (name) => {
  if (missingPacks.has(name)) return;
  missingPacks.add(name);
  announce(`「${name}」的素材暫時讀不到，離開後可再試一次。`);
});
const overview = createWorldOverview(content, world, chooseRegion, warmRegion);
const battleEntrance = content.battleBalance?.entrance;
const areaMaps = new Map(Object.entries(content.artwork.layout.regionLocations).map(([id, sites]) => [id, createRegionOverview(content.regions[id], sites.filter((site) => !site.battle), navigate, { openBuilding })]));
const buildingMaps = new Map(Object.values(content.buildings).flatMap((building) => {
  if (building.menu) return [[building.id, createBuildingMenu(building, navigate)]];
  const sites = content.artwork.layout.buildingLocations?.[building.id];
  return sites ? [[building.id, createRegionOverview({ ...building, id: building.regionId }, sites, navigate)]] : [];
}));
let battleMapImage;
function enableBattleMap() {
  const { regionId, name, center } = battleEntrance;
  const special = content.artwork.layout.operationsLocations;
  const sites = special ?? content.artwork.layout.regionLocations[regionId];
  if (!sites) return;
  const points = sites.some((site) => site.battle) ? sites : [...sites, { id: "battle-hub", name, center, battle: true }];
  battleMapImage = special ? battleEntrance.mapImage : void 0;
  const region = battleMapImage ? { ...content.regions[regionId], mapImage: battleMapImage } : content.regions[regionId];
  areaMaps.set(regionId, createRegionOverview(region, points, navigate, {
    openBuilding,
    openBattle: () => openBattle(view.querySelector(".battle-map-entrance")),
    battleUnlocked: () => battle.unlocked()
  }));
}
const dungeonMaps = new Map(Object.values(content.worlds).filter(({ mapMode }) => mapMode === "locations").map((pack) => [pack.id, createDungeonOverview(pack, navigate)]));
let worldTransfer = null;
let worldRecovery = null;
const clock = gameClock();
const save = createSave(bridge, ({ label, error }) => {
  if (saveStatus.textContent !== label) saveStatus.textContent = label;
  saveStatus.title = error;
  saveStatus.dataset.error = String(Boolean(error));
  battle.refreshSave();
});
const trueNames = /* @__PURE__ */ new Map();
let namesReady = false;
function hideUnmetNames() {
  if (typeof content.pack?.unmetNames !== "string") return;
  for (const [id, person] of Object.entries(content.characters)) {
    for (const [key, record] of [[id, person], ["db/" + id, content.characterDatabase?.people?.[id]]]) {
      if (typeof record?.name !== "string" || Object.getOwnPropertyDescriptor(record, "name")?.get) continue;
      trueNames.set(key, record.name);
      Object.defineProperty(record, "name", {
        enumerable: true,
        configurable: true,
        get: () => namesReady && progress.knows(id) ? trueNames.get(key) : content.pack.unmetNames
      });
    }
  }
}
hideUnmetNames();
const trueName = (person) => trueNames.get(person.id) ?? person.name;
const progress = createProgress(save, world, clock, (id, level) => {
  levelUp.enqueue(id, level);
  scheduleRender();
});
namesReady = true;
const levelUp = createLevelUp(document.getElementById("level-up"), content, world, clock);
const battle = createBattleHub(document.getElementById("battle-hub"), {
  content,
  progress,
  save,
  completedStory: (id) => progress.data.stories?.[id]?.completed === true,
  backgroundFor: (mission) => mission.arenaImage ?? locationBackground(content.locations[mission.locationId], world.place.timeSlot),
  onExit(origin, spent) {
    if (spent) advanceExhausted();
    render();
    (origin?.isConnected ? origin : phoneHost.querySelector(".battle-phone-app") ?? phoneButton).focus({ preventScroll: true });
  }
});
function openBattle(origin) {
  if (!ready || atTitle || dialogue || requestedTalk || phoneTalk || worldTransfer || story.active || minigames.active || wardrobe.active || memories.active) return;
  if (battle.open(origin)) render();
}
const quests = createQuests(content, world, progress);
const dailyRequests = createDailyRequests(content, world, progress);
const interactions = createInteractions(content, world, progress, quests);
const minigames = createMinigames(minigameHost, {
  content,
  world,
  progress,
  quests,
  clock,
  refresh() {
    updateClock();
    render();
  }
});
const wardrobe = createWardrobe(wardrobeHost, {
  content,
  world,
  progress,
  refresh: render,
  feedback: (message) => announce(message, 3400, "panel")
});
const phone = createPhone(phoneHost, phoneButton, {
  content,
  world,
  progress,
  quests,
  dailyRequests,
  minigames,
  launchMinigame,
  cycleButton,
  collectReport: (id) => collectReport(id, true),
  feedback: announce,
  refresh() {
    updateClock();
    render();
  },
  goQuestTarget,
  goAppointment,
  completedStory: (id) => story.completed().some((pack) => pack.id === id),
  askPassTime,
  openBattle,
  battleAvailable: battle.available,
  battleUnlocked: battle.unlocked,
  canPhoneTalk: (character) => hostPhoneTalk && Boolean(character?.memberId),
  onClose() {
    if (!world.place.locationId) {
      advanceExhausted();
      render();
    }
  },
  openStory(id) {
    if (dialogue || story.active || minigames.active || wardrobe.active || !story.available().some((pack) => pack.id === id)) return false;
    if (phoneTalk?.sent) {
      if (!progress.spendAction()) return false;
      phoneTalk.sent = false;
    }
    if (!progress.canAct) {
      announce("本時段行動已用完。");
      return false;
    }
    phoneHost.hidden = true;
    return story.open(id);
  }
});
const reading = createReadingPreferences((preferences) => {
  if (ready) progress.edit((next) => {
    next.readingPreferences = preferences;
  });
}, updateClock);
const story = createStoryPlayer(storyHost, {
  content,
  world,
  progress,
  quests,
  clock,
  reading,
  refresh: render,
  feedback: announce,
  canLaunch: (id, location, data) => minigames.canStart(id, true, location, data),
  launch: (id, onReturn) => launchMinigame(id, true, onReturn),
  followUp({ speakerId, text }) {
    queueSpeech({ id: speakerId, line: text, standalone: true });
    render();
  }
});
const memories = createMemoryGallery(document.getElementById("memory-gallery"), {
  content,
  completed: () => story.completed(),
  replay: (id) => story.open(id, true),
  onOpen: render,
  onClose: (replayed) => {
    if (!replayed) locationMenu.focus({ preventScroll: true });
    scheduleRender();
  }
});
let atTitle = true;
let selected = null;
let ready = false;
let visible = true;
let scheduled = false;
let painted = null;
let paintedWidth = 0;
let dialogue = null;
let lastTalkDock;
let reaction = null;
let faceEmote = null;
const speech = [];
let requestedTalk = null;
let faceTalkRequest = 0;
let hostPhoneTalk = false;
let phoneTalk = null;
let phoneRequestNumber = 0;
let phoneRetry;
let sceneActionsEnabled = false;
const sceneActionRequests = /* @__PURE__ */ new Map();
// The last action each agent was refused, and why (shown as last_refusal; a later success clears it).
const sceneRefusals = /* @__PURE__ */ new Map();
let shownStanding = null;
let faceSubmenu = null;
let noticeTimer;
let timeNoticeTimer;
let activeGift = null;
let sceneActivity = false;
let selectedRegion = null;
let regionSelectionTimer;
let passTimeEntry;
let nextOpening = null;
let liveMode = false;
const openingSwitchBox = document.getElementById("opening-switches");
function syncOpeningSwitches() {
  const switches = currentSwitches();
  openingSwitchBox.hidden = !switches;
  for (const input of openingSwitchBox.querySelectorAll("[data-opening-switch]")) {
    const name = input.dataset.openingSwitch;
    input.closest("label").hidden = !switches || !Object.hasOwn(switches, name);
    input.checked = Boolean(switches) && openingSwitchOn(name);
  }
}
openingSwitchBox.addEventListener("change", (event) => {
  const name = event.target.dataset?.openingSwitch;
  if (!currentSwitches() || !Object.hasOwn(currentSwitches(), name ?? "")) return;
  const on = event.target.checked;
  if (!progress.edit((next) => {
    next.openingSwitches = { ...isRecord(next.openingSwitches) ? next.openingSwitches : {}, [name]: on };
  })) {
    event.target.checked = !on;
    return;
  }
  syncOpeningControls();
  render();
});
function syncOpeningControls() {
  const locked = openingLocked();
  castingButton.hidden = !liveMode || !openingAllows("agent");
  syncOpeningSwitches();
  questButton.hidden = locked;
  memoryButton.hidden = locked;
  world.setCasting(progress.data.agentCasting);
}
function scheduleRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    render();
  });
}
new ResizeObserver(() => {
  const viewportWidth = stage.clientWidth;
  const viewportHeight = stage.clientHeight;
  const width = Math.min(viewportWidth, viewportHeight * 16 / 9);
  const coverWidth = Math.max(viewportWidth, viewportHeight * 16 / 9);
  stage.style.setProperty("--scene-width", `${coverWidth}px`);
  stage.style.setProperty("--scene-height", `${coverWidth * 9 / 16}px`);
  const shape = viewportWidth / viewportHeight;
  stage.classList.toggle("compact-title", shape < 1.3 || shape > 2.4);
  stage.style.setProperty("--art-width", `${width}px`);
  stage.style.setProperty("--art-height", `${width * 9 / 16}px`);
  const phoneWidth = Math.min(360, stage.clientWidth * 0.93, stage.clientHeight * 0.97 * 360 / 640);
  stage.style.setProperty("--phone-width", `${phoneWidth}px`);
  if (ready && !atTitle) scheduleRender();
}).observe(stage);
function announce(text, duration = 3400, position = "default") {
  clearTimeout(noticeTimer);
  notice.textContent = text;
  notice.dataset.position = position;
  notice.hidden = false;
  if (duration) noticeTimer = setTimeout(() => {
    notice.hidden = true;
  }, duration);
}
function announceTime(text) {
  clearTimeout(timeNoticeTimer);
  timeNotice.textContent = text;
  timeNoticeTimer = setTimeout(() => {
    timeNotice.textContent = "";
  }, 3400);
}
function dismissGuide() {
  if (guide.hidden) return;
  guide.hidden = true;
  progress.edit((next) => {
    next.welcomeSeen = true;
  });
}
storyResponse.addEventListener("click", () => {
  reaction = null;
  render();
});
for (const id of ["welcome-close", "welcome-skip"]) document.getElementById(id).addEventListener("click", dismissGuide);
phoneButton.addEventListener("click", dismissGuide);
locationMenu.addEventListener("click", () => {
  if (gameMenu.open || atTitle || dialogue) return;
  if (!phoneHost.hidden) phone.close();
  updateCastingNotices();
  gameMenu.showModal();
  locationMenu.setAttribute("aria-expanded", "true");
  requestAnimationFrame(markMoreMenu);
});
function markMoreMenu() {
  gameMenu.classList.toggle("has-more", gameMenu.scrollTop + gameMenu.clientHeight < gameMenu.scrollHeight - 4);
}
gameMenu.addEventListener("scroll", markMoreMenu, { passive: true });
addEventListener("resize", () => {
  if (gameMenu.open) markMoreMenu();
});
castingNotices.addEventListener("click", () => {
  const index = pendingCharacterNotices.findIndex((notice3) => !activeCharacterNotice(notice3.id) && world.byMember(notice3.id, notice3.characterId));
  if (index === -1) return;
  const [notice2] = pendingCharacterNotices.splice(index, 1);
  sendCharacterNotice(notice2);
  updateCastingNotices();
});
castingButton.addEventListener("click", () => {
  if (dialogue || requestedTalk || phoneTalk) return;
  gameMenu.close();
  openCharacterCasting();
});
castingSearch.addEventListener("input", paintCharacterCasting);
castingFilter.addEventListener("change", paintCharacterCasting);
castingDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  saveCharacterCasting(false);
});
document.getElementById("character-casting-save").addEventListener("click", () => saveCharacterCasting(true));
document.getElementById("character-casting-skip").addEventListener("click", () => saveCharacterCasting(false));
document.getElementById("game-menu-close").addEventListener("click", () => gameMenu.close());
gameMenu.addEventListener("close", () => {
  locationMenu.setAttribute("aria-expanded", "false");
  if (!castingDialog.open && !memories.active && phoneHost.hidden && !atTitle) locationMenu.focus({ preventScroll: true });
});
questButton.addEventListener("click", () => {
  gameMenu.close();
  dismissGuide();
  phone.openTab("quests");
});
memoryButton.addEventListener("click", () => {
  gameMenu.close();
  dismissGuide();
  memories.open();
});
document.getElementById("game-title-return").addEventListener("click", () => returnToTitle());
routeBack.addEventListener("click", () => {
  const { locationId, regionId, buildingId } = world.place;
  if (locationId) navigate(regionId, content.locations[locationId]?.lobbyId ?? carriageRouteFor(locationId)?.parent ?? content.locations[locationId]?.outsideParent ?? null, buildingId);
  else if (buildingId) navigate(regionId);
  else if (regionId) navigate();
});
worldReturn.addEventListener("click", () => {
  if (world.place.worldId === mainWorld) return;
  const visit = world.place.portalVisit;
  const gateway = content.gateways[visit?.gatewayId];
  const destination = [visit?.origin, gateway?.fallbackReturn].find((entry) => entry?.worldId === mainWorld && validDestination(entry)) ?? { worldId: mainWorld };
  void transferWorld(destination, null);
});
document.getElementById("welcome-find").addEventListener("click", () => goQuestTarget(content.quests["find-resident"]));
function goQuestTarget(quest) {
  const target = quests.targetInfo(quest);
  if (!target?.open) return false;
  if (locationWorld(target.location) !== world.place.worldId) {
    const gateway = Object.values(content.gateways).find(({ to }) => to.worldId === locationWorld(target.location));
    if (world.place.worldId === mainWorld && gateway) {
      const origin = content.locations[gateway.from.locationId];
      announce(`請從${origin.name}進入${content.worlds[gateway.to.worldId].name}。`);
      return navigate(origin.regionId, origin.id) !== false;
    }
    announce("請先返回星象酒館，再前往任務地點。");
    return false;
  }
  return navigate(target.location.regionId, target.location.id) !== false;
}
let appointmentHold = null;
function releaseAppointmentHold() {
  if (!appointmentHold || story.active) return;
  appointmentHold = null;
  world.setStoryHolds([], null);
}
function appointmentPeriod(invite, people) {
  const order = Object.keys(timeSlots);
  const now = order.indexOf(world.place.timeSlot);
  const ahead = order.map((_, step) => order[(now + step) % order.length]).filter((slot) => invite.timeSlots.includes(slot));
  const here = (slot) => people.every((id) => world.locationFor(world.character(id), slot) === invite.locationId);
  const scheduled2 = ahead.find(here);
  return { slot: scheduled2 ?? ahead[0], hold: !scheduled2 };
}
function goAppointment(invite) {
  const location = content.locations[invite.locationId];
  const pack = content.stories[invite.storyId];
  if (!location || !pack || !world.locationOpen(location.id) || battle.active || story.active || minigames.active) return false;
  if (locationWorld(location) !== world.place.worldId) {
    const gateway = Object.values(content.gateways).find(({ to }) => to.worldId === locationWorld(location));
    announce(world.place.worldId === mainWorld && gateway ? `請從${content.locations[gateway.from.locationId].name}進入${content.worlds[gateway.to.worldId].name}。` : "請先返回星象酒館，再前往約定地點。");
    return false;
  }
  const people = [.../* @__PURE__ */ new Set([invite.characterId, ...pack.when?.presentCharacters ?? []])];
  const names = people.map((id) => content.characters[id].name).join("、");
  if (!people.every((id) => canMeet(world.character(id)))) {
    announce(`${names}現在無法赴約。`);
    return false;
  }
  releaseAppointmentHold();
  const { slot, hold } = appointmentPeriod(invite, people);
  if (!slot) return false;
  if (hold && !world.canHold(people, location.id)) {
    announce("約定地點目前無法碰面。");
    return false;
  }
  const before = world.place.timeSlot;
  for (let step = 0; world.place.timeSlot !== slot && step < 4; step++) if (!advancePeriod()) return false;
  if (world.place.timeSlot !== slot) return false;
  if (hold) {
    world.setStoryHolds(people, location.id);
    appointmentHold = location.id;
  }
  phoneHost.hidden = true;
  if (navigate(location.regionId, location.id) === false) {
    releaseAppointmentHold();
    return false;
  }
  const ready2 = story.available().some((entry) => entry.id === pack.id);
  if (ready2) showFaceSubmenu("story");
  const when = before === slot ? "" : `${periodNames[slot]}・`;
  announce(ready2 ? `${when}${names}在等你` : `${when}已到${location.name}`);
  return true;
}
function updateGuide() {
  if (guide.hidden || !content.quests["find-resident"]) return;
  const target = quests.targetInfo(content.quests["find-resident"]);
  const find = document.getElementById("welcome-find");
  document.getElementById("welcome-location").textContent = target.text;
  find.disabled = !target.open;
}
function canChooseRegion() {
  return !atTitle && !dialogue && !worldTransfer && world.place.worldId === mainWorld && !world.place.regionId && !story.active && !minigames.active && !wardrobe.active;
}
function warmRegion(id) {
  if (!canChooseRegion() || !world.regionOpen(id)) return;
  assets.warm(regionMapImage(id));
}
function chooseRegion(id, touch = false) {
  if (!canChooseRegion()) return;
  const region = content.regions[id];
  if (!region) return;
  clearTimeout(regionSelectionTimer);
  if (!world.regionOpen(id)) {
    announce(region.unlockHint ?? `${region.name}尚未開放。`);
    return;
  }
  warmRegion(id);
  if (touch && selectedRegion === id) {
    navigate(id);
    return;
  }
  selectedRegion = id;
  for (const pin of view.querySelectorAll(".region-pin")) {
    pin.setAttribute("aria-pressed", String(pin.dataset.regionId === id));
  }
  if (!touch) regionSelectionTimer = setTimeout(() => navigate(id), 220);
}
function validDestination({ worldId, locationId }) {
  if (!Object.hasOwn(content.worlds, worldId)) return false;
  if (!locationId) return true;
  const location = content.locations[locationId];
  return Boolean(location && locationWorld(location) === worldId && world.locationOpen(locationId));
}
function positionIn(destination, portalVisit = null) {
  const locationId = destination.locationId ?? null;
  const location = content.locations[locationId];
  return {
    worldId: destination.worldId,
    regionId: location?.regionId ?? null,
    locationId,
    buildingId: location?.buildingId ?? null,
    portalVisit
  };
}
function portalAvailable(gateway) {
  return world.place.worldId === gateway.from.worldId && world.place.locationId === gateway.from.locationId && requirementsMet(gateway.when, progress.data, world.place) && (gateway.when.companionIds ?? []).every((id) => world.actorMove(id)?.kind === "follow" && world.locationFor(world.character(id)) === world.place.locationId);
}
function worldMapImage(worldId) {
  return content.worlds[worldId]?.mapImage ?? content.world.mapImage;
}
function regionMapImage(regionId) {
  return regionId === battleEntrance?.regionId && battleMapImage || content.regions[regionId]?.mapImage;
}
function enterPortal(gateway) {
  if (!portalAvailable(gateway)) return false;
  const followers = world.characters.filter(({ id }) => world.actorMove(id)?.kind === "follow" && world.locationFor(world.character(id)) === gateway.from.locationId).map(({ id }) => id);
  return transferWorld(
    gateway.to,
    { gatewayId: gateway.id, origin: gateway.from, guestIds: [.../* @__PURE__ */ new Set([...followers, ...gateway.guestIds ?? []])] },
    () => portalAvailable(gateway)
  );
}
async function transferWorld(destination, portalVisit, stillAvailable = () => true) {
  if (worldTransfer || atTitle || dialogue || requestedTalk || story.active || wardrobe.active || minigames.active || !validDestination(destination)) return false;
  const next = positionIn(destination, portalVisit);
  const images = [worldMapImage(next.worldId), locationBackground(content.locations[next.locationId], world.place.timeSlot)].filter(Boolean);
  const entering = destination.worldId !== mainWorld;
  phoneHost.hidden = true;
  clearTimeout(regionSelectionTimer);
  worldTransfer = images;
  worldTransition.textContent = entering ? `前往${content.worlds[next.worldId].name}` : "返回星象酒館";
  worldTransition.hidden = false;
  updateInputLock();
  render();
  const start = performance.now();
  const delay = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300;
  let status;
  try {
    while (performance.now() - start < 12500) {
      if (images.some((name) => !assets.has(name) || assets.failed(name))) break;
      if (images.every((name) => assets.get(name)) && performance.now() - start >= delay) {
        status = "ready";
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if ((status === "ready" || !entering) && stillAvailable()) {
      const saved = progress.setPlace(next);
      if (saved || !entering) {
        Object.assign(world.place, next);
        resetNavigation();
        dismissGuide();
        if (saved) save.flush();
        else announce("已返回星象酒館，目前無法儲存位置。");
        return true;
      }
    }
    announce(status === "ready" ? "入口條件已變動，或目前無法儲存。" : "副本素材載入失敗，可再試一次。");
    return false;
  } finally {
    worldTransfer = null;
    worldTransition.hidden = true;
    render();
    (worldReturn.hidden ? view.querySelector("button") ?? routeBack : worldReturn).focus({ preventScroll: true });
  }
}
function resetNavigation() {
  missingPacks.clear();
  clearTimeout(regionSelectionTimer);
  selectedRegion = null;
  phoneHost.hidden = true;
  selected = null;
  activeGift = null;
  faceSubmenu = null;
  reaction = null;
  faceEmote = null;
  speech.length = 0;
}
function openBuilding(id) {
  const building = content.buildings?.[id];
  if (building && building.regionId === world.place.regionId) navigate(building.regionId, null, id);
}
function navigate(regionId = null, locationId = null, buildingId = content.locations[locationId]?.buildingId ?? null) {
  if (atTitle || dialogue || requestedTalk || worldTransfer) return false;
  if (!regionId && !locationId && content.pack?.entryRegion && world.place.worldId === mainWorld) regionId = content.pack.entryRegion;
  if (locationId && !validDestination({ worldId: world.place.worldId, locationId })) {
    const region = content.regions[content.locations[locationId]?.regionId];
    if (region && !world.regionOpen(region.id)) announce(region.unlockHint ?? `${region.name}尚未開放。`);
    return false;
  }
  if (regionId && world.place.worldId !== mainWorld) return false;
  if (regionId && !world.regionOpen(regionId)) {
    const region = content.regions[regionId];
    if (region) announce(region.unlockHint ?? `${region.name}尚未開放。`);
    return false;
  }
  if (buildingId && (!buildingMaps.has(buildingId) || content.buildings[buildingId].regionId !== regionId)) return false;
  if (!locationId) advanceExhausted();
  if (locationId !== appointmentHold) releaseAppointmentHold();
  updateTime();
  updateVisits();
  quests.updateHolds();
  if (regionId) dismissGuide();
  const entering = locationId && locationId !== world.place.locationId;
  Object.assign(world.place, { regionId, locationId, buildingId });
  resetNavigation();
  if (ready) {
    const characters = world.atLocation(locationId).map(({ id }) => id);
    const visit = (next) => {
      next.seenCharacters = [.../* @__PURE__ */ new Set([...Array.isArray(next.seenCharacters) ? next.seenCharacters : [], ...characters])];
      quests.record(next, { event: "visit", locationId, characters });
    };
    const appointment = entering && Object.values(content.invitations).find((invite) => {
      const record = progress.data.invitations?.[invite.id];
      return record?.accepted && !record.met && invite.locationId === locationId && invite.timeSlots.includes(world.place.timeSlot) && characters.includes(invite.characterId);
    });
    if (appointment && progress.canAct && progress.spendAction((next) => {
      const { worldId, portalVisit } = world.place;
      Object.assign(next, { worldId, portalVisit, locationId, regionId, buildingId });
      next.invitations = { ...next.invitations, [appointment.id]: { ...next.invitations[appointment.id], met: true } };
      visit(next);
    })) {
      announce(`已赴約・${content.characters[appointment.characterId].name}`);
    } else {
      progress.setPlace(world.place, entering ? visit : void 0);
    }
  }
  render();
}
function select(id) {
  const locationId = world.place.locationId;
  const person = world.atLocation(locationId).find((character) => character.id === id);
  if (atTitle || dialogue || requestedTalk || activeGift || !person || selected?.id === id) return;
  selected = { id, locationId };
  if (content.pack?.unmetNames) progress.meet(id);
  faceSubmenu = null;
  reaction = null;
  faceEmote = null;
  speech.length = 0;
  if (!mutedStates.has(person.state)) {
    progress.edit((next) => {
      quests.record(next, { event: "greet", characters: [person.id] });
      dailyRequests.contact(person.id, next);
    });
  }
  respond(person, "greet", { line: "你好。", expression: "happy" });
  portrait.querySelector("[data-control=dismiss-face-line]")?.focus({ preventScroll: true });
}
function faceLine(person) {
  return person && reaction?.id === person.id && !reaction.standalone && reaction.line ? reaction : null;
}
function dismissFaceLine(person) {
  const entry = faceLine(person);
  if (!entry) return;
  reaction = null;
  render();
  const focus = portrait.querySelector('[data-control="talk"]:enabled') ?? portrait.querySelector('.face-character[aria-pressed="true"]');
  focus?.focus({ preventScroll: true });
}
function paintBackdrop(bitmap) {
  const width = bitmap?.width ?? 1;
  if (painted === bitmap && paintedWidth === width) return;
  paintedWidth = width;
  painted = bitmap;
  canvas.hidden = !bitmap;
  if (!bitmap) {
    canvas.width = 1;
    canvas.height = 1;
    return;
  }
  canvas.width = width;
  canvas.height = Math.round(width * bitmap.height / bitmap.width);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
}
function checkControls(panel, person) {
  for (const action of panel.querySelectorAll("[data-action]")) {
    const id = action.dataset.action;
    const browse = action.dataset.browse;
    const first = browse && Object.entries(content.world.gifts ?? {}).find(([, gift]) => gift.kind === id)?.[0];
    let reason = interactions.status(id, person, first);
    if (browse && reason.startsWith("缺少")) reason = "";
    const label = /^\d+ 秒$/.test(reason) ? `冷卻中 · ${reason}` : reason;
    const detail = action.querySelector(".face-action-detail");
    if (detail.textContent !== label) detail.textContent = label;
    action.disabled = Boolean(dialogue || !browse && reason || browse && reason === "目前無法互動");
  }
  const head = panel.querySelector(".face-head");
  if (head) {
    const reason = interactions.status("pat", person);
    head.disabled = Boolean(reason);
    head.title = reason || "摸頭";
  }
  const giftSend = panel.querySelector(".face-gift-send");
  if (giftSend && activeGift?.id) {
    const reason = interactions.status(activeGift.action, person, activeGift.id);
    giftSend.disabled = Boolean(reason);
    const detail = panel.querySelector(".face-gift-error");
    if (detail.textContent !== reason) detail.textContent = reason;
  }
}
function respond(person, key, fallback, pose) {
  const response = reactionFor(person, key, progress.level(person.id), fallback, world.place.timeSlot);
  if (key === "pat" && !packOpenings() && !["happy", "shy"].includes(response.expression)) response.expression = "shy";
  if (selected?.id === person.id && reaction?.id === person.id && !reaction.standalone) reaction = null;
  queueSpeech({ id: person.id, action: key, ...response, pose });
  render();
  return response.line;
}
function queueSpeech(entry) {
  speech.push(entry);
  if (speech.length > 12) speech.shift();
}
function updateSpeech() {
  if (dialogue) {
    levelUp.hide();
    return;
  }
  if (levelUp.active) levelUp.update(true, false);
  if (!levelUp.active && !reaction && speech.length) {
    reaction = { ...speech.shift(), until: clock.time() + 6e3 };
  }
  if (!reaction && !levelUp.active) levelUp.update(true);
}
function selectedCharacter(personId) {
  if (dialogue || requestedTalk || selected?.id !== personId) return null;
  const person = world.character(personId);
  return canMeet(person) ? person : null;
}
function collectReport(personId, fromPhone = false) {
  const person = fromPhone && !dialogue ? world.character(personId) : selectedCharacter(personId);
  if (!person?.memberId) return;
  const before = progress.score(person.id);
  if (progress.collect(person, (next) => quests.record(next, { event: "reportCollected", characters: [person.id] }), fromPhone)) {
    if (fromPhone) {
      const reward = progress.score(person.id) - before;
      announce(reward ? `${person.name}好感 +${reward}` : "已收下回報");
      render();
    } else respond(person, "report", { line: "這是這次的回報。", expression: "happy" });
  }
}
function interact(personId, action, itemId) {
  if (openingLocked() && !(action === "pat" && openingAllows("pat", personId))) return;
  const person = selectedCharacter(personId);
  if (!person || faceLine(person) || world.locationFor(person) !== world.place.locationId) return;
  const response = interactions.run(action, person, itemId);
  if (!response) return;
  progress.edit((next) => dailyRequests.contact(person.id, next));
  const fromGift = Boolean(activeGift);
  activeGift = null;
  const reply = respond(person, action, response);
  if (action === "pat" || action === "gift") progress.addCharacterHistory(person.id, action, Date.now(), reply);
  notifyCharacterInteraction(person, action);
  if (fromGift) portrait.querySelector(`[data-control="${action}"]`)?.focus({ preventScroll: true });
}
function activeCharacterNotice(agent) {
  const notice2 = interactionCharacter.get(agent);
  if (notice2 && notice2.expires <= Date.now()) {
    interactionCharacter.delete(agent);
    return null;
  }
  return notice2;
}
function updateCastingNotices() {
  castingNotices.hidden = !pendingCharacterNotices.length;
  castingNotices.disabled = !pendingCharacterNotices.some((notice2) => !activeCharacterNotice(notice2.id) && world.byMember(notice2.id, notice2.characterId));
}
function sendCharacterNotice(notice2) {
  world.focusAgent(notice2.id, notice2.characterId);
  interactionCharacter.set(notice2.id, { ...notice2, expires: Date.now() + 12e4 });
  bridge.send("interact", { agent: notice2.id, id: notice2.gesture, characterId: notice2.characterId });
}
function notifyCharacterInteraction(person, action) {
  const gesture = action === "pat" ? "character_pat" : action === "gift" ? "character_gift" : null;
  if (!gesture || !person.memberId || !interactionNotices.has(gesture)) return;
  const notice2 = { id: person.memberId, characterId: person.id, gesture, action };
  if (activeCharacterNotice(person.memberId)) pendingCharacterNotices.push(notice2);
  else sendCharacterNotice(notice2);
  updateCastingNotices();
}
function openGift(action) {
  if (!selected || dialogue || !selectedCharacter(selected.id)) return;
  const person = world.character(selected.id);
  const gifts = Object.entries(content.world.gifts).filter(([, item]) => item.kind === action);
  const first = gifts.find(([id, item]) => giftCount(id, item, person) > 0) ?? gifts[0];
  activeGift = { action, id: first?.[0], filter: "all" };
  render();
  portrait.querySelector("[data-control=gift-close]")?.focus({ preventScroll: true });
}
function closeGift() {
  if (!activeGift) return;
  const { action } = activeGift;
  activeGift = null;
  render();
  portrait.querySelector(`[data-control="${action}"]`)?.focus({ preventScroll: true });
}
function workChatDock() {
  const panel = portrait.querySelector(".face-talk-dock");
  if (!panel) return null;
  const bounds = panel.getBoundingClientRect();
  const unit = (value, size) => Number((value / size).toFixed(4));
  return {
    mode: "face",
    left: unit(bounds.left, innerWidth),
    top: unit(bounds.top, innerHeight),
    width: unit(bounds.width, innerWidth),
    height: unit(bounds.height, innerHeight)
  };
}
function beginFaceTalk(person, greet) {
  if (!openingAllows("agent", person.id)) return;
  const current = selectedCharacter(person.id);
  if (!current?.memberId || mutedStates.has(current.state) || !bridge || !progress.canAct) return;
  const req = `face-talk-${++faceTalkRequest}-${current.id}`;
  requestedTalk = { id: current.memberId, characterId: current.id, intent: greet ? "talk" : "work", req };
  render();
  const dock = workChatDock();
  if (dock && bridge.open("talk.open", current, { dock, req })) {
    lastTalkDock = JSON.stringify(dock);
    return;
  }
  requestedTalk = null;
  render();
  announce("請稍等一下再開啟對話。");
}
function syncWorkChatDock() {
  if (!dialogue) return;
  const dock = workChatDock();
  const signature = JSON.stringify(dock);
  if (!dock || signature === lastTalkDock) return;
  lastTalkDock = signature;
  bridge.send("talk.anchor", { id: dialogue.id, dock });
}
function queuePhoneRetry() {
  if (!phoneRetry) phoneRetry = setTimeout(() => {
    phoneRetry = null;
    scheduleRender();
  }, 1050);
}
function syncMessenger() {
  if (!hostPhoneTalk || !bridge) return;
  const session = phone.hostSession();
  const id = session?.contact.character.memberId;
  if (phoneTalk && (phoneTalk.id !== id || phoneTalk.characterId !== session?.contact.character.id)) {
    if (!phoneTalk.closing) {
      phoneTalk.closing = true;
      bridge.send("talk.close", { id: phoneTalk.id });
    }
    return;
  }
  if (!session) return;
  const { left, top, width, height } = session.slot.getBoundingClientRect();
  const unit = (value, size) => Number((value / size).toFixed(4));
  const character = session.contact.character;
  const crop = content.artwork.avatars[character.id];
  const atlas = Object.values(content.artwork.avatars);
  const avatar2 = crop && {
    ...crop,
    name: content.artwork.atlas,
    atlasWidth: Math.max(...atlas.map(({ x, width: width2 }) => x + width2)),
    atlasHeight: Math.max(...atlas.map(({ y, height: height2 }) => y + height2))
  };
  const dock = {
    mode: "phone",
    left: unit(left, innerWidth),
    top: unit(top, innerHeight),
    width: unit(width, innerWidth),
    height: unit(height, innerHeight),
    canWrite: session.canWrite,
    card: session.card,
    speaker: character.name,
    avatar: avatar2,
    report: session.report
  };
  const signature = JSON.stringify(dock);
  if (phoneTalk) {
    if (phoneTalk.signature !== signature && !phoneTalk.closing) {
      phoneTalk.signature = signature;
      bridge.send("talk.anchor", { id, dock });
    }
    return;
  }
  const req = `phone-${++phoneRequestNumber}-${character.id}`;
  if (bridge.open("talk.open", session.contact.character, { req, dock })) {
    phoneTalk = { id, characterId: character.id, req, signature, sent: false };
  } else queuePhoneRetry();
}
function carriageRouteFor(locationId) {
  if (!locationId) return null;
  const place = content.locations[locationId];
  if (place?.carriages?.length) return { next: place.carriages[0] };
  for (const { id: parent, carriages } of Object.values(content.locations)) {
    const index = carriages?.indexOf(locationId) ?? -1;
    if (index >= 0) return { parent, previous: carriages[index - 1], next: carriages[index + 1] };
  }
  return null;
}
const trainArrowImages = (direction) => [
  `ui/map-road/arrow-${direction}-normal.webp`,
  `ui/map-road/arrow-${direction}-selected.webp`
];
function syncOutsideNavigation() {
  const { worldId, regionId, locationId, buildingId } = world.place;
  const region = content.regions[regionId];
  const entry = region?.outsideShopping;
  const location = content.locations[locationId];
  const canGoOutside = entry?.buildingId ? buildingMaps.has(entry.buildingId) : world.locationOpen(entry?.locationId);
  const exterior = location ? Object.hasOwn(location, "outsideParent") || locationId === entry?.locationId : buildingId && buildingId === entry?.buildingId;
  const facilities = location ? Object.values(content.locations).filter((room) => room.lobbyId === locationId && world.locationOpen(room.id)) : [];
  const carriage = carriageRouteFor(locationId);
  const hide = worldId !== mainWorld || atTitle || battle.active || story.active || minigames.active || wardrobe.active || !carriage && !facilities.length && (!entry || (locationId || buildingId) && !exterior);
  outsideNav.hidden = Boolean(hide);
  trainArrows.hidden = Boolean(hide || !carriage?.parent);
  if (hide) return;
  const arrows = carriage?.parent ? [["left", "previous", carriage.previous], ["right", "next", carriage.next]].flatMap(([side, direction, id]) => {
    if (!id || !world.locationOpen(id)) return [];
    return [{ side, direction, id, art: trainArrowImages(side).map((name) => assets.get(name)) }];
  }) : [];
  const key = JSON.stringify([
    regionId,
    locationId,
    buildingId,
    canGoOutside,
    facilities.map(({ id }) => id),
    arrows.map(({ id, art }) => [id, ...art.map(Boolean)])
  ]);
  if (outsideNavKey === key) return;
  outsideNavKey = key;
  const link = (text, control, action) => {
    const node = button(text, action);
    node.dataset.navigation = control;
    return node;
  };
  outsideNav.setAttribute("aria-label", carriage ? "列車導覽" : facilities.length ? "飯店設施導覽" : "校外商店區導覽");
  if (carriage) {
    if (!carriage.parent) {
      outsideNav.replaceChildren(link("上車", "train-next", () => navigate(regionId, carriage.next)));
      return;
    }
    outsideNav.replaceChildren(link("回列車外", "train-exterior", () => navigate(regionId, carriage.parent)));
    trainArrows.replaceChildren(...arrows.map(({ side, direction, id, art }) => {
      const node = link("", `train-${direction}`, () => navigate(regionId, id));
      const position = location.carriageNavigation?.[side] ?? { x: side === "left" ? 0 : 1, y: 0.5 };
      const name = content.locations[id].name;
      node.classList.add("map-road-button", "train-arrow");
      node.style.setProperty("--train-x", `${position.x * 100}%`);
      node.style.setProperty("--train-y", `${position.y * 100}%`);
      node.setAttribute("aria-label", name);
      node.title = name;
      if (art[0]) node.append(photoCanvas(art[0], "map-road-icon train-arrow-normal"));
      else node.append(element("span", "", side === "left" ? "←" : "→"));
      if (art[1]) node.append(photoCanvas(art[1], "map-road-icon train-arrow-selected"));
      return node;
    }));
    return;
  }
  if (facilities.length) {
    outsideNav.replaceChildren(...facilities.map((room) => link(room.name, "facility", () => navigate(regionId, room.id))));
    return;
  }
  const back = link("← 回大地圖", "world", () => navigate());
  if (!exterior) {
    const go = link("校外商店區 →", "outside", () => entry.buildingId ? openBuilding(entry.buildingId) : navigate(regionId, entry.locationId));
    go.disabled = !canGoOutside;
    outsideNav.replaceChildren(back, go);
    return;
  }
  const local = [];
  if (location?.outsideParent) {
    const parent = content.locations[location.outsideParent];
    local.push(link(`← 回${parent.name}`, "parent", () => navigate(regionId, parent.id)));
  }
  local.push(link(`回${region.name}地圖`, "campus", () => navigate(regionId)));
  for (const child of Object.values(content.locations)) {
    if (!locationId || child.outsideParent !== locationId || !world.locationOpen(child.id)) continue;
    local.push(link(`${child.name} →`, "branch", () => navigate(regionId, child.id)));
  }
  outsideNav.replaceChildren(back, ...local);
}
function syncFaceBar(location) {
  const { worldId, regionId, locationId, buildingId } = world.place;
  const region = content.regions[regionId];
  const building = content.buildings?.[buildingId];
  worldReturn.hidden = worldId === mainWorld;
  routeBack.hidden = !(locationId || regionId && regionId !== content.pack?.entryRegion);
  const parent = content.locations[location?.lobbyId ?? location?.outsideParent];
  routeBack.setAttribute("aria-label", parent ? `返回${parent.name}` : locationId && building ? `返回${building.name}剖面` : building ? `返回${region.name}地圖` : locationId ? "返回地圖" : "世界地圖");
  const where = region?.name ?? (worldId === mainWorld ? "世界地圖" : content.worlds[worldId].name);
  const name = location ? `${where}・${location.name}` : building ? `${where}・${building.name}` : where;
  if (routePlace.textContent !== name) routePlace.textContent = name;
}
function openWardrobe(id) {
  if (!openingAllows("outfit", id)) return;
  if (ready && !atTitle && !dialogue && !story.active && !minigames.active) wardrobe.open(id);
}
function launchMinigame(id, fromTask = false, onReturn) {
  if (openingLocked()) return false;
  if (!ready || dialogue || story.active || minigames.active || !minigames.canStart(id, fromTask)) return false;
  if (fromTask) phoneHost.hidden = true;
  return minigames.open(id, fromTask, onReturn);
}
function sceneActorState(person) {
  const here = world.locationFor(person);
  const data = progress.data;
  const move = world.actorMove(person.id);
  return {
    character_id: person.id,
    character_name: trueName(person),
    assigned_characters: person.memberId ? world.charactersForMember(person.memberId).map((character) => character.id) : [],
    interaction: interactionCharacter.get(person.memberId)?.characterId === person.id ? interactionCharacter.get(person.memberId).action : void 0,
    location: here,
    world_id: here ? locationWorld(content.locations[here]) : null,
    building_id: content.locations[here]?.buildingId ?? null,
    location_outfit: resolveLocationOutfit(content, person, here)?.outfit ?? null,
    time_slot: world.place.timeSlot,
    remaining_actions: data.actionsLeft,
    affection_level: progress.level(person.id),
    nearby_characters: world.atLocation(here).map(({ id }) => id).filter((id) => id !== person.id),
    seen_characters: Array.isArray(data.seenCharacters) ? data.seenCharacters : [],
    items: Object.fromEntries(Object.entries(data.items).filter(([id, count]) => Object.hasOwn(content.world.gifts, id) && count > 0)),
    work_report_pending: progress.pending(person.id),
    mood: progress.mood(person.id),
    stories_seen_together: Object.entries(data.stories ?? {}).flatMap(([id, history]) => history.companions?.includes(person.id) && content.stories[id] ? [{ id, title: content.stories[id].name }] : []),
    activity: move?.kind ?? person.state,
    remaining_seconds: move?.remaining ?? 0,
    task_period: data.quotaPeriod,
    ...sceneRefusals.has(person.memberId) ? { last_refusal: sceneRefusals.get(person.memberId) } : {},
    ...move?.kind === "errand" ? { errand: { location: move.locationId, description: move.description, phase: move.phase } } : {},
    daily_request: dailyRequests.forCharacter(person.id),
    battle: battle.state()
  };
}
function handleSceneAction({ id, action, arg, request }) {
  if (!sceneActionsEnabled || !openingAllows("agent") || typeof request !== "string" || !/^[a-f0-9-]{36}$/.test(request)) return;
  if (sceneActionRequests.has(request)) {
    bridge.send("scene.action.result", { request, ok: sceneActionRequests.get(request) });
    return;
  }
  const declared = content.agentActions.find((entry) => entry.id === action);
  const singleTarget = declared && !declared.args && !declared.parameters && typeof arg === "string";
  const explicitCharacter = singleTarget ? arg : isRecord(arg) && typeof arg.characterId === "string" ? arg.characterId : void 0;
  if (singleTarget) arg = void 0;
  else if (explicitCharacter !== void 0) {
    const { characterId, ...fields } = arg;
    const validKeys = action === "errand" || Object.keys(fields).every((key) => key === "value");
    arg = validKeys ? action === "errand" ? fields : fields.value : null;
  }
  const person = actorForMember(id, explicitCharacter);
  const canMove = person && !atTitle && !castingDialog.open && !battle.active && !story.active && !wardrobe.active && !minigames.active;
  let refusal = null;
  const noted = (result) => {
    if (result !== true) refusal = typeof result === "string" ? result : null;
    return result === true;
  };
  const present = canMove && world.place.locationId && world.locationFor(person) === world.place.locationId;
  const pose = scenePoseFor(action, arg);
  const before = progress.data.actionsLeft;
  const period = world.place.timeSlot;
  const performer = canMove ? {
    move: (kind, destination) => noted(world.moveActor(person, kind, destination)),
    setMood: (mood) => progress.setMood(person.id, mood),
    errand(details) {
      if (!noted(world.startErrand(person, details))) return false;
      errandCharacter.set(id, person.id);
      return true;
    },
    cancelErrand: () => world.cancelErrand(person.id),
    giveItem(itemId) {
      if (!present || !progress.edit((next) => progress.grantRewards(next, [{ type: "item", itemId, amount: 1 }]))) return false;
      if (selected?.id === person.id) reaction = { id: person.id, expression: "happy", pose, until: clock.time() + 4500 };
      const item = quests.itemLabel(itemId);
      if (dialogue?.id === id) (dialogue.receivedItems ??= []).push(item);
      else announce(`收到：${item}`);
      return true;
    },
    emote(expression) {
      if (!present) return false;
      faceEmote = { id: person.id, expression, until: clock.time() + 3400 };
      return true;
    },
    passTime(reason) {
      if (!present || !advancePeriod()) return false;
      if (pose) reaction = { id: person.id, expression: "sleepy", pose, until: clock.time() + 3400 };
      const text = { nap: "小睡了一會兒", rest: "休息了一會兒", chat: "聊了一會兒" }[reason];
      announceTime(`${text}，到了${periodNames[world.place.timeSlot]}。`);
      return true;
    },
    sit() {
      if (!present) return false;
      reaction = { id: person.id, pose, until: clock.time() + 4500 };
      return true;
    },
    interact(kind, item) {
      if (!present) return false;
      const result = interactions.run(kind, person, item);
      if (!result) return false;
      respond(person, kind, result, pose);
      return true;
    },
    changeOutfit: (outfit) => present && assets.has(person.outfits[outfit]?.expressions.normal) && progress.chooseOutfit(person.id, outfit),
    openStory: (storyId) => present && !dialogue && !phoneTalk && story.open(storyId),
    openGame: (gameId) => present && !dialogue && !phoneTalk && minigames.open(gameId, false)
  } : null;
  const ok = runSceneAction(content, action, arg, performer);
  if (ok) sceneRefusals.delete(id);
  else {
    const reason = refusal ?? (!person ? "你沒有扮演這個角色" : atTitle ? "遊戲還在標題畫面" : castingDialog.open ? "玩家正在配對角色" : battle.active ? "正在戰鬥" : story.active ? "正在看劇情" : wardrobe.active ? "玩家正在換裝畫面" : minigames.active ? "正在玩小遊戲" : !present && !["follow", "stay", "go_to", "errand", "cancel_errand", "set_mood"].includes(action) ? "角色和玩家不在同一個地點" : "現在做不到（選項不對，或條件還沒達成）");
    sceneRefusals.set(id, `${action}：${reason}`.slice(0, 160));
  }
  if (ok) {
    if (before !== progress.data.actionsLeft || period !== world.place.timeSlot) {
      if (dialogue?.id === id) dialogue.usedAction = true;
      if (phoneTalk?.id === id) phoneTalk.sent = false;
    }
    clearMovedSelection();
    render();
  }
  sceneActionRequests.set(request, ok);
  if (sceneActionRequests.size > 80) sceneActionRequests.delete(sceneActionRequests.keys().next().value);
  bridge.send("scene.action.result", { request, ok });
}
function render() {
  if (castingDialog.open) paintCastingAvatars();
  syncOutsideNavigation();
  if (battle.active) {
    battle.render();
    return;
  }
  updateInputLock();
  storyResponse.hidden = true;
  if (atTitle) {
    stage.classList.remove("fit-swim-scene");
    const image = content.world.titleImage;
    assets.keep([image, castingDialog.open && content.artwork.atlas]);
    const bitmap = assets.get(image);
    paintBackdrop(bitmap);
    stage.dataset.background = bitmap ? image : "";
    startButton.disabled = !ready;
    const stored = save.slots();
    continueButton.disabled = !ready || save.blocked || !stored.auto && !stored.manual.some(Boolean);
    return;
  }
  const activity = story.active ? story : minigames.active ? minigames : wardrobe.active ? wardrobe : null;
  if (sceneActivity && !activity) {
    if (!world.place.locationId) advanceExhausted();
    updateTime();
    updateVisits();
  }
  sceneActivity = Boolean(activity);
  if (activity) {
    stage.classList.remove("fit-swim-scene");
    levelUp.hide();
    assets.keep([...activity.wanted(), !phoneHost.hidden && content.artwork.atlas]);
    activity.paint();
    phone.render();
    syncMessenger();
    Object.assign(stage.dataset, assets.stats());
    return;
  }
  dailyRequests.sync(sceneActionsEnabled && !openingLocked() && visible && !document.hidden ? (fields) => bridge.send("scene.event", fields) : null);
  if (quests.updateHolds()) clearMovedSelection();
  const { regionId, locationId } = world.place;
  const location = content.locations[locationId];
  const roster = location ? world.atLocation(locationId) : [];
  const person = selected ? roster.find((character) => character.id === selected.id) : null;
  updateSpeech();
  const faceReaction = reaction?.id === person?.id ? reaction : null;
  const emote = faceEmote?.id === person?.id ? faceEmote?.expression : void 0;
  const pictures = location && person?.outfits ? locationPortraitPictures(person, location, emote ?? faceReaction?.expression, faceReaction?.pose) : null;
  const posed = pictures?.posed;
  const showPose = posed && assets.get(posed.image) && (!posed.body || assets.get(posed.body));
  const appearanceKey = pictures && `${person.id}/${pictures.outfit}`;
  const previous = shownStanding?.key === appearanceKey ? shownStanding.picture : null;
  const standing = [pictures?.standing, previous, pictures?.normal, pictures?.idleImage].find((name) => name && assets.get(name));
  if (standing) shownStanding = { key: appearanceKey, picture: standing };
  const picture = showPose ? posed.image : standing;
  const affectionArt = content.artwork.layout.affection;
  const buildingBackground = content.buildings?.[world.place.buildingId]?.mapImage;
  const regionalBackground = buildingBackground ?? regionMapImage(regionId);
  const background = locationBackground(location, world.place.timeSlot) ?? (regionId ? regionalBackground : worldMapImage(world.place.worldId));
  const entranceIcons = battleEntrance?.icons;
  const battleIcons = entranceIcons && battle.available() ? [
    ...!location && regionId === battleEntrance.regionId ? Object.values(entranceIcons.room) : [],
    ...!phoneHost.hidden ? Object.values(entranceIcons.app) : []
  ] : [];
  const ui = content.artwork.layout.ui;
  if (reaction?.standalone && reaction.id !== person?.id && !dialogue) {
    const speaker = content.characters[reaction.id].name;
    const line = `${speaker}　「${reaction.line}」`;
    if (storyResponse.textContent !== line) storyResponse.textContent = line;
    storyResponse.hidden = false;
  }
  const showAlerts = world.characters.some(({ id }) => world.character(id).memberId && progress.pending(id));
  const following = location ? [] : world.characters.flatMap(({ id }) => {
    const person2 = world.character(id);
    if (world.actorMove(id)?.kind !== "follow" || !person2?.outfits) return [];
    return [locationPortraitPictures(person2).standing];
  });
  prepareFaceIdle(location);
  const idleCharacters = roster;
  const moods = new Set(idleCharacters.map((character) => progress.mood(character.id)));
  if (person) moods.add(progress.mood(person.id));
  const routeIcons = !location && !buildingBackground && regionId ? Object.values(content.regions[regionId]?.mapRoutes ?? {}).flatMap(({ button: button2 }) => button2 ? [button2.image, button2.selectedImage, button2.hoverImage] : []) : [];
  const trainIcons = carriageRouteFor(locationId)?.parent ? ["left", "right"].flatMap(trainArrowImages) : [];
  assets.keep([
    content.artwork.atlas,
    background,
    ...battleIcons,
    ...routeIcons,
    ...trainIcons,
    ...worldTransfer ?? [],
    ...messengerArtNames(),
    !location && ui.marker?.name,
    ...world.place.worldId === mainWorld && !regionId ? Object.values(content.regions).map((region) => region.worldPinImage) : [],
    showAlerts && ui.alert?.name,
    phone.usesFrame && ui.phone?.name,
    pictures?.standing,
    standing,
    pictures?.normal,
    pictures?.idleImage,
    posed?.image,
    posed?.body,
    ...following,
    ...memories.wanted(),
    ...idleCharacters.map(({ idleImage }) => idleImage),
    ...roster.map(faceRosterPortraitSource),
    ...(content.idleStage?.rooms[locationId]?.backgrounds[background]?.occluders ?? []).map(({ image }) => image),
    ...[...moods].map(moodAsset),
    moods.has("tangle") && content.artwork.layout.moodBubble?.smallTangle,
    ...moods.size ? content.artwork.layout.moodBubble?.sides.map(({ name }) => name) ?? [] : [],
    location && person && affectionArt?.badge,
    location && person && affectionArt?.frame,
    location && person && affectionArt?.fill,
    ...levelUp.images(),
    ...activeGift ? Object.values(content.world.gifts).filter((item) => item.kind === activeGift.action).map((item) => item.image) : []
  ]);
  if (!worldTransfer && world.place.worldId !== mainWorld && background && assets.failed(background)) {
    const visit = world.place.portalVisit;
    restoreMainWorld(visit?.origin, content.gateways[visit?.gatewayId]);
    resetNavigation();
    if (progress.setPlace(world.place)) save.flush();
    announce(worldRecovery);
    worldRecovery = null;
    scheduleRender();
    return;
  }
  levelUp.paint();
  memories.paint();
  const bg = assets.get(background);
  stage.classList.toggle("is-location", Boolean(location));
  stage.classList.toggle("is-world-map", !location && Boolean(bg));
  paintBackdrop(location ? bg : null);
  Object.assign(stage.dataset, assets.stats());
  stage.dataset.background = bg ? background : "";
  stage.dataset.portrait = picture && assets.get(picture) ? picture : "";
  syncFaceBar(location);
  updateGuide();
  renderMap(view, content, world, {
    overview,
    areaMaps,
    buildingMaps,
    dungeonMaps,
    selectedRegion,
    pending: progress.pending,
    hasEvent(id) {
      return story.availableAt(id).length > 0 || minigames.availableAt(id).length > 0;
    }
  });
  showLocationPanel(location ? buildFaceLocation(person, roster, story.available(), story.waiting(), picture, faceReaction, showPose ? posed : null, background, idleCharacters) : null);
  const panel = portrait.querySelector(".face-location");
  if (panel && person) checkControls(panel, person);
  syncWorkChatDock();
  phone.render();
  syncMessenger();
}
function clearMovedSelection() {
  if (!selected) return;
  const person = world.character(selected.id);
  if (dialogue && person && dialogue.id === person.memberId && world.actorMove(person.id)?.kind === "errand") return;
  if (!canMeet(person) || world.locationFor(person) !== selected.locationId) {
    selected = null;
    activeGift = null;
    faceSubmenu = null;
    reaction = null;
    faceEmote = null;
    speech.length = 0;
  }
}
function updateTime() {
  if (battle.active || story.active || minigames.active) return false;
  const slot = timeOverride.value || progress.data.timeSlot;
  const actions = progress.data.actionsLeft;
  const total = progress.actionsPerSlot;
  const timeChanged = world.place.timeSlot !== slot;
  world.place.timeSlot = slot;
  timeStatus.dataset.timeSlot = slot;
  timeStatus.dataset.actionsLeft = actions;
  const label = `${timeSlots[slot]}，剩餘 ${actions} 次行動`;
  if (timeStatus.getAttribute("aria-label") !== label) {
    const dots = element("span", "time-action-dots");
    dots.setAttribute("aria-hidden", "true");
    for (let index = 0; index < total; index++) dots.append(element("span", index < actions ? "is-available" : ""));
    timeStatus.replaceChildren(document.createTextNode(periodNames[slot]), element("span", "time-remaining-label", "剩餘行動"), dots);
    timeStatus.setAttribute("aria-label", `${timeSlots[slot]}，剩餘 ${actions} 次行動`);
  }
  if (timeChanged) clearMovedSelection();
  return timeChanged;
}
function advancePeriod() {
  if (!progress.advanceTime()) {
    announce("暫時無法儲存時段。");
    return false;
  }
  releaseAppointmentHold();
  timeOverride.value = "";
  updateTime();
  updateVisits();
  return true;
}
function advanceExhausted() {
  if (!progress.data.actionsLeft && advancePeriod()) {
    announceTime(`進入${periodNames[world.place.timeSlot]}。`);
  }
}
function askPassTime(entry) {
  if (!ready || atTitle || dialogue || story.active || minigames.active || wardrobe.active) return;
  passTimeEntry = entry;
  passTimeConfirm.returnValue = "";
  passTimeConfirm.showModal();
}
for (const button2 of passTimeConfirm.querySelectorAll("button")) {
  button2.addEventListener("click", () => passTimeConfirm.close(button2.value));
}
passTimeConfirm.addEventListener("close", () => {
  if (passTimeConfirm.returnValue !== "next" || !advancePeriod()) {
    passTimeEntry?.focus({ preventScroll: true });
    return;
  }
  if (world.place.locationId) navigate(world.place.regionId, null, world.place.buildingId);
  else render();
  announceTime(`盯著水晶發呆，不知不覺到了${periodNames[world.place.timeSlot]}。`);
});
const cycleForm = cycleDialog.querySelector("form");
const cycleFields = cycleForm.elements;
for (let hour = 0; hour < 24; hour++) {
  const option = element("option", "", `${String(hour).padStart(2, "0")}:00`);
  option.value = hour;
  cycleFields.resetHour.append(option);
}
const requestFields = cycleForm.querySelector("#daily-request-settings");
for (const { id, name } of world.characters) {
  if (!Object.hasOwn(content.world.dailyRequests?.templates ?? {}, id)) continue;
  for (const key of ["include", "exclude"]) {
    const option = element("option", "", name);
    option.value = id;
    cycleFields[`request-${key}`].append(option);
  }
}
function loadRequestSettings() {
  requestFields.hidden = !content.world.dailyRequests;
  if (requestFields.hidden) return;
  const settings = dailyRequests.config();
  cycleFields["request-count"].value = settings.count;
  for (const key of ["affection", "absence", "free"]) cycleFields[`request-${key}`].checked = settings[key];
  for (const key of ["include", "exclude"]) for (const option of cycleFields[`request-${key}`].options) option.selected = settings[key].includes(option.value);
}
function updateCycleFields() {
  const mode = cycleFields.mode.value;
  for (const [field, needed] of [
    ["resetHour", mode === "real" || mode === "week"],
    ["intervalHours", mode === "hours"],
    ["weekDay", mode === "week"]
  ]) {
    cycleFields[field].disabled = !needed;
    cycleFields[field].closest("label").hidden = !needed;
  }
}
cycleButton.addEventListener("click", () => {
  const policy = progress.data.taskCycle;
  cycleFields.mode.value = policy.mode;
  cycleFields.resetHour.value = policy.resetHour ?? 0;
  cycleFields.weekDay.value = policy.weekDay ?? 1;
  cycleFields.intervalHours.value = policy.intervalHours ?? 24;
  cycleForm.querySelector("[data-cycle-status]").hidden = true;
  updateCycleFields();
  loadRequestSettings();
  cycleDialog.showModal();
  cycleFields.mode.focus();
});
cycleFields.mode.addEventListener("change", updateCycleFields);
cycleForm.querySelector('button[value="cancel"]').addEventListener("click", () => cycleDialog.close());
cycleForm.querySelector('button[value="save"]').addEventListener("click", () => {
  if (!cycleForm.reportValidity()) return;
  const policy = { mode: cycleFields.mode.value };
  for (const key of ["resetHour", "intervalHours", "weekDay"]) {
    if (!cycleFields[key].disabled) policy[key] = Number(cycleFields[key].value);
  }
  const settings = { count: Number(cycleFields["request-count"].value) };
  if (!requestFields.hidden) {
    for (const key of ["affection", "absence", "free"]) settings[key] = cycleFields[`request-${key}`].checked;
    for (const key of ["include", "exclude"]) settings[key] = Array.from(cycleFields[`request-${key}`].selectedOptions, ({ value }) => value);
  }
  if (!progress.setTaskCycle(policy, requestFields.hidden ? null : (next) => dailyRequests.configureInto(next, settings))) {
    cycleForm.querySelector("[data-cycle-status]").hidden = false;
    return;
  }
  cycleDialog.close();
  render();
});
cycleDialog.addEventListener("close", () => {
  const target = phone.usesFrame ? cycleButton : locationMenu;
  target.focus({ preventScroll: true });
});
function updateVisits() {
  if (story.active || minigames.active) return false;
  const changed = world.updateVisits(clock.time(), progress.pending);
  if (changed) clearMovedSelection();
  return changed;
}
function recheckMembers() {
  progress.syncWork();
  const face = dialogue || requestedTalk;
  if (face && !world.byMember(face.id, face.characterId)) setDialogue(null);
  updateVisits();
  clearMovedSelection();
  render();
}
function updateClock() {
  const readingPhone = !phoneHost.hidden && (story.active || minigames.active);
  clock.active(ready && !atTitle && visible && !document.hidden && !rotatePhone.matches && !readingPhone && !readingDialog.open && !minigames.paused);
  if (ready && (!visible || document.hidden)) progress.tick(true);
  if (ready && visible && !document.hidden) {
    const changed = updateTime();
    if (updateVisits() || changed) scheduleRender();
  }
}
function updateInputLock() {
  const unavailable = atTitle || Boolean(dialogue || requestedTalk || worldTransfer);
  const phoneOpen = !phoneHost.hidden;
  const inScene = story.active || minigames.active || wardrobe.active;
  for (const section of [view, portrait, routeBack, outsideNav, trainArrows]) section.inert = unavailable || inScene || phoneOpen;
  for (const section of [storyHost, minigameHost, wardrobeHost]) section.inert = phoneOpen;
  phoneHost.inert = unavailable;
  stage.classList.toggle("dialogue", Boolean(dialogue));
  stage.classList.toggle("is-minigame", minigames.active);
  phoneButton.disabled = unavailable;
  worldReturn.disabled = unavailable || inScene || phoneOpen;
  locationMenu.disabled = unavailable || inScene;
  saveButton.disabled = unavailable || save.blocked;
  quickSaveButton.disabled = unavailable || save.blocked;
  gameReadingButton.disabled = unavailable || phoneOpen;
  cycleButton.disabled = unavailable || !phone.usesFrame || inScene;
  for (const control of [questButton, memoryButton]) control.disabled = unavailable || inScene;
  timeOverride.disabled = unavailable || inScene;
}
function setDialogue(next) {
  if (!next && dialogue?.characterId) world.releaseWorkRoute(dialogue.characterId);
  const receivedItems = next ? null : dialogue?.receivedItems;
  dialogue = next;
  updateInputLock();
  if (next) levelUp.hide();
  if (!next) {
    lastTalkDock = void 0;
    requestedTalk = null;
    clearMovedSelection();
  }
  notice.hidden = true;
  if (receivedItems?.length) announce(`收到：${receivedItems.join("、")}`);
  scheduleRender();
}
function initialize(init) {
  if (ready) return;
  ready = true;
  bridge.configure(init);
  world.setMode(init.mode);
  sceneActionsEnabled = init.caps?.includes("scene.actions") === true;
  hostPhoneTalk = init.mode === "live" && init.caps?.includes("talk.phone");
  const declaredInteractions = init.manifest?.interactions;
  if (Array.isArray(declaredInteractions)) interactionNotices = new Set(declaredInteractions.map((gesture) => gesture.id));
  const legacyPackId = content.artwork.packageSet?.legacyId ?? content.artwork.packId;
  timeOverride.hidden = legacyPackId !== "example-preview" || init.mode !== "demo";
  world.setMembers(init.members);
  const packState = assets.setPack(init.pack);
  if (battleEntrance && battle.available()) enableBattleMap();
  visible = init.visible !== false;
  updateClock();
  save.load(init.save, init.mode);
  progress.load();
  world.setCasting(progress.data.agentCasting);
  liveMode = init.mode === "live";
  syncOpeningControls();
  updateTime();
  reading.load(progress.data.readingPreferences);
  updateVisits();
  restoreWorldPosition();
  if (packState !== "ok") {
    const missing = Array.isArray(init.pack?.missing) ? init.pack.missing.filter((label) => typeof label === "string").slice(0, 22) : [];
    const labels = {
      "wrong-pack": `請選「${content.artwork.title}」`,
      "wrong-version": "素材包版本不符，請更新後重新開始",
      "missing-files": "目前素材包缺少部分圖片"
    };
    const description = missing.length ? `缺少或版本不符的素材：${missing.join("、")}` : labels[packState];
    packStatus.textContent = description;
    packStatus.hidden = false;
    titlePackStatus.textContent = packState === "wrong-pack" ? `請在外層「素材包」選「${content.artwork.title}」，再按「▶ 開始」。` : description;
    titlePackStatus.hidden = false;
  }
  render();
}
function restoreWorldPosition() {
  const saved = progress.place;
  const visit = isRecord(saved.portalVisit) ? saved.portalVisit : null;
  const gateway = content.gateways[visit?.gatewayId];
  const origin = isRecord(visit?.origin) && visit.origin.worldId === mainWorld && validDestination(visit.origin) ? visit.origin : null;
  const recover = () => restoreMainWorld(origin, gateway);
  if (!Object.hasOwn(content.worlds, saved.worldId)) {
    recover();
    return;
  }
  if (saved.worldId !== mainWorld) {
    if (!assets.has(worldMapImage(saved.worldId))) {
      recover();
      return;
    }
    const restored = gateway?.to.worldId === saved.worldId ? {
      gatewayId: gateway.id,
      origin,
      guestIds: [...new Set((Array.isArray(visit.guestIds) ? visit.guestIds : []).filter((id) => Object.hasOwn(content.characters, id) && !content.characters[id].storyOnly))]
    } : null;
    const restoredLocation = validDestination(saved) ? saved.locationId : null;
    const destination = { worldId: saved.worldId, locationId: restoredLocation };
    const background = locationBackground(content.locations[restoredLocation], world.place.timeSlot);
    if (background && !assets.has(background)) {
      recover();
      return;
    }
    Object.assign(world.place, positionIn(destination, restored));
    return;
  }
  if (saved.locationId && validDestination(saved)) Object.assign(world.place, positionIn(saved));
  else if (world.regionOpen(saved.regionId)) {
    world.place.regionId = saved.regionId;
    const building = content.buildings?.[saved.buildingId];
    if (building?.regionId === saved.regionId && buildingMaps.has(building.id)) world.place.buildingId = building.id;
  }
}
function restoreMainWorld(origin, gateway) {
  const safe = [origin, gateway?.fallbackReturn].find((entry) => entry?.worldId === mainWorld && validDestination(entry)) ?? { worldId: mainWorld };
  Object.assign(world.place, positionIn(safe));
  worldRecovery = "副本已無法載入，已返回星象酒館。";
}
function returnToTitle() {
  if (atTitle || dialogue || requestedTalk || worldTransfer || story.active || minigames.active || wardrobe.active) return;
  save.flush();
  atTitle = true;
  gameMenu.close();
  phoneHost.hidden = true;
  selected = null;
  faceSubmenu = null;
  activeGift = null;
  reaction = null;
  faceEmote = null;
  speech.length = 0;
  guide.hidden = true;
  showLocationPanel(null);
  view.replaceChildren();
  gameBar.hidden = true;
  titleScreen.hidden = false;
  stage.classList.remove("is-location", "is-world-map");
  stage.classList.add("show-title");
  updateClock();
  render();
  (continueButton.disabled ? startButton : continueButton).focus({ preventScroll: true });
}
function paintCastingAvatars() {
  if (!assets.get(content.artwork.atlas)) return;
  for (const slot of castingList.querySelectorAll("[data-casting-avatar]:empty")) {
    slot.append(avatar(world.character(slot.dataset.castingAvatar)));
  }
}
function paintCharacterCasting() {
  const roster = world.roster().sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id, "zh-TW"));
  const needle = castingSearch.value.trim().toLowerCase();
  const { missing, unassigned } = castingRoomIssues(castingDraft, roster);
  const room = document.getElementById("character-casting-room");
  room.textContent = !roster.length ? "目前房間沒有 Agent，角色由遊戲扮演。" : `房間有 ${roster.length} 位 Agent，可讓同一位扮演多名角色。`;
  if (missing.length || unassigned.length) {
    room.textContent += ` ${missing.length} 位已配對 Agent 不在房間，${unassigned.length} 位尚未配對。`;
  }
  const fullName = (character) => content.characterDatabase?.people[character.id]?.name ?? character.name;
  const agentName = (id) => roster.find((agent) => agent.id === id)?.name ?? id;
  const filter = castingFilter.value;
  const list = world.characters.filter((character) => {
    const agent = castingDraft[character.id] ?? "";
    if (filter === "assigned" && !agent) return false;
    if (filter === "unassigned" && agent) return false;
    if (!needle) return true;
    return [fullName(character), character.name, ...agent ? [agentName(agent), agent] : []].some((text) => String(text).toLowerCase().includes(needle));
  });
  castingList.replaceChildren(...list.map((character) => {
    const row = element("label", "character-casting-row");
    const select2 = element("select");
    const current = castingDraft[character.id] ?? "";
    select2.dataset.character = character.id;
    select2.append(new Option("由遊戲扮演", ""));
    for (const agent of roster) select2.append(new Option(agent.name ?? agent.id, agent.id));
    if (current && !roster.some((agent) => agent.id === current)) select2.append(new Option(`${current}（不在房間）`, current));
    const identity = element("span", "character-casting-identity");
    const picture = element("span", "character-casting-avatar");
    picture.dataset.castingAvatar = character.id;
    identity.append(picture, element("span", "character-casting-name", fullName(character)));
    const marker = element("span", "character-casting-npc", "NPC");
    identity.append(marker);
    const field = element("span", "character-casting-select");
    field.append(select2, element("span", "character-casting-arrow", "▾"));
    field.lastElementChild.setAttribute("aria-hidden", "true");
    select2.value = current;
    select2.setAttribute("aria-label", `${fullName(character)}的扮演者`);
    const updateRow = () => {
      row.dataset.assigned = String(Boolean(select2.value));
      marker.hidden = Boolean(select2.value);
      select2.title = select2.selectedOptions[0]?.text ?? "";
    };
    updateRow();
    select2.addEventListener("change", () => {
      if (select2.value) castingDraft[character.id] = select2.value;
      else delete castingDraft[character.id];
      updateRow();
      castingStatus.textContent = "按「儲存配對」套用修改。";
    });
    row.append(identity, field);
    return row;
  }));
  if (!list.length) {
    const what = filter === "assigned" ? "已指定 Agent 的" : filter === "unassigned" ? "未指定 Agent 的" : "";
    castingList.append(element("p", "character-casting-empty", needle ? `找不到符合「${castingSearch.value.trim()}」的${what}角色。` : `沒有${what || "符合的"}角色。`));
  }
  paintCastingAvatars();
}
function openCharacterCasting(cont) {
  if (!openingAllows("agent")) {
    cont?.();
    return;
  }
  castingContinuation = cont;
  castingDraft = { ...world.getCasting()?.assignments ?? world.defaults() };
  castingSearch.value = "";
  castingFilter.value = "all";
  castingStatus.textContent = "";
  paintCharacterCasting();
  castingDialog.showModal();
  render();
  castingSearch.focus();
}
function saveCharacterCasting(apply) {
  const cont = castingContinuation;
  if (!apply && !cont) {
    castingDialog.close();
    return;
  }
  const assignments = apply ? castingDraft : { ...world.getCasting()?.assignments ?? world.defaults() };
  const reviewed = castingRoomIssues(assignments, world.roster()).signature;
  const casting = { assignments, reviewed };
  if (!progress.edit((next) => {
    next.agentCasting = casting;
  })) {
    if (apply || !cont) {
      castingStatus.textContent = "配對未能儲存，請確認存檔狀態。";
      return;
    }
  } else {
    world.setCasting(casting);
    for (let index = pendingCharacterNotices.length - 1; index >= 0; index--) {
      const notice2 = pendingCharacterNotices[index];
      if (!world.byMember(notice2.id, notice2.characterId)) pendingCharacterNotices.splice(index, 1);
    }
    for (const [agent, notice2] of interactionCharacter) {
      if (!world.byMember(agent, notice2.characterId)) interactionCharacter.delete(agent);
    }
    progress.syncWork();
    save.flush();
  }
  castingDialog.close();
  castingContinuation = void 0;
  if (cont) cont();
  else {
    render();
    locationMenu.focus({ preventScroll: true });
  }
}
function startWithCasting(resume) {
  if (!atTitle || !ready || castingDialog.open || resume && continueButton.disabled) return;
  if (!openingAllows("agent")) {
    enterGame(resume);
    return;
  }
  const stored = world.getCasting();
  const roster = world.roster();
  const issues = castingRoomIssues(stored?.assignments ?? world.defaults(), roster);
  if (world.mode === "live" && (!stored && (roster.length || issues.missing.length) || (issues.missing.length || issues.unassigned.length) && issues.signature !== stored?.reviewed)) {
    openCharacterCasting(() => enterGame(resume));
  } else enterGame(resume);
}
function currentCharacterConversation(id) {
  return [dialogue, phoneTalk, requestedTalk, activeCharacterNotice(id)].find((context) => context?.id === id);
}
function actorForMember(id, explicitCharacter) {
  if (explicitCharacter !== void 0) return world.byMember(id, explicitCharacter);
  const current = currentCharacterConversation(id);
  return current?.characterId ? world.byMember(id, current.characterId) : world.byMember(id);
}
function enterGame(resume) {
  if (!atTitle || !ready || resume && continueButton.disabled) return;
  atTitle = false;
  titleScreen.hidden = true;
  gameBar.hidden = false;
  stage.classList.remove("show-title");
  updateClock();
  guide.hidden = progress.data.welcomeSeen === true || content.pack?.welcome === false;
  if (resume) {
    if (!world.place.locationId) advanceExhausted();
    selected = null;
    render();
    if (worldRecovery) {
      announce(worldRecovery);
      worldRecovery = null;
    }
  } else {
    Object.assign(world.place, positionIn({ worldId: mainWorld }));
    navigate();
  }
}
const titlePlacement = content.artwork.layout.title;
if (titlePlacement) normalizeLayer(document.getElementById("title-heading"), titlePlacement);
stage.classList.add("show-title");
function reloadProgress() {
  progress.load();
  syncOpeningControls();
  world.setCasting?.(progress.data.agentCasting);
  updateTime();
  reading.load(progress.data.readingPreferences);
  updateVisits();
  restoreWorldPosition();
}
const slotDay = (day) => /^\d{4}-(\d{2})-(\d{2})$/.exec(day ?? "")?.slice(1).join("/") ?? "";
const slotClock = (at) => {
  if (!at) return "";
  const time = new Date(at), two = (n) => String(n).padStart(2, "0");
  return `${two(time.getMonth() + 1)}/${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
};
function slotPlace(room) {
  const location = content.locations[room.locationId];
  if (location) return location.name;
  return content.regions[room.regionId]?.name ?? "地圖";
}
let slotMode = null, slotAnswer = null;
function askSlot(question, yes) {
  slotAnswer = yes;
  document.getElementById("save-slot-question").textContent = question;
  document.getElementById("save-slot-confirm").hidden = false;
  document.getElementById("save-slot-no").focus({ preventScroll: true });
}
function closeSlots() {
  slotAnswer = null;
  if (saveSlots.open) saveSlots.close();
}
function renderSlots() {
  const stored = save.slots();
  const list = document.getElementById("save-slot-list");
  const loading = slotMode === "load";
  document.getElementById("save-slots-title").textContent = slotMode === "new" ? "開始新局" : loading ? "讀取存檔" : "存檔";
  document.getElementById("save-slots-note").textContent = loading ? "選一個存檔繼續遊戲。" : "選一格存下目前的進度。自動存檔格由自動存檔和快速存檔寫入。";
  document.getElementById("save-slots-quick").hidden = loading;
  saveSlots.classList.toggle("is-confirm-only", slotMode === "new");
  const rows = [["auto", "自動存檔", stored.auto], ...stored.manual.map((slot, index) => [String(index + 1), `存檔 ${index + 1}`, slot])];
  list.replaceChildren(...rows.map(([id, name, slot]) => {
    const row = element("button", "save-slot");
    row.type = "button";
    row.dataset.slot = id;
    row.dataset.state = !slot ? "empty" : id === "auto" ? "auto" : "normal";
    row.setAttribute("role", "listitem");
    row.disabled = loading ? !slot : id === "auto";
    const thumb = element("span", "slot-thumb", id === "auto" ? "自動" : id);
    thumb.setAttribute("aria-hidden", "true");
    if (id === "auto") thumb.append(element("span", "slot-badge"));
    const place = slot ? `${slotPlace(slot.room)}・${periodNames[slot.room.timeSlot] ?? ""}` : "空白";
    const when = slot ? [slotDay(slot.room.day) && `遊戲日 ${slotDay(slot.room.day)}`, slotClock(slot.savedAt) && `存於 ${slotClock(slot.savedAt)}`].filter(Boolean).join("・") : "";
    row.append(thumb, element("span", "slot-name", name), element("span", "slot-place", place), element("span", "slot-time", when));
    row.setAttribute("aria-label", [name, place, when].filter(Boolean).join("，"));
    row.addEventListener("click", () => chooseSlot(id, slot));
    return row;
  }));
  requestAnimationFrame(markMoreSlots);
}
function markMoreSlots() {
  const list = document.getElementById("save-slot-list");
  list.classList.toggle("has-more", list.scrollTop + list.clientHeight < list.scrollHeight - 4);
}
document.getElementById("save-slot-list").addEventListener("scroll", markMoreSlots, { passive: true });
addEventListener("resize", () => {
  if (saveSlots.open) markMoreSlots();
});
function openSlots(mode) {
  slotMode = mode;
  slotAnswer = null;
  document.getElementById("save-slot-confirm").hidden = true;
  renderSlots();
  if (gameMenu.open) gameMenu.close();
  if (!saveSlots.open) saveSlots.showModal();
  if (mode === "new") askSlot("開始新局會從頭玩起，自動存檔會被新局取代。手動存檔（存檔 1～6）不會動。確定開始新局？", newGame);
  else saveSlots.querySelector("#save-slot-list button:not(:disabled)")?.focus({ preventScroll: true });
}
function chooseSlot(id, slot) {
  if (slotMode === "load") {
    if (!slot) return;
    if (needsStartKey(slot.room)) {
      startKey.open(() => chooseSlot(id, slot));
      return;
    }
    if (id !== "auto" && !save.loadSlot(Number(id))) {
      announce("讀檔失敗，請再試一次。");
      return;
    }
    if (id !== "auto") reloadProgress();
    closeSlots();
    render();
    startWithCasting(true);
    return;
  }
  const write = () => {
    if (!save.saveSlot(Number(id))) {
      announce(save.status().error || "存檔失敗，請再試一次。");
      return;
    }
    renderSlots();
    document.getElementById("save-slot-confirm").hidden = true;
    announce(`已存到存檔 ${id}`);
    saveSlots.querySelector(`[data-slot="${id}"]`)?.focus({ preventScroll: true });
  };
  if (slot) askSlot(`存檔 ${id} 已有進度，要用目前的進度覆蓋嗎？`, write);
  else write();
}
function newGame() {
  const kept = Object.fromEntries(["agentCasting", "readingPreferences"].flatMap((key) => progress.data[key] === void 0 ? [] : [[key, progress.data[key]]]));
  const opening = content.pack ? nextOpening ?? publicOpening() : null;
  nextOpening = null;
  closeSlots();
  if (!save.startNew({ version: 1, characters: {}, ...kept, ...opening ? { opening } : {} })) {
    announce(save.status().error || "無法開始新局。");
    return;
  }
  reloadProgress();
  render();
  startWithCasting(false);
}
document.getElementById("save-slot-yes").addEventListener("click", () => {
  const yes = slotAnswer;
  slotAnswer = null;
  yes?.();
});
document.getElementById("save-slot-no").addEventListener("click", () => {
  slotAnswer = null;
  if (slotMode === "new") {
    closeSlots();
    startButton.focus({ preventScroll: true });
    return;
  }
  document.getElementById("save-slot-confirm").hidden = true;
});
document.getElementById("save-slots-close").addEventListener("click", closeSlots);
document.getElementById("save-slots-quick").addEventListener("click", () => {
  save.flush();
  renderSlots();
  announce(save.status().error || "已快速存檔（寫進自動存檔）");
});
saveSlots.addEventListener("close", () => {
  if (saveSlots.open) return;
  slotAnswer = null;
  if (atTitle) render();
});
function beginNewGame(opening = null) {
  if (!atTitle || !ready || castingDialog.open) return;
  nextOpening = opening;
  if (save.slots().auto) openSlots("new");
  else newGame();
}
startButton.addEventListener("click", () => beginNewGame());
const startKey = createStartKeyDialog({
  trigger: document.getElementById("hidden-start"),
  decoy: document.getElementById("gift-code"),
  dialog: document.getElementById("start-key"),
  // The game in play is read again: its save may hold what only the hidden start's characters have.
  onOpen(then) {
    if (readingDialog.open) readingDialog.close();
    reloadProgress();
    if (then) then();
    else beginNewGame(hiddenOpening());
  }
});
continueButton.addEventListener("click", () => {
  if (!atTitle || !ready || castingDialog.open || continueButton.disabled) return;
  openSlots("load");
});
saveButton.addEventListener("click", () => openSlots("save"));
quickSaveButton.addEventListener("click", () => {
  save.flush();
  if (gameMenu.open) gameMenu.close();
  announce(save.status().error || "已快速存檔（寫進自動存檔）");
});
for (const [id, label] of Object.entries(timeSlots)) {
  const option = element("option", "", label);
  option.value = id;
  timeOverride.append(option);
}
timeOverride.addEventListener("change", () => {
  const changed = updateTime();
  if (updateVisits() || changed) render();
});
render();
if (!bridge) {
  announce("請從 AgEnD 的「星象酒館」場景開始。", 0);
} else {
  bridge.on("init", initialize);
  bridge.on("members", ({ members }) => {
    if (!ready) return;
    world.setMembers(members);
    if (castingDialog.open) paintCharacterCasting();
    else if (openingAllows("agent") && !atTitle && !dialogue && !requestedTalk && !phoneTalk && phoneHost.hidden && !story.active && !minigames.active && !wardrobe.active && !battle.active && !gameMenu.open) {
      const stored = world.getCasting();
      const issues = castingRoomIssues(stored?.assignments ?? world.defaults(), world.roster());
      if (issues.signature !== stored?.reviewed && (issues.missing.length || issues.unassigned.length)) {
        openCharacterCasting(() => {
        });
      }
    }
    recheckMembers();
  });
  bridge.on("state", ({ id, state }) => {
    if (ready) {
      world.setState(id, state);
      recheckMembers();
    }
  });
  bridge.on("asset", assets.receive);
  bridge.on("saved", save.receive);
  bridge.on("env", ({ visible: value }) => {
    visible = value !== false;
    updateClock();
  });
  bridge.on("dialogue", ({ id, phase }) => {
    if (phoneTalk?.id === id) {
      if (phase === "open") {
        world.focusAgent(id, phoneTalk.characterId);
        world.holdWorkRoute(id, phoneTalk.characterId);
      }
      if (phase === "sent") {
        phoneTalk.sent = true;
        progress.addCharacterHistory(phoneTalk.characterId, "sent");
      }
      if (phase === "closed") {
        const previous = phoneTalk;
        phoneTalk = null;
        world.releaseWorkRoute(previous.characterId);
        if (previous.sent && !progress.spendAction()) announce("這次對話的行動未能儲存。");
        if (!previous.closing) phone.close();
        else if (phoneHost.hidden && !world.place.locationId) advanceExhausted();
        scheduleRender();
      }
      return;
    }
    if (phase === "open") {
      const request = requestedTalk?.id === id ? requestedTalk : null;
      const person = actorForMember(id, request?.characterId);
      if (person) {
        world.focusAgent(id, person.id);
        world.holdWorkRoute(id, person.id);
        setDialogue({ id, characterId: person.id, phase, intent: request?.intent ?? null });
      }
    }
    if (dialogue?.id !== id) return;
    if (phase === "sent") {
      progress.addCharacterHistory(dialogue.characterId, "sent");
      if (dialogue.intent === "work") progress.requestWork(dialogue.characterId);
      setDialogue({ ...dialogue, phase });
    }
    if (phase === "closed") {
      const failed = dialogue.phase === "sent" && dialogue.intent && !dialogue.usedAction && !progress.spendAction((next) => {
        const character = world.byMember(id, dialogue.characterId);
        if (dialogue.intent === "talk" && character) {
          quests.record(next, { event: "greet", characters: [character.id] });
          dailyRequests.contact(character.id, next);
        }
      });
      setDialogue(null);
      if (failed) announce("這次對話的行動未能儲存。");
    }
  });
  bridge.on("talk.result", ({ req, ok }) => {
    if (requestedTalk?.req === req && !ok) {
      setDialogue(null);
      announce("目前無法開啟對話。");
      return;
    }
    if (phoneTalk?.req !== req || ok) return;
    phoneTalk = null;
    queuePhoneRetry();
  });
  bridge.on("talk.phone-action", ({ id, action, key }) => phone.hostAction(id, action, key));
  bridge.on("scene.action", handleSceneAction);
  bridge.on("scene.event.accepted", ({ id, event, period }) => {
    if (event === "daily_request_ready" && dailyRequests.deliverForAgent(id, period)) scheduleRender();
  });
  bridge.on("scene.action.cancel", ({ id }) => {
    const characterId = errandCharacter.get(id);
    const person = sceneActionsEnabled && actorForMember(id, characterId);
    errandCharacter.delete(id);
    if (person && world.clearActorMove(person.id)) {
      clearMovedSelection();
      render();
    }
  });
  bridge.on("scene.actions.query", ({ id, request }) => {
    if (!sceneActionsEnabled || !openingAllows("agent") || typeof request !== "string") return;
    const person = actorForMember(id);
    const alternatives = world.charactersForMember(id);
    if (person || alternatives.length) {
      const data = person ? sceneActorState(person) : { assigned_characters: alternatives.map((character) => character.id) };
      bridge.send("scene.actions.state", { request, data });
    }
  });
  bridge.on("answered", ({ agent, at, ref, characterId }) => {
    const person = actorForMember(agent, characterId);
    if (person && (characterId !== void 0 || currentCharacterConversation(agent))) {
      progress.addCharacterHistory(person.id, "answered", at || Date.now(), "", ref);
    }
    if (interactionCharacter.delete(agent)) updateCastingNotices();
  });
  bridge.on("talk", ({ id, kind, at, ref, characterId }) => {
    const person = actorForMember(id, characterId);
    if (!ready || !person) return;
    if (kind === "heard") progress.heard(person);
    if (kind === "answered") {
      if (characterId !== void 0 || currentCharacterConversation(id)) {
        progress.addCharacterHistory(person.id, "answered", at || Date.now(), "", ref);
      }
      if (interactionCharacter.delete(id)) updateCastingNotices();
    }
    if (kind === "answered" && progress.answered(person, at, ref)) {
      phone.readVisibleReport(person.id);
      updateVisits();
      announce(`${person.name}有回報待收。`);
    }
    scheduleRender();
  });
  bridge.send("ready", {});
}
document.addEventListener("visibilitychange", updateClock);
rotatePhone.addEventListener("change", updateClock);
window.addEventListener("pagehide", () => {
  if (ready) {
    progress.tick(true);
    save.flush();
  }
  assets.release();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) scheduleRender();
});
setInterval(() => {
  if (!ready || atTitle || !visible || document.hidden) return;
  const updated = progress.tick();
  const expired = reaction && !faceLine(selected && world.character(selected.id)) && clock.time() >= reaction.until;
  const emoteExpired = faceEmote && clock.time() >= faceEmote.until;
  if (expired) reaction = null;
  if (emoteExpired) faceEmote = null;
  const timeChanged = updateTime();
  const moved = updateVisits();
  const expiredMoves = world.expireActorMoves();
  if (expiredMoves && !dialogue) clearMovedSelection();
  if (visible && !document.hidden && !story.active && !minigames.active) {
    dailyRequests.sync(sceneActionsEnabled && !openingLocked() ? (fields) => bridge.send("scene.event", fields) : null);
  }
  if (updated || expired || emoteExpired || timeChanged || moved || expiredMoves || levelUp.due()) scheduleRender();
  const panel = portrait.querySelector(".face-location");
  const person = selected && world.character(selected.id);
  if (panel && person) checkControls(panel, person);
}, 250);
