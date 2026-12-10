// Game scene runtime: story.
function createStoryPlayer(host, { content, world, progress, quests, clock, reading, refresh, feedback, canLaunch, launch, followUp }) {
  const glyphs = new Intl.Segmenter("zh-Hant", { granularity: "grapheme" });
  let running = null;
  let frame = null;
  let autoTimer;
  let transcript;
  let scene;
  let backdrop;
  let portraits;
  let panel;
  let choices;
  let paintedBackdrop = null;
  const locationsByDayBackground = new Map(Object.values(content.locations).filter((location) => location.nightBackground || location.eveningBackground).map((location) => [location.background, location]));
  const paintedPortraits = /* @__PURE__ */ new Map();
  function autoAdvance(advance, body) {
    clearTimeout(autoTimer);
    const due = clock.time() + 1500;
    const check = () => {
      const unreadBelow = body.scrollTop + body.clientHeight < body.scrollHeight - 1;
      if (unreadBelow || clock.time() < due) autoTimer = setTimeout(check, 240);
      else advance();
    };
    autoTimer = setTimeout(check, 1500);
  }
  function availableAt(locationId) {
    if (!locationId) return [];
    const place = { ...world.place, locationId };
    const present = new Set(world.atLocation(locationId).map(({ id }) => id));
    return Object.values(content.stories).filter((pack) => !completed(pack.id) && requirementsMet(pack.when, progress.data, place) && (pack.when?.holdCharacter ? world.canHold(pack.when.presentCharacters, locationId) && pack.when.presentCharacters.every((id) => canMeet(world.character(id))) : (pack.when?.presentCharacters ?? []).every((id) => present.has(id))));
  }
  const available = () => availableAt(world.place.locationId);
  function waiting() {
    const locationId = world.place.locationId;
    if (!locationId) return [];
    const ready = new Set(available().map(({ id }) => id));
    const periods = { morning: "早上", noon: "中午", evening: "傍晚", night: "夜間" };
    return Object.values(content.stories).flatMap((pack) => {
      const { presentCharacters, locationId: target, timeSlot, timeSlots, ...prerequisites } = pack.when ?? {};
      if (!presentCharacters?.length || target !== locationId || ready.has(pack.id) || completed(pack.id) || !requirementsMet(prerequisites, progress.data, world.place)) return [];
      const people = presentCharacters.map((id) => content.characters[id].name).join("、");
      return [`「${pack.name}」：${people}目前無法在此觸發劇情。請在${(timeSlots ?? [timeSlot]).map((slot) => periods[slot]).join("或")}再來。`];
    });
  }
  function completed(id) {
    return hasCompletedStory(progress.data, id);
  }
  function open(id, replay = false) {
    if (running || !Object.hasOwn(content.stories, id)) return false;
    if (!progress.canAct) {
      feedback("本時段行動已用完。");
      return false;
    }
    const pack = replay ? completed(id) ? content.stories[id] : null : available().find((story) => story.id === id);
    if (!pack) return false;
    const locationId = replay ? pack.when?.locationId ?? world.place.locationId : world.place.locationId;
    const timeSlot = pack.when?.timeSlot ?? world.place.timeSlot;
    running = {
      pack,
      replay,
      locationId,
      timeSlot,
      sceneLocationId: locationId,
      background: locationBackground(content.locations[locationId], timeSlot) ?? content.world.mapImage,
      companions: world.atLocation(locationId).map(({ id: id2 }) => id2),
      pictures: [],
      key: pack.start,
      node: null,
      reveal: null,
      line: null
    };
    if (!replay && pack.when?.holdCharacter) world.setStoryHolds(pack.when.presentCharacters, pack.when.locationId);
    transcript = [];
    backdrop = element("div", "story-background");
    portraits = element("div", "story-portraits");
    for (const slot of storyPortraitSlots) {
      const layer = element("div", "story-slot");
      layer.dataset.slot = slot;
      portraits.append(layer);
    }
    const title = element("div", "story-header");
    title.append(
      element("span", "story-mode", replay ? "回想" : "劇情"),
      element("h2", "", pack.name),
      button("離開劇情", () => close(), "story-exit")
    );
    scene = element("div", "story-scene");
    scene.append(backdrop, portraits, title);
    host.replaceChildren(scene);
    host.hidden = false;
    enter(pack.start);
    return true;
  }
  function close() {
    cancelAnimationFrame(frame);
    clearTimeout(autoTimer);
    world.setStoryHolds([], null);
    running = null;
    paintedBackdrop = null;
    paintedPortraits.clear();
    host.hidden = true;
    host.replaceChildren();
    refresh();
  }
  function finish(action = null) {
    const { pack, node, key, replay, locationId } = running;
    if (replay) {
      if (!progress.spendAction()) {
        renderPanel("回想結束", "目前無法儲存行動。", () => finish(), "重試完成");
        return;
      }
      close();
      feedback("回想結束。");
      return;
    }
    const done = progress.spendAction((next) => {
      if (!progress.grantOnce(next, `story:${pack.id}`, node.rewards ?? [])) return false;
      next.stories = { ...next.stories, [pack.id]: { completed: true, ending: key, companions: running.companions } };
      if (node.setFlags?.length) next.eventFlags = { ...next.eventFlags, ...Object.fromEntries(node.setFlags.map((id) => [id, true])) };
      quests.record(next, { event: "storyCompleted", storyId: pack.id });
      if (action?.type === "quest" && !quests.acceptInto(next, action.questId, true)) return false;
      if (action?.type === "minigame" && !canLaunch(action.minigameId, locationId, next)) return false;
    });
    if (!done) {
      if (node.actions?.length) endOptions("目前無法完成這個選擇。可以重試，或選「稍後」。");
      else renderPanel("劇情結束", "完成紀錄尚未儲存。可再試一次，或離開後重看。", () => finish(), "重試完成");
      refresh();
      return;
    }
    close();
    feedback(quests.rewardSummary(node.rewards ?? []) || "劇情完成。");
    if (action?.type === "minigame") {
      launch(action.minigameId, (result) => {
        const response = result.passed ? action.response : action.failureResponse ?? action.response;
        if (response) followUp(response);
      });
    } else if (action?.response) followUp(action.response);
  }
  function endOptions(text = "接下來想做什麼？") {
    const buttons = running.node.actions.map((action) => {
      const choice = button(action.label, () => finish(action));
      if (action.type === "minigame" && progress.data.actionsLeft < 2) {
        choice.disabled = true;
        choice.title = "劇情結束後的行動不足";
      }
      return choice;
    });
    buttons.push(button("稍後", () => finish()));
    renderChoices(text, buttons);
  }
  function renderChoices(prompt, buttons) {
    choices?.remove();
    const { speaker, text, affiliation } = running.line ?? { speaker: "旁白", text: "" };
    renderPanel(speaker, text, null, null, affiliation);
    choices = element("section", "story-choices");
    const heading = element("p", "story-choice-prompt", prompt);
    heading.id = "story-choice-prompt";
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-labelledby", heading.id);
    const list = element("div", "story-choice-list");
    list.append(...buttons);
    choices.append(heading, list);
    scene.append(choices);
    list.querySelector("button:not(:disabled)")?.focus();
    refresh();
  }
  function renderPanel(speaker, text, action, label, affiliation) {
    panel?.remove();
    panel = element("section", action ? "story-dialogue has-advance" : "story-dialogue");
    const heading = element("div", "story-speaker-line");
    heading.append(element("h3", "story-speaker", speaker));
    if (affiliation) heading.append(element("span", "story-affiliation", affiliation));
    panel.append(heading);
    const body = element("div", "story-text", text);
    body.tabIndex = 0;
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", "劇情台詞");
    panel.append(body);
    const readingTools = element("div", "story-reading-tools");
    const auto = button("自動", () => {
      reading.toggle();
      auto.setAttribute("aria-pressed", String(reading.auto));
      if (reading.auto && nextButton?.textContent === "下一句") autoAdvance(action, body);
      if (!reading.auto) clearTimeout(autoTimer);
    });
    auto.setAttribute("aria-pressed", String(reading.auto));
    if (!action) auto.disabled = true;
    const history = button("紀錄", () => {
      clearTimeout(autoTimer);
      body.removeAttribute("aria-hidden");
      panel.querySelector(".sr-only")?.remove();
      body.replaceChildren(...transcript.map(({ speaker: speaker2, text: text2 }) => element("span", "story-transcript-line", `${speaker2}　${text2}`)));
      if (!transcript.length) body.textContent = "這一幕還沒有台詞。";
      body.scrollTop = body.scrollHeight;
    });
    readingTools.append(history, auto);
    panel.append(readingTools);
    let nextButton = null;
    if (action) {
      const controls = element("div", "story-controls");
      nextButton = button(label, action);
      controls.append(nextButton);
      panel.append(controls);
      panel.addEventListener("click", (event) => {
        const scrollingText = body.contains(event.target) && body.scrollHeight > body.clientHeight;
        if (!scrollingText && !event.target.closest("button")) action();
      });
    }
    scene.append(panel);
    return { body, nextButton };
  }
  function enter(key) {
    if (!running) return;
    cancelAnimationFrame(frame);
    clearTimeout(autoTimer);
    choices?.remove();
    choices = null;
    const node = running.pack.nodes[key];
    Object.assign(running, { key, node, reveal: null });
    if (node.type === "end") {
      if (!running.replay && node.actions?.length) endOptions();
      else finish();
      return;
    }
    if (node.type === "choice") {
      const place = { ...world.place, locationId: running.locationId };
      const buttons = node.options.map((option) => {
        const choose = button(option.label, () => {
          if (running?.key === key && requirementsMet(option.when, progress.data, place)) enter(option.next);
        });
        choose.disabled = !requirementsMet(option.when, progress.data, place);
        if (choose.disabled) choose.title = "條件尚未達成";
        return choose;
      });
      renderChoices(node.text, buttons);
      return;
    }
    if (node.background !== void 0) {
      const location = locationsByDayBackground.get(node.background);
      if (location) running.sceneLocationId = location.id;
      running.background = locationBackground(location, running.timeSlot) ?? node.background;
    }
    if (node.portraits !== void 0) running.pictures = node.portraits;
    const person = content.characters[node.speakerId];
    const speaker = person?.name ?? "旁白";
    running.line = { speaker, text: node.text, affiliation: person?.affiliation, speakerId: node.speakerId };
    const steps = Array.from(glyphs.segment(node.text), ({ segment }) => segment);
    const animationsOff = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const delay = reading.delay;
    transcript.push({ speaker, text: node.text });
    const advance = () => {
      if (running?.key !== key) return;
      if (running.reveal.shown < steps.length) {
        showText(steps.length);
        return;
      }
      enter(node.next);
    };
    const { body, nextButton } = renderPanel(speaker, "", advance, "顯示整句", person?.affiliation);
    body.setAttribute("aria-hidden", "true");
    const accessibleText = element("p", "sr-only", node.text);
    body.after(accessibleText);
    const started = clock.time();
    running.reveal = { shown: 0 };
    function showText(count) {
      running.reveal.shown = count;
      body.textContent = steps.slice(0, count).join("");
      if (count === steps.length) {
        nextButton.textContent = "下一句";
        cancelAnimationFrame(frame);
        accessibleText.remove();
        body.removeAttribute("aria-hidden");
        if (reading.auto) autoAdvance(advance, body);
      }
    }
    function type() {
      if (running?.key !== key || running.reveal.shown >= steps.length) return;
      const count = Math.min(steps.length, 1 + Math.floor((clock.time() - started) / delay));
      if (count > running.reveal.shown) showText(count);
      if (count < steps.length) frame = requestAnimationFrame(type);
    }
    if (animationsOff || delay === 0) showText(steps.length);
    else type();
    nextButton.focus();
    refresh();
  }
  function imageName(look) {
    const person = content.characters[look.characterId];
    const appearance = resolveLocationOutfit(content, person, running.sceneLocationId, look.outfit);
    return appearance?.outfit ? outfitPicture(person, appearance.outfit, look.expression, assets.has) : appearance?.normal;
  }
  function wanted() {
    if (!running) return [];
    return [running.background, ...running.pictures.map(imageName)];
  }
  function paint() {
    if (!running) return;
    const count = running.pictures.length;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (!width || !height) return;
    const { stations } = portraitLayout(width, height, "story", count, content.artwork.portraitWidth);
    scene.style.setProperty("--story-type-size", `${Math.min(26, Math.max(15, height * 0.0295))}px`);
    const looks = new Map(running.pictures.map((look) => [storyPortraitSlot(look.slot, count), look]));
    const dialogue = storyDialogueRect(width, height);
    scene.style.setProperty("--story-panel-height", `${dialogue.bottom - dialogue.top}px`);
    panel.style.left = `${dialogue.left}px`;
    panel.style.right = `${width - dialogue.right}px`;
    panel.style.bottom = `${height - dialogue.bottom}px`;
    panel.style.height = `${dialogue.bottom - dialogue.top}px`;
    const nextBackdrop = assets.get(running.background);
    if (nextBackdrop !== paintedBackdrop) {
      paintedBackdrop = nextBackdrop;
      backdrop.replaceChildren(...nextBackdrop ? [photoCanvas(nextBackdrop)] : []);
    }
    for (const layer of portraits.children) {
      const slot = layer.dataset.slot;
      const person = looks.get(slot);
      const image = person ? assets.get(imageName(person)) : null;
      const previous = paintedPortraits.get(slot);
      if (image !== previous?.image || person?.characterId !== previous?.characterId) {
        paintedPortraits.set(slot, { image, characterId: person?.characterId });
        layer.replaceChildren(...image ? [portraitCanvas(image, "story-figure")] : []);
      }
      if (person && image) {
        const actor = content.characters[person.characterId];
        const { outfit } = resolveLocationOutfit(content, actor, running.sceneLocationId, person.outfit);
        const offsetY = actor.outfits?.[outfit]?.offsetY;
        placePortrait(layer.firstElementChild, width, height, stations[slot], offsetY, dialogue);
      }
    }
  }
  return { available, availableAt, waiting, completed: () => Object.values(content.stories).filter((pack) => completed(pack.id)), open, wanted, paint, get active() {
    return Boolean(running);
  } };
}
