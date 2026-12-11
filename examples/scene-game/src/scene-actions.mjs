// Game scene runtime: scene actions.
export const sceneMoods = Object.freeze({
  heart: { label: "心動", expression: "happy" },
  note: { label: "開心", expression: "happy" },
  tangle: { label: "煩躁", expression: "troubled", alternative: "angry" },
  lines_blue: { label: "尷尬", expression: "troubled" },
  lines_pink: { label: "害羞", expression: "shy" },
  sweat: { label: "緊張", expression: "troubled" },
  exclaim: { label: "驚訝", expression: "surprised" },
  question: { label: "疑惑", expression: "normal" },
  dots: { label: "無言", expression: "normal" },
  anger: { label: "生氣", expression: "angry", alternative: "troubled" },
  zzz: { label: "想睡", expression: "sleepy" },
  sparkle: { label: "期待", expression: "happy" }
});
export function moodAsset(id) {
  return `ui/mood-${id.replaceAll("_", "-")}.webp`;
}
export const errandSeconds = Object.freeze({ min: 5, max: 300 });
export const errandDescriptionLimit = 100;
export const sceneActions = Object.freeze({
  follow: { domain: null, run: (scene) => scene.move("follow") },
  stay: { domain: null, run: (scene) => scene.move("stay") },
  go_to: { domain: "locations", run: (scene, id) => scene.move("go_to", id) },
  errand: { domain: "locations", parameters: ["locationId", "description", "durationSeconds"], run: (scene, details) => scene.errand(details) },
  cancel_errand: { domain: null, run: (scene) => scene.cancelErrand() },
  give_item: { domain: "items", run: (scene, id) => scene.giveItem(id) },
  set_mood: { domain: "moods", run: (scene, id) => scene.setMood(id) },
  emote: { domain: "expressions", run: (scene, id) => scene.emote(id) },
  pass_time: { domain: "timeReasons", run: (scene, reason) => scene.passTime(reason) },
  sit_with: { domain: null, run: (scene) => scene.sit() },
  pat_head: { domain: null, run: (scene) => scene.interact("pat") },
  receive_gift: { domain: "gifts", run: (scene, id) => scene.interact("gift", id) },
  receive_snack: { domain: "snacks", run: (scene, id) => scene.interact("feed", id) },
  change_outfit: { domain: "outfits", run: (scene, id) => scene.changeOutfit(id) },
  view_story: { domain: "stories", run: (scene, id) => scene.openStory(id) },
  play_game: { domain: "minigames", run: (scene, id) => scene.openGame(id) }
});
export const scenePlayerActions = Object.freeze({
  select_character: "characters",
  dismiss_face_line: {},
  open_location_tasks: {},
  select_location_minigame: "minigames",
  configure_daily_requests: {},
  open_game_menu: {},
  browse_memories: {},
  replay_story: "stories",
  return_to_title: {},
  enter_world: "gateways",
  return_to_main_world: {},
  open_building: "buildings",
  leave_building: {},
  collect_work_report: "boundCharacters",
  open_battle_hub: {},
  select_battle: "battles",
  choose_battle_character: "battleCharacters",
  give_battle_command: "battleCommands",
  browse_battle_chapters: {},
  choose_battle_difficulty: "battleDifficulties",
  edit_battle_lineup: {},
  train_battle_character: "battleCharacters",
  purchase_battle_goods: {},
  leave_battle_hub: {}
});
export function scenePoseFor(action, argument) {
  if (action === "sit_with") return "sit";
  if (action === "give_item") return "give";
  return action === "pass_time" && argument === "nap" ? "nap" : void 0;
}
export const sceneEvents = Object.freeze({
  daily_request_ready: "dailyRequestQuests",
  task_request_available: "phoneTasks",
  invitation_available: "phoneInvitations",
  story_available: "stories",
  work_report_available: "boundCharacters"
});
export const sceneStateFields = [
  "character_id",
  "character_name",
  "assigned_characters",
  "interaction",
  "location",
  "world_id",
  "building_id",
  "location_outfit",
  "time_slot",
  "remaining_actions",
  "affection_level",
  "nearby_characters",
  "seen_characters",
  "items",
  "stories_seen_together",
  "activity",
  "remaining_seconds",
  "task_period",
  "work_report_pending",
  "mood",
  "errand",
  "daily_request",
  "battle",
  "last_refusal"
];
export function sceneActionChoices(content, domain) {
  if (!domain) return [];
  if (domain === "characters") return Object.values(content.characters).filter((person) => !person.storyOnly).map(({ id }) => id);
  if (domain === "battleCharacters") return Object.keys(content.battleBalance?.characters ?? {});
  if (domain === "battleCommands") return content.battleBalance ? ["cast-card", "target", "pause", "speed", "auto", "banner"] : [];
  if (domain === "battleDifficulties") return [...new Set(Object.values(content.battles ?? {}).flatMap((stage) => Object.keys(stage.difficulties)))];
  if (domain === "items") return Object.keys(content.world.itemNames ?? content.world.gifts ?? {});
  if (domain === "dailyRequestQuests") return [...new Set(Object.values(content.world.dailyRequests?.templates ?? {}).map(({ questId }) => questId))];
  if (domain === "moods") return Object.keys(sceneMoods);
  if (domain === "expressions") return ["happy", "shy", "angry", "sleepy", "surprised", "troubled"];
  if (domain === "timeReasons") return ["nap", "rest", "chat"];
  if (domain === "boundCharacters") return Object.values(content.characters).filter(({ agentId }) => Boolean(agentId)).map(({ id }) => id);
  if (domain === "outfits") {
    return [...new Set(Object.values(content.characters).flatMap(({ outfits }) => Object.keys(outfits ?? {})))];
  }
  if (domain === "phoneTasks" || domain === "phoneInvitations") {
    const kind = domain === "phoneTasks" ? "task" : "invitation";
    return Object.entries(content.invitations).filter(([, entry]) => entry.kind === kind).map(([id]) => id);
  }
  if (domain === "gifts" || domain === "snacks") {
    const kind = domain === "gifts" ? "gift" : "feed";
    return Object.entries(content.world.gifts).filter(([, item]) => item.kind === kind).map(([id]) => id);
  }
  return Object.keys(content[domain] ?? {});
}
export function runSceneAction(content, action, arg, scene) {
  const implementation = Object.hasOwn(sceneActions, action) ? sceneActions[action] : null;
  const declared = content.agentActions?.find(({ id }) => id === action);
  if (!implementation || !declared || !scene) return false;
  if (action === "errand") {
    if (!arg || typeof arg !== "object" || Array.isArray(arg) || Object.keys(arg).length !== implementation.parameters.length || !implementation.parameters.every((name) => Object.hasOwn(arg, name))) return false;
    const { locationId, description, durationSeconds } = arg;
    if (!declared.parameters[0].values.includes(locationId) || typeof description !== "string" || !description.trim() || description.length > errandDescriptionLimit || /[\u0000-\u001f\u007f]/u.test(description) || !Number.isInteger(durationSeconds) || durationSeconds < errandSeconds.min || durationSeconds > errandSeconds.max) return false;
    return implementation.run(scene, { locationId, description: description.trim(), durationSeconds }) === true;
  }
  const allowed = implementation.domain ? declared.args.includes(arg) : arg === void 0;
  return allowed && implementation.run(scene, arg) === true;
}
