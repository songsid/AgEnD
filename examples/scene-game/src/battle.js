// Game scene runtime: battle.
function battleEntranceIcon(kind) {
  const icon = element("span", "battle-entrance-icon");
  icon.setAttribute("aria-hidden", "true");
  for (const [state, name] of Object.entries(content.battleBalance?.entrance.icons?.[kind] ?? {})) {
    const art = assets.get(name);
    if (art) icon.append(photoCanvas(art, `battle-icon-${state}`));
  }
  return icon;
}
function createBattleHub(host, { content: content2, progress, save, completedStory, onExit, backgroundFor }) {
  const balance = content2.battleBalance;
  const missions = Object.values(content2.battles ?? {});
  const members = content2.artwork.battleSet?.members ?? [];
  const packReady = (scope) => members.find((member) => member.scope === scope)?.files.every(assets.hasOriginal);
  const availableStages = () => packReady("core") ? missions.filter((mission) => packReady(mission.worldId)) : [];
  const unlocked = (mission) => availableStages().includes(mission) && (!mission.requiresStory || completedStory(mission.requiresStory));
  let stage, difficultyId, run, liveView, result, entry, page = "operations", spentInHub = false;
  const mode = () => stage?.difficulties[difficultyId];
  const rewardKey = () => `battle:${stage.id}`;
  const hasCleared = () => progress.data.battle?.clears?.[stage.id] === true || Object.hasOwn(progress.data.rewardsClaimed, rewardKey());
  const canSpend = () => Boolean(flow?.commission || flow?.activity) || mode().practice || hasCleared() || progress.data.actionsLeft >= mode().victoryActionCost;
  const canLaunch = (team) => unlocked(stage) && battleTeamValid(balance, mode().team, team) && flow.eligibleLineup(team) && !save.blocked && canSpend();
  const preferences = {
    get() {
      try {
        const value = localStorage.getItem("room-b-battle-banner");
        if (["always", "once", "off"].includes(value)) return value;
      } catch {
      }
      return balance.realtime.banner.default;
    },
    set(value) {
      try {
        localStorage.setItem("room-b-battle-banner", value);
      } catch {
      }
    }
  };
  const flow = balance?.operations && createOperationsFlow({
    content: content2,
    balance,
    progress,
    save,
    control,
    card,
    navigate,
    paint: update,
    canLaunch,
    launch,
    selection: () => ({ mission: stage, mode: mode(), difficultyId, unlocked, canSpend: canSpend() }),
    selectMission(mission, key) {
      stage = mission;
      difficultyId = key ?? Object.keys(stage.difficulties)[0];
    }
  });
  const pages = {
    operations: "作戰中樞",
    chapters: "主線任務",
    stages: "關卡選擇",
    team: "出擊編隊",
    replace: "選擇角色",
    quick: "快速編隊",
    growth: "養成",
    character: "角色詳情",
    exchange: "交換所",
    purchase: "交換所",
    commissions: "角色委託",
    activities: "活動",
    result: "結算"
  };
  function control(text, key, action, className = "", disabled = false) {
    const node = button(text, action, className);
    node.dataset.battleControl = key;
    node.disabled = disabled;
    return node;
  }
  function card(title, className = "") {
    const node = element("section", `battle-card ${className}`.trim());
    if (title) node.append(element("h3", "", title));
    return node;
  }
  function update() {
    paint();
    scheduleRender();
  }
  function navigate(next) {
    page = next;
    flow?.setVisibleCardRow(0);
    host.scrollTop = 0;
    update();
  }
  function open(origin) {
    const stageOpen = availableStages().find(unlocked);
    if (!flow || host.open || !stageOpen) return false;
    stage = stageOpen;
    [difficultyId] = Object.keys(stage.difficulties);
    entry = origin;
    spentInHub = false;
    flow.reset();
    host.showModal();
    navigate("operations");
    return true;
  }
  const waiting = () => Boolean(result?.reward && !["已存檔", "示範模式"].includes(save.status().label));
  function leave() {
    if (page === "fight") {
      liveView.escape();
      return;
    }
    if (page === "growth" && flow.closeRosterFilter()) return;
    if (waiting()) return;
    const parent = flow.exitTo(page);
    if (parent) {
      navigate(parent);
      return;
    }
    const origin = entry;
    host.close();
    host.replaceChildren();
    delete host.dataset.battleAssets;
    run = result = entry = null;
    onExit(origin, spentInHub);
  }
  function launch(team) {
    if (!canLaunch(team)) return;
    const { front } = mode().realtime;
    run = startRealtimeBattle(
      balance,
      mode(),
      { front: team.slice(0, front), support: team.slice(front) },
      progress.data.battle?.characters
    );
    liveView = createRealtimeView(run, { rules: balance.realtime, content: content2, mission: stage, finish, preferences });
    result = null;
    navigate("fight");
  }
  function returnFromResult() {
    run = result = null;
    navigate(flow.exitTo("result"));
  }
  function finish(outcome) {
    liveView.dispose();
    liveView = null;
    result = { outcome };
    if (outcome === "win") {
      const rule = mode();
      const ordinary = !rule.practice && !flow.commission && !flow.activity;
      const first = ordinary && !hasCleared();
      const reward = first ? rule.firstReward : rule.clearReward;
      const commission = flow.commission;
      const shard = commission ? { character: commission.character, amount: commission.shards } : first ? rule.firstShard : null;
      const items = [
        reward,
        { itemId: balance.starShards.exchange.currency, amount: first ? balance.operations.creditsFirstClear : balance.operations.creditsPerClear },
        ...Object.entries(rule.clearMaterials ?? {}).map(([itemId, amount]) => ({ itemId, amount }))
      ];
      const grant = items.map((item) => ({ type: "item", ...item }));
      const cost = first ? rule.victoryActionCost : 0;
      if (progress.spendActions(cost, (next) => {
        if (!(first ? progress.grantOnce(next, rewardKey(), grant) : progress.grantRewards(next, grant))) return false;
        if (shard) operationsShard(next, shard.character, shard.amount);
        if (flow.activity) {
          const battle = next.battle ?? {}, entry2 = flow.activity;
          next.battle = { ...battle, towers: { ...battle.towers, [entry2.id]: Math.max(entry2.floor, battle.towers?.[entry2.id] ?? 0) } };
        }
        if (ordinary) {
          const battle = next.battle ?? {};
          const allSurvived = run.state.team.every((unit) => unit.hp > 0);
          const withinTime = run.state.time <= balance.operations.starTimeLimit;
          const stars = 1 + Number(allSurvived) + Number(withinTime);
          const priorStars = battle.bestStars?.[stage.id] ?? 0;
          const best = stars >= priorStars ? {
            bestStars: { ...battle.bestStars, [stage.id]: stars },
            bestConditions: { ...battle.bestConditions, [stage.id]: { allSurvived, withinTime } }
          } : {};
          next.battle = { ...battle, ...best, clears: { ...battle.clears, [stage.id]: true } };
        }
      })) {
        result = { outcome, reward, first, items, shard };
        spentInHub ||= cost > 0;
        save.flush();
      } else result = { outcome: "unrecorded" };
    }
    navigate("result");
  }
  function refreshSave() {
    if (!host.open || page !== "result" || !result?.reward) return;
    const status = host.querySelector("[data-battle-save]");
    if (status) {
      const label = save.status().label;
      status.textContent = ["已存檔", "示範模式"].includes(label) ? "" : label;
    }
    for (const key of ["exit", "retry", "back-operations"]) {
      const node = host.querySelector(`[data-battle-control="${key}"]`);
      if (!node || node.disabled === waiting()) continue;
      node.disabled = waiting();
      if (node.classList.contains("battle-primary")) flow.decorateAction(node);
    }
  }
  function paint() {
    if (!host.open) return;
    const wasLoading = Boolean(host.querySelector(".op-screen-loading"));
    const key = document.activeElement?.dataset.battleControl;
    const searchKey = document.activeElement?.dataset.opSearch;
    const shown = host.querySelector("[data-battle-page]")?.dataset.battlePage;
    const previousScroll = shown === page ? host.scrollTop : 0;
    const scrollList = ".op-picker-content .op-character-grid,.op-f-grid,.op-shop-grid";
    const listScroll = shown === page || ["exchange", "purchase"].includes(shown) && ["exchange", "purchase"].includes(page) ? host.querySelector(scrollList)?.scrollTop : 0;
    const outfitScroll = shown === page ? host.querySelector(".op-outfits")?.scrollTop : 0;
    const header = element("header", "battle-header");
    const title = element("h2", "", page === "team" && flow.activity ? "爬塔編隊" : pages[page] ?? "作戰中樞");
    title.id = "battle-hub-title";
    title.tabIndex = -1;
    header.append(title);
    if (page === "fight") header.classList.add("sr-only");
    else {
      const back = control(operationsSketches.has(page) ? "‹" : "← 返回", "exit", leave, "", waiting());
      if (operationsSketches.has(page)) back.setAttribute("aria-label", ["replace", "quick"].includes(page) ? "回編隊" : "返回");
      header.append(back);
    }
    const body = element("div", `battle-body op-page op-${page}`);
    body.dataset.battlePage = page;
    const decoration = flow.decorationStatus(page);
    if (decoration !== "ready") {
      const current = host.querySelector(".op-screen-loading");
      if (current?.dataset.loadingPage === page && current.dataset.loadingState === decoration) return;
      const status = element("p", "", decoration === "missing" ? "作戰畫面素材載入失敗，請返回後再進入。" : "正在載入作戰畫面…");
      status.setAttribute("role", "status");
      status.id = "battle-hub-title";
      const loading = element("div", "op-screen-loading");
      loading.dataset.loadingPage = page;
      loading.dataset.loadingState = decoration;
      loading.append(control("‹ 返回", "exit", leave), status);
      host.replaceChildren(loading);
      loading.querySelector("button").focus({ preventScroll: true });
      return;
    }
    if (page === "fight") {
      const background = assets.get(backgroundFor(stage));
      if (background) body.append(photoCanvas(background, "battle-backdrop"));
      body.append(liveView.root);
    } else if (page === "result") {
      flow.showResult(body, run, result, waiting(), () => navigate("team"), returnFromResult);
    } else flow.render(page, body);
    if (operationsSketches.has(page)) {
      const frame = element("div", "op-sketch-frame");
      body.append(flow.creditsHud());
      frame.append(header, body);
      host.replaceChildren(frame);
      flow.decorate(page, frame);
      applyOperationsLayout(frame, page, host);
    } else host.replaceChildren(header, body);
    host.scrollTop = previousScroll;
    const list = body.querySelector(scrollList);
    if (list) {
      if (listScroll) list.scrollTop = listScroll;
      list.addEventListener("scroll", () => {
        if (page === "growth" || page === "replace" || page === "quick") flow.setVisibleCardRow(Math.floor(list.scrollTop / (page === "growth" ? 330 : 320)));
      });
    }
    const outfits = body.querySelector(".op-outfits");
    if (outfits && outfitScroll) outfits.scrollTop = outfitScroll;
    refreshSave();
    const next = key && host.querySelector(`[data-battle-control="${CSS.escape(key)}"]:not(:disabled)`);
    const search = searchKey && body.querySelector(`[data-op-search="${CSS.escape(searchKey)}"]`);
    (next || search || title).focus({ preventScroll: true });
    if (wasLoading) scheduleRender();
  }
  new ResizeObserver(() => {
    const frame = host.querySelector(".op-sketch-frame");
    if (frame) scaleOperationsFrame(frame, host);
  }).observe(host);
  host.addEventListener("cancel", (event) => {
    event.preventDefault();
    leave();
  });
  return {
    open,
    refreshSave,
    available: () => !!flow && availableStages().length > 0,
    unlocked: () => !!flow && availableStages().some(unlocked),
    get active() {
      return host.open;
    },
    state() {
      return host.open ? { page, stage: stage.id, wave: run ? run.state.wave + 1 : null } : null;
    },
    render() {
      const fight = page === "fight";
      const battleImages = fight ? Object.values(stage.enemies).flatMap((enemy) => Object.values(enemy.images ?? {})) : [];
      const portraits = fight ? flow.team().filter(Boolean).flatMap((id) => {
        const person = content2.characters[id];
        return [
          realtimePortraitSource(person),
          person.outfits[person.defaultOutfit].expressions.normal,
          balance.realtime.cards[id]?.banner?.image ?? balance.realtime.defaultCard.banner.image
        ];
      }) : [];
      const effects = fight ? Object.values(content2.battleFx ?? {}).flatMap((fx) => fx.layers.map((layer) => layer.image)) : [];
      const cardArt = fight ? [...Object.values(balance.realtime.cardArt), ...Object.entries(balance.realtime.uiArt).filter(([key]) => !key.startsWith("result")).map(([, sprite]) => sprite.image)] : [];
      const wanted = [content2.artwork.atlas, fight && backgroundFor(stage), ...battleImages, ...portraits, ...effects, ...cardArt, ...flow.wanted(page)].filter(Boolean);
      assets.keep(wanted);
      const loaded = wanted.map((name) => `${name}:${assets.get(name) ? "ready" : assets.failed(name) ? "missing" : ""}`).join();
      if (host.dataset.battleAssets !== loaded && !host.querySelector("[data-op-search]:focus, .op-filter-menu[open]")) {
        host.dataset.battleAssets = loaded;
        paint();
      }
    }
  };
}
