// Game scene runtime: realtime view.
function realtimePortraitSource(character) {
  const normal = character.outfits[character.avatar?.outfit]?.expressions.normal ?? character.outfits[character.defaultOutfit]?.expressions.normal;
  return normal && assets.hasOriginal(normal) ? normal : null;
}
function normalFaceCrop(character, portrait) {
  const configured = character.avatar?.crop;
  const x = Math.max(0, Math.min(portrait.width - 1, configured?.x ?? (portrait.width - portrait.height) / 2));
  const y = Math.max(0, Math.min(portrait.height - 1, configured?.y ?? (portrait.height - portrait.width) / 2));
  const side = Math.min(configured?.w ?? portrait.width, configured?.h ?? portrait.height, portrait.width - x, portrait.height - y);
  return { x, y, width: side, height: side };
}
function createRealtimeView(run, { rules, content, mission, finish, preferences }) {
  const s = run.state;
  const root = element("section", "rt-field");
  root.setAttribute("aria-label", "即時戰場");
  const actors = element("div", "rt-actors");
  const wave = element("span", "rt-wave");
  const clock = element("time", "rt-clock");
  const caption = element("p", "rt-caption");
  caption.setAttribute("role", "status");
  const controls = element("div", "rt-controls");
  const hand = element("div", "rt-hand");
  const tools = element("div", "rt-tools");
  const energy = element("div", "rt-energy");
  const energyBar = element("div", "rt-energy-bar");
  const energySlots = Array.from({ length: run.config.energy.cap }, () => element("span", "rt-energy-slot"));
  energyBar.style.setProperty("--rt-energy-slots", energySlots.length);
  energyBar.setAttribute("role", "progressbar");
  energyBar.setAttribute("aria-label", "技能點數");
  energyBar.setAttribute("aria-valuemin", "0");
  energyBar.setAttribute("aria-valuemax", String(run.config.energy.cap));
  energyBar.append(...energySlots);
  const energyText = element("strong");
  const overlays = element("div", "rt-overlays");
  const hint = element("span", "rt-hint");
  const slow = element("span", "rt-slow", "慢動作");
  slow.hidden = true;
  let speed = 1, auto = false, aim = null, paused = false, retreat = false, disposed = false;
  let last, frame, nextAuto = 0, tooltipUntil = 0, activeWave = -1, activeHand = [];
  let bannerNode, bannerIdentity, lastTap, hold, pressed, suppressClick;
  let displayedPoints;
  const units = /* @__PURE__ */ new Map();
  const cards = /* @__PURE__ */ new Map();
  const shorten = (id) => content.characters[id].name;
  const useArt = (parent, name, crop) => {
    const art = name && assets.get(name);
    if (parent.bitmap === art) return;
    parent.bitmap = art;
    parent.replaceChildren(...art ? [photoCanvas(art, "", crop)] : []);
  };
  const useUiArt = (parent, key) => {
    const { image, crop } = rules.uiArt[key];
    const bounds = crop && { x: crop[0], y: crop[1], width: crop[2], height: crop[3] };
    useArt(parent, image, bounds);
    parent.dataset.sprite = key;
  };
  const addSprite = (parent, kind) => {
    const layer = element("span", kind);
    parent.prepend(layer);
    return layer;
  };
  const plateUrls = /* @__PURE__ */ new WeakMap();
  function usePlate(node, key) {
    const sprite = rules.uiArt[key];
    const bitmap = assets.get(sprite.image);
    if (!bitmap || node.bitmap === bitmap) return;
    node.bitmap = bitmap;
    if (!plateUrls.has(bitmap)) plateUrls.set(bitmap, `url("${photoCanvas(bitmap).toDataURL()}")`);
    const [left, top, right, bottom] = sprite.insets;
    node.classList.add("rt-sliced");
    Object.assign(node.style, {
      borderImageSource: plateUrls.get(bitmap),
      borderImageSlice: `${top} ${right} ${bottom} ${left} fill`,
      borderImageWidth: [top, right, bottom, left].map((side) => `calc(${side / 2}px * var(--rt-art-scale,1))`).join(" ")
    });
    node.dataset.sprite = key;
  }
  function useAvatar(parent, id) {
    const character = content.characters[id];
    const source = realtimePortraitSource(character);
    const portrait = source && assets.get(source);
    const bitmap = portrait || assets.get(content.artwork.atlas);
    if (parent.children.length && parent.bitmap === bitmap) return;
    parent.bitmap = bitmap;
    if (!portrait) {
      parent.replaceChildren(avatar(character));
      return;
    }
    const icon = element("span", "avatar-icon");
    icon.dataset.avatarSource = source;
    icon.setAttribute("aria-hidden", "true");
    icon.append(photoCanvas(portrait, "", normalFaceCrop(character, portrait)));
    parent.replaceChildren(icon);
  }
  const speedButton = button("×1", () => {
    speed = rules.speeds[(rules.speeds.indexOf(speed) + 1) % rules.speeds.length];
    speedLabel.textContent = "×" + speed;
    speedButton.setAttribute("aria-label", "×" + speed);
    speedButton.dataset.speed = String(speed);
  });
  speedButton.dataset.rt = "speed";
  speedButton.dataset.speed = String(speed);
  const speedLabel = element("span", "sr-only", "×1");
  const autoButton = button("AUTO", () => {
    auto = !auto;
    autoButton.setAttribute("aria-pressed", String(auto));
    if (auto) select(null);
  });
  autoButton.dataset.rt = "auto";
  autoButton.setAttribute("aria-pressed", "false");
  const pauseButton = button("暫停", () => togglePause(true));
  pauseButton.dataset.rt = "pause";
  for (const control of [speedButton, autoButton, pauseButton]) control.replaceChildren();
  speedButton.append(speedLabel);
  autoButton.setAttribute("aria-label", "AUTO");
  pauseButton.setAttribute("aria-label", "暫停");
  const speedArt = addSprite(speedButton, "rt-button-art");
  const autoArt = addSprite(autoButton, "rt-button-art");
  const pauseArt = addSprite(pauseButton, "rt-button-art");
  const timerArt = addSprite(clock, "rt-button-art");
  const timerText = element("span", "rt-timer-text");
  clock.append(timerText);
  const energyIcon = addSprite(energy, "rt-point-icon");
  const energyCells = energySlots.map((slot) => {
    const fill = addSprite(slot, "rt-cell-fill");
    const base = addSprite(slot, "rt-cell-base");
    return { base, fill };
  });
  energy.append(energyText, energyBar);
  tools.append(autoButton, speedButton);
  controls.append(hint, hand, tools, energy);
  root.append(wave, clock, pauseButton, actors, caption, slow, controls, overlays);
  function notice(text, seconds = 1.45) {
    caption.textContent = text;
    tooltipUntil = performance.now() + seconds * 1e3;
  }
  function select(card) {
    aim = card;
    root.classList.toggle("is-aiming", Boolean(aim));
    slow.hidden = !aim;
    hint.textContent = aim ? aim.target !== "enemy" ? "選擇我方角色" : "選擇敵人" : "";
    for (const [slot, node] of cards) node.setAttribute("aria-pressed", String(slot === aim));
    const keys = new Set(aim ? run.targets(aim).map(run.key) : []);
    for (const [id, view] of units) view.node.classList.toggle("is-target", keys.has(id));
  }
  function fire(card, key) {
    if (paused || s.banner || !run.cast(card, key, preferences.get(), speed)) return false;
    select(null);
    lastTap = null;
    draw(performance.now());
    return true;
  }
  function cardButton(card) {
    const node = button("", () => {
      const now = performance.now();
      if (suppressClick === node) {
        suppressClick = null;
        return;
      }
      if (lastTap?.card === card && now - lastTap.at <= rules.doublePressMs) {
        root.dataset.lastTargetMode = "double";
        fire(card);
      } else {
        select(card);
        root.dataset.lastTargetMode = "manual";
        lastTap = { card, at: now };
      }
    });
    node.className = "rt-card";
    node.dataset.rt = "card";
    node.dataset.owner = card.owner;
    node.dataset.target = card.target;
    node.setAttribute("aria-label", `${shorten(card.owner)}・${card.name}・${card.cost} 點`);
    const shadow = element("span", "rt-card-shadow");
    const layers = (parent) => {
      const portrait = element("span", "rt-portrait");
      const frameArt = element("span", "rt-card-frame");
      const badgeArt = element("span", "rt-card-badge");
      const cost = element("strong", "rt-card-cost");
      if (!rules.uiArt["cost" + card.cost]) cost.textContent = String(card.cost);
      parent.append(portrait, frameArt, badgeArt, cost, element("span", "rt-card-label", shorten(card.owner)));
      return { portrait, frameArt, badgeArt, cost };
    };
    node.append(shadow);
    node.title = card.name;
    node.readyArt = layers(node);
    const cooldown = element("span", "rt-card-cooldown");
    cooldown.setAttribute("aria-hidden", "true");
    node.waitingArt = layers(cooldown);
    node.append(cooldown);
    node.shadowArt = shadow;
    const cancel = () => {
      clearTimeout(hold);
      pressed = null;
    };
    node.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      cancel();
      suppressClick = null;
      pressed = { x: event.clientX, y: event.clientY };
      hold = setTimeout(() => {
        if (!run.ready(card)) return;
        select(card);
        suppressClick = node;
        lastTap = null;
        root.dataset.lastTargetMode = "hold";
      }, rules.longPressMs);
    });
    node.addEventListener("pointermove", (event) => {
      if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 12) cancel();
    });
    for (const type of ["pointerup", "pointerleave", "pointercancel"]) node.addEventListener(type, cancel);
    node.addEventListener("contextmenu", (event) => event.preventDefault());
    return node;
  }
  function syncHand() {
    if (activeHand.length !== s.hand.length || activeHand.some((card, i) => card !== s.hand[i])) {
      for (const card of cards.keys()) if (!s.hand.includes(card)) cards.delete(card);
      activeHand = [...s.hand];
      const children = activeHand.map((card) => {
        if (!cards.has(card)) cards.set(card, cardButton(card));
        return cards.get(card);
      });
      while (children.length < run.config.hand) children.push(element("span", "rt-card-empty"));
      hand.replaceChildren(...children);
    }
    for (const [card, node] of cards) {
      const charge = run.cardCharge(card);
      const ready = charge === 1;
      if (node.disabled === ready) node.disabled = !ready;
      const recovered = Math.floor(charge * 3600) / 10;
      if (node.recoveredAngle !== recovered) {
        node.style.setProperty("--rt-recovered", `${recovered}deg`);
        node.recoveredAngle = recovered;
      }
      const layers = ready ? [node.readyArt] : [node.readyArt, node.waitingArt];
      for (const layer of layers) {
        const waiting = layer === node.waitingArt;
        useAvatar(layer.portrait, card.owner);
        useArt(layer.frameArt, waiting ? rules.cardArt.unavailable : card === aim ? rules.cardArt.selected : rules.cardArt.frame);
        useArt(layer.badgeArt, waiting ? rules.cardArt.badgeUnavailable : rules.cardArt.badge);
        if (rules.uiArt["cost" + card.cost]) useUiArt(layer.cost, "cost" + card.cost);
      }
      if (card === aim) useUiArt(node.shadowArt, "cardShadow");
    }
  }
  function normalArt(id) {
    const character = content.characters[id];
    return character.outfits[character.defaultOutfit].expressions.normal;
  }
  function position(unit, rectangle, count, columns, index, enemy) {
    const [x, y, w, h] = rectangle;
    const cols = Math.min(count, columns);
    const rows = Math.ceil(count / cols);
    const col = index % cols, row = Math.floor(index / cols);
    const rowCount = Math.min(cols, count - row * cols);
    const boxWidth = w / cols;
    unit.style.left = `${100 * (x + w / 2 + (col - (rowCount - 1) / 2) * boxWidth)}%`;
    unit.style.top = `${100 * (y + h * (row + 0.5) / rows + (enemy ? 0 : col % 2 * h * 0.16 / rows))}%`;
    unit.style.width = `${96 * boxWidth}%`;
    unit.style.height = `${100 * Math.min(h / rows, boxWidth * (enemy ? 1.9 : 2.35))}%`;
  }
  function addUnit(unit, index, enemy) {
    const key = run.key(unit);
    const name = enemy ? mission.enemies[unit.id].name : shorten(unit.id);
    const node = button("", () => {
      if (!aim) return;
      root.dataset.lastTargetMode = root.dataset.lastTargetMode === "hold" ? "hold" : "manual";
      fire(aim, key);
    }, enemy ? "rt-unit rt-enemy" : "rt-unit rt-ally");
    node.dataset.unit = key;
    node.dataset.side = enemy ? "enemy" : "ally";
    node.setAttribute("aria-label", name);
    const hp = element("span", "rt-hp");
    hp.setAttribute("role", "progressbar");
    hp.setAttribute("aria-valuemin", "0");
    hp.setAttribute("aria-valuemax", String(unit.maxHp));
    hp.setAttribute("aria-label", `${name}耐久`);
    const art = element("span", "rt-unit-art");
    const label = element("span", "rt-unit-name", name);
    const fill = addSprite(hp, "rt-hp-fill");
    const figure = enemy ? art : element("span", "rt-ally-figure");
    const frame2 = enemy ? null : element("span", "rt-ally-frame");
    if (frame2) art.append(figure, frame2);
    if (enemy) art.classList.add("rt-enemy-placeholder");
    node.append(hp, art, label);
    const layout = rules.layouts[run.config.layout];
    position(
      node,
      enemy ? layout.enemies : layout.allies,
      enemy ? s.enemies.length : s.team.length,
      enemy ? layout.enemyColumns : layout.allyColumns,
      index,
      enemy
    );
    units.set(key, { node, hp, art, unit, enemy, fill, figure, frame: frame2, label });
    actors.append(node);
  }
  function syncUnits() {
    if (activeWave !== s.wave) {
      for (const [key, view] of units) if (view.enemy) {
        view.node.remove();
        units.delete(key);
      }
      if (activeWave < 0) s.team.forEach((unit, index) => addUnit(unit, index, false));
      s.enemies.forEach((unit, index) => addUnit(unit, index, true));
      activeWave = s.wave;
    }
    for (const { node, hp, art, unit, enemy, fill, figure, frame: frame2, label } of units.values()) {
      if (hp.value !== unit.hp) {
        hp.value = unit.hp;
        hp.setAttribute("aria-valuenow", String(unit.hp));
        fill.style.setProperty("--rt-fill", Math.max(0, unit.hp / unit.maxHp));
      }
      usePlate(hp, "hpTrack");
      useUiArt(fill, enemy ? "enemyHp" : "characterHp");
      usePlate(label, "unitName");
      const down = unit.hp <= 0;
      if (down && !node.classList.contains("is-down")) {
        for (const value of node.querySelectorAll(".rt-damage")) value.remove();
      }
      node.classList.toggle("is-down", down);
      const images = mission.enemies[unit.id]?.images;
      if (!enemy) {
        useAvatar(figure, unit.id);
        useUiArt(frame2, down ? "avatarDown" : "avatar");
        continue;
      }
      const appearance = unit.hp <= 0 ? images?.disabled ?? images?.normal : unit.next - s.time < 0.55 ? images?.charging ?? images?.normal : images?.normal;
      useArt(art, appearance);
      art.classList.toggle("rt-enemy-placeholder", !art.bitmap);
    }
  }
  function togglePause(next) {
    paused = next;
    retreat = false;
    select(null);
    updateOverlay();
  }
  function updateOverlay() {
    overlays.replaceChildren();
    actors.inert = controls.inert = paused || Boolean(s.banner);
    root.classList.toggle("is-banner", !paused && Boolean(s.banner));
    if (paused) {
      const UI = element("section", "rt-pause");
      const options = element("label", "", "大招橫幅");
      const policy = element("select");
      policy.dataset.rt = "banner-policy";
      for (const [value, text] of Object.entries({ always: "每次播放", once: "每場每位角色一次", off: "關閉" })) {
        const option = element("option", "", text);
        option.value = value;
        policy.append(option);
      }
      policy.value = preferences.get();
      policy.addEventListener("change", () => preferences.set(policy.value));
      options.append(policy);
      const proceed = button("繼續作戰", () => togglePause(false));
      proceed.dataset.rt = "resume";
      const withdraw = button(retreat ? "確認撤退" : "撤退", () => {
        if (retreat) complete("retreat");
        else {
          retreat = true;
          updateOverlay();
        }
      });
      withdraw.dataset.rt = retreat ? "confirm-retreat" : "retreat";
      UI.append(element("h3", "", retreat ? "要撤退嗎？" : "暫停"), options, proceed, withdraw);
      overlays.append(UI);
      proceed.focus();
    } else if (s.banner) {
      const { owner, name, theme } = s.banner;
      bannerNode = element("section", "rt-banner");
      bannerNode.dataset.rt = "banner";
      bannerNode.style.setProperty("--banner-dark", theme.background);
      bannerNode.style.setProperty("--banner-accent", theme.accent);
      const art = element("div", "rt-banner-figure");
      useArt(art, theme.image ?? normalArt(owner));
      const skip = button("略過", () => {
        run.endBanner();
        draw(performance.now());
      });
      skip.dataset.rt = "skip";
      const title = element("div", "rt-banner-name");
      title.append(element("p", "", shorten(owner)), element("strong", "", name));
      bannerNode.append(art, title, skip);
      overlays.append(bannerNode);
    } else if (s.transition) {
      const transition = element("div", "rt-transition", `WAVE ${s.wave + 2} / ${run.config.waves.length}`);
      transition.dataset.rt = "transition";
      usePlate(transition, "waveBanner");
      overlays.append(transition);
    }
  }
  function showEvents() {
    for (const event of s.events.splice(0)) {
      if (event.type === "cue") notice(event.text);
      if (event.type === "cast") {
        root.dataset.lastCast = event.owner;
        root.dataset.lastTarget = event.target;
        notice(event.name, 1.25);
      }
      if (event.type !== "hit" && event.type !== "skill") continue;
      const view = units.get(event.target);
      const attacker = units.get(event.owner);
      if (attacker) attacker.art.animate(
        [{ transform: "translate(0,0)" }, { transform: "translate(5%,-6%)" }, { transform: "translate(0,0)" }],
        { duration: 200 }
      );
      if (!view || s.transition) continue;
      const effect = event.effect && content.battleFx?.[event.effect];
      const effectName = effect?.layers?.[0]?.file ?? effect?.layers?.[0]?.image;
      const art = effectName && assets.get(effectName);
      const spark = art ? photoCanvas(art, "rt-impact") : element("span", `rt-impact ${event.effect ?? "hit"}`);
      view.node.append(spark);
      spark.animate(
        [{ opacity: 0.9, transform: "scale(.6)" }, { opacity: 0, transform: "scale(1.35)" }],
        { duration: 360 }
      ).finished.then(() => spark.remove());
      if (event.type === "hit" && event.enemy && view.unit.hp > 0) {
        const damage = element("span", "rt-damage", String(Math.ceil(event.amount)));
        view.node.append(damage);
        damage.animate(
          [{ opacity: 1, transform: "translateY(0)" }, { opacity: 0, transform: "translateY(-38px)" }],
          { duration: 650 }
        ).finished.then(() => damage.remove());
      }
    }
  }
  function refreshArt() {
    syncUnits();
    syncHand();
    usePlate(wave, "wave");
    usePlate(energy, "energyPlate");
    useUiArt(timerArt, "timer");
    useUiArt(pauseArt, "pause");
    useUiArt(autoArt, auto ? "autoOn" : "autoOff");
    if (rules.uiArt["speed" + speed]) useUiArt(speedArt, "speed" + speed);
    useUiArt(energyIcon, "energyIcon");
    for (const { base, fill } of energyCells) {
      useUiArt(base, "cellEmpty");
      useUiArt(fill, "cellFill");
    }
    if (s.banner && bannerNode) useArt(bannerNode.firstElementChild, s.banner.theme.image ?? normalArt(s.banner.owner));
  }
  function draw(now) {
    refreshArt();
    const seconds = Math.ceil(s.remaining);
    timerText.textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    wave.textContent = `WAVE ${s.wave + (s.transition ? 2 : 1)} / ${run.config.waves.length}`;
    if (displayedPoints !== s.points) {
      displayedPoints = s.points;
      energyBar.setAttribute("aria-valuenow", String(s.points));
      energySlots.forEach((slot, index) => {
        slot.style.setProperty("--rt-fill", Math.max(0, Math.min(1, s.points - index)));
      });
      energyText.textContent = String(Math.floor((s.points + 1e-4) * 10) / 10);
    }
    if (aim && !run.ready(aim)) select(null);
    root.classList.toggle("is-transition", Boolean(s.transition));
    root.dataset.wave = String(s.wave + 1);
    if (bannerIdentity !== (s.banner ?? Boolean(s.transition))) {
      bannerIdentity = s.banner ?? Boolean(s.transition);
      updateOverlay();
    }
    showEvents();
    if (now > tooltipUntil) caption.textContent = "";
  }
  function complete(outcome) {
    disposed = true;
    cancelAnimationFrame(frame);
    clearTimeout(hold);
    finish(outcome);
  }
  function tick(now) {
    if (disposed) return;
    const seconds = last === void 0 ? 0 : Math.min(0.07, (now - last) / 1e3);
    last = now;
    if (!paused) {
      if (s.banner) {
        s.banner.remaining -= seconds;
        if (s.banner.remaining <= 0) run.endBanner();
      } else {
        run.advance(seconds * speed * (aim ? rules.aimSpeed : 1));
        if (auto && !aim && s.time >= nextAuto) {
          const card = s.hand.find(run.ready);
          if (card) {
            root.dataset.lastTargetMode = "auto";
            if (fire(card)) nextAuto = s.time + rules.autoAt;
          }
        }
      }
    }
    draw(now);
    if (s.outcome) complete(s.outcome);
    else frame = requestAnimationFrame(tick);
  }
  function escape() {
    if (s.banner) {
      run.endBanner();
      draw(performance.now());
    } else if (aim) select(null);
    else togglePause(!paused);
  }
  select(null);
  frame = requestAnimationFrame(tick);
  return { root, refreshArt, escape, dispose() {
    disposed = true;
    cancelAnimationFrame(frame);
    clearTimeout(hold);
  } };
}
