// Game scene runtime: minigames.
function createMinigames(host, { content, world, progress, quests, clock, refresh }) {
  const engines = {
    "pair-match": {
      create: createPairMatch,
      maxScore: (pack) => pack.params.pairs.length,
      startLabel: "開始配對",
      passedLabel: "配對通過",
      instructions: (pack) => `在 ${pack.params.timeLimitSeconds} 秒內找出成對的兩張牌。每配對一組得 1 分，${pack.passScore} 分通過。`,
      detail: (result) => `翻牌 ${result.moves} 回合`,
      pictures: (pack) => [pack.theme.cardBack, ...pack.params.pairs.flatMap(({ left, right }) => [left, right])]
    },
    "hidden-find": {
      create: createHiddenFind,
      maxScore: (pack) => pack.params.findCount,
      startLabel: "開始巡邏",
      passedLabel: "巡邏通過",
      instructions: (pack) => `在 ${pack.params.timeLimitSeconds} 秒內找到 ${pack.passScore} 個可疑物。點錯一次扣 ${pack.params.missPenaltySeconds} 秒。`,
      detail: (result) => `找錯 ${result.misses} 次`,
      pictures: (pack, game) => game ? game.pictures() : pack.params.points.flatMap(({ image, icon }) => [image, icon])
    }
  };
  let active = null;
  let backdrop;
  let ambience;
  let field;
  let drawnBackground = null;
  const packs = Object.values(content.minigames).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  function label(pack, recommend = true) {
    const family = pack.countsAs ?? pack.id;
    const attempted = packs.some((game) => (game.countsAs ?? game.id) === family && Object.hasOwn(progress.data.minigames ?? {}, game.id));
    const suffix = pack.difficulty ? `　${pack.difficulty}・${pack.params.timeLimitSeconds} 秒` : "";
    return `${pack.name}${suffix}${recommend && pack.recommended && !attempted ? "（推薦）" : ""}`;
  }
  function getPack(id) {
    return Object.hasOwn(content.minigames, id) ? content.minigames[id] : null;
  }
  function entryLocation(pack) {
    return pack.entryLocationId ?? pack.when?.locationId;
  }
  function canStart(id, fromTask, locationId = world.place.locationId, data = progress.data) {
    const pack = getPack(id);
    if (!pack || !data.actionsLeft || !requirementsMet(pack.when, data, { ...world.place, locationId })) return false;
    const location = entryLocation(pack);
    return fromTask || Boolean(locationId && (!location || location === locationId));
  }
  function availableAt(locationId) {
    return packs.filter((pack) => canStart(pack.id, false, locationId));
  }
  const hasEntryAt = (id) => Boolean(id && packs.some((pack) => !entryLocation(pack) || entryLocation(pack) === id));
  function close() {
    const previous = active;
    previous?.game?.stop();
    if (previous?.pauseMenu?.open) previous.pauseMenu.close();
    active = null;
    drawnBackground = null;
    host.hidden = true;
    host.replaceChildren();
    refresh();
    if (previous?.outcome) previous.onReturn?.(previous.outcome);
  }
  function settle(result) {
    const { pack } = active;
    const max = active.engine.maxScore(pack);
    if (!Number.isSafeInteger(result.score) || result.score < 0 || result.score > max) return null;
    const passed = result.score >= pack.passScore;
    const wonKey = `${pack.engine === "hidden-find" ? "minigameWon" : "minigame"}:${pack.id}`;
    const rewards = [];
    const ok = progress.edit((next) => {
      const best = bounded(next.minigames?.[pack.id]?.bestScore, max);
      next.minigames = { ...next.minigames, [pack.id]: { attempted: true, bestScore: Math.max(result.score, best) } };
      if (!passed) return;
      if (!Object.hasOwn(next.rewardsClaimed, wonKey)) {
        if (!progress.grantOnce(next, wonKey, pack.rewards)) return false;
        rewards.push(...pack.rewards);
      }
      if (pack.dailyRewards?.length) {
        const today = next.quotaPeriod;
        const saved = next.minigameRewardDays?.[pack.id];
        if (newTaskPeriod(legacyGamePeriod(saved) || saved, today)) {
          if (!progress.grantRewards(next, pack.dailyRewards)) return false;
          next.minigameRewardDays = { ...next.minigameRewardDays, [pack.id]: today };
          rewards.push(...pack.dailyRewards);
        }
      }
      quests.record(next, { event: "minigamePassed", minigames: [pack.id, pack.countsAs] });
    });
    return ok ? { passed, rewards } : null;
  }
  function results(result) {
    active.game?.stop();
    active.game = null;
    if (active.pauseButton) active.pauseButton.hidden = true;
    const resultCard = element("section", "mini-summary");
    const saved = settle(result);
    active.outcome = saved;
    const { pack, engine } = active;
    resultCard.append(element("h3", "", saved?.passed ? engine.passedLabel : "本回合結束"));
    resultCard.append(element("p", "", `得分 ${result.score}/${engine.maxScore(pack)}　${engine.detail(result)}　剩餘 ${result.seconds} 秒`));
    if (!saved) {
      resultCard.append(element("p", "", "成績與獎勵尚未儲存。"), button("重試儲存成績", () => results(result)));
    } else if (saved.rewards.length) {
      resultCard.append(element("p", "", quests.rewardSummary(saved.rewards)));
    } else if (!saved.passed) {
      resultCard.append(element("p", "", `通過需要 ${active.pack.passScore} 分。`));
    }
    resultCard.append(button("返回", close, "mini-return"));
    field.replaceChildren(resultCard);
    resultCard.querySelector("button").focus();
    refresh();
  }
  function start() {
    if (!active || active.game || active.started) return;
    const { id } = active.pack;
    if (!progress.spendAction((next) => {
      if (!Object.hasOwn(next.minigames ?? {}, id)) {
        next.minigames = { ...next.minigames, [id]: { attempted: true, bestScore: 0 } };
      }
    })) {
      field.querySelector(".mini-start-error")?.remove();
      field.append(element("p", "mini-start-error", "目前無法開始小遊戲。"));
      return;
    }
    active.game = active.engine.create(active.pack, field, clock, results);
    active.started = true;
    if (active.pauseButton) active.pauseButton.hidden = false;
    refresh();
    active.game.start();
  }
  function patrolPauseControls() {
    const menu = element("dialog", "mini-pause-menu");
    menu.setAttribute("aria-labelledby", "patrol-pause-title");
    const heading = element("h3", "", "巡邏暫停");
    heading.id = "patrol-pause-title";
    const pause = button("暫停", () => {
      menu.showModal();
      refresh();
    }, "mini-patrol-pause");
    pause.hidden = true;
    const resume = () => {
      menu.close();
      pause.focus({ preventScroll: true });
      refresh();
    };
    menu.addEventListener("cancel", (event) => {
      event.preventDefault();
      resume();
    });
    const actions = element("div", "mini-pause-actions");
    actions.append(button("繼續巡邏", resume), button("離開小遊戲", close));
    menu.append(heading, actions);
    active.pauseMenu = menu;
    active.pauseButton = pause;
    return [pause, menu];
  }
  function open(id, fromTask, onReturn) {
    if (active || !canStart(id, fromTask)) return false;
    const pack = getPack(id);
    const engine = engines[pack.engine];
    active = { pack, engine, game: null, started: false, onReturn };
    const title = element("div", "mini-header");
    title.append(element("h2", "", label(pack)));
    ambience = element("div", "mini-ambience");
    backdrop = element("div", "mini-backdrop");
    const layer = element("div", "mini-layout image-layer");
    field = element("div", "mini-field");
    const rect = content.artwork.layout.games[pack.theme.background];
    const hiddenFind = pack.engine === "hidden-find";
    if (!hiddenFind) title.append(button("離開小遊戲", close));
    host.classList.toggle("is-hidden-find", hiddenFind);
    if (hiddenFind) field.classList.add("find-field");
    else if (rect) normalizeLayer(field, rect);
    layer.append(field);
    const intro = element("section", "mini-summary");
    intro.append(element("p", "", engine.instructions(pack)), button(engine.startLabel, start));
    if (hiddenFind) intro.append(button("返回", close));
    field.append(intro);
    host.replaceChildren(ambience, backdrop, layer, title, ...hiddenFind ? patrolPauseControls() : []);
    host.hidden = false;
    refresh();
    intro.querySelector("button").focus({ preventScroll: true });
    return true;
  }
  function wanted() {
    if (!active) return [];
    const { pack, engine, game, started } = active;
    const pictures = !started || game ? engine.pictures(pack, game) : [];
    return [pack.theme.background, ...pictures];
  }
  function paint() {
    if (!active) return;
    const bitmap = assets.get(active.pack.theme.background);
    if (bitmap !== drawnBackground) {
      drawnBackground = bitmap;
      backdrop.replaceChildren(...bitmap ? [photoCanvas(bitmap)] : []);
      if (bitmap) {
        const wash = element("canvas");
        wash.setAttribute("aria-hidden", "true");
        wash.width = 320;
        wash.height = Math.round(wash.width * bitmap.height / bitmap.width);
        wash.getContext("2d").drawImage(bitmap, 0, 0, wash.width, wash.height);
        ambience.replaceChildren(wash);
      } else ambience.replaceChildren();
    }
    active.game?.paint();
  }
  return {
    list: () => packs,
    label,
    entryLocation,
    hasEntryAt,
    canStart,
    availableAt,
    open,
    wanted,
    paint,
    get active() {
      return active !== null;
    },
    get paused() {
      return active?.pauseMenu?.open === true;
    }
  };
}
