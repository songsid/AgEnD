// Game scene runtime: operations flow.
function createOperationsFlow({ content, balance, progress, save, control, card, navigate, paint, selection, selectMission, canLaunch, launch }) {
  const data = balance.operations;
  const missions = content.battles;
  const label = (id) => content.characters[id].name;
  const saved = () => progress.data;
  const record = (change) => {
    if (!progress.spendActions(0, change)) return false;
    save.flush();
    return true;
  };
  const growth = (id) => battleGrowth(balance, operationsCharacter(saved(), id).xp);
  const roster = (limits) => battleRoster(balance, limits).map(([id]) => id);
  const parties = /* @__PURE__ */ new Map();
  let chapter, chapterIndex = data.chapters.findIndex((row) => row.id === data.startChapter), preset = 0, teamSlot, candidate, teamFilter, quick, enemyInfo = false;
  let pickerVisible = [], quickCharacter, character, growthTab = "levels", outfit, previewExpression = "normal", training = {}, notice = "";
  let rosterSort = "name", school = "", rosterFilter = "all", shopTab = "shards", purchase, skillChoice;
  let visibleCardRow = 0, rosterFilterDialog;
  let pickerByLevel = false, pickerSchool = "", pickerAnchor;
  let commission, activity, growthReturn = "operations", exchangeReturn = "operations";
  const state = () => selection();
  const mode = () => state().mode;
  const lineupKey = () => activity ? `activity-${activity.id}` : `regular-${preset + 1}`;
  const prepared = () => {
    const key = lineupKey();
    const count = mode().team.max;
    if (!parties.has(key)) {
      const previous = saved().battle?.lineups?.[key] ?? [];
      const front = mode().realtime.front;
      const groups = activity?.supportPerGroup;
      if (groups && groups.every((size) => size === 2) && previous.length === front + groups.length) {
        const supports = previous.slice(front).flatMap((id) => [id, null]);
        parties.set(key, [...previous.slice(0, front), ...supports]);
      } else parties.set(key, previous);
    }
    const choices = new Set(roster(mode().team));
    const old = parties.get(key);
    return Array.from({ length: count }, (_, i) => choices.has(old[i]) && mayStand(old[i], i) ? old[i] : null);
  };
  const updateLineup = (next) => {
    parties.set(lineupKey(), next);
  };
  const team = () => prepared();
  const type = (index) => index < mode().realtime.front ? "前排" : "支援";
  const role = (id) => balance.characters[id].role;
  const registeredPosition = (id) => balance.characters[id].position;
  const mayStand = (id, index) => registeredPosition(id) === (type(index) === "前排" ? "front" : "support");
  const firstClear = (mission) => Boolean(saved().rewardsClaimed[`battle:${mission.id}`] || saved().battle?.clears?.[mission.id]);
  const eligible = (id, slots) => slots.some((i) => mayStand(id, i));
  const normalArt = (id, key, expression = "normal") => outfitPicture(content.characters[id], key, expression, assets.has);
  const art = (image, className = "") => {
    const bitmap = image && assets.get(image);
    return bitmap ? photoCanvas(bitmap, className) : element("span", `op-placeholder ${className}`);
  };
  const silhouetteBounds = /* @__PURE__ */ new WeakMap();
  function paintedBounds(bitmap) {
    let crop = silhouetteBounds.get(bitmap);
    if (!crop) {
      const { width, height } = bitmap;
      const pixels = photoCanvas(bitmap).getContext("2d").getImageData(0, 0, width, height).data;
      let left = width, top = height, right = -1, bottom = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (pixels[(y * width + x) * 4 + 3] <= 16) continue;
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
      crop = right < 0 ? { x: 0, y: 0, width, height } : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
      silhouetteBounds.set(bitmap, crop);
    }
    return crop;
  }
  function stageIcon(image) {
    const bitmap = image && assets.get(image);
    return bitmap ? photoCanvas(bitmap, "op-stage-icon", paintedBounds(bitmap)) : element("span", "op-placeholder");
  }
  const faceSource = (id) => realtimePortraitSource(content.characters[id]);
  const safeHaloGaps = /* @__PURE__ */ new WeakMap();
  function rosterHaloGap(bitmap, framing, y) {
    if (!framing.haloGap) return [y, y];
    if (!safeHaloGaps.has(bitmap)) {
      const [top, bottom] = framing.haloGap;
      const sample = photoCanvas(bitmap, "", { x: 0, y: top, width: bitmap.width, height: bottom - top });
      const pixels = sample.getContext("2d").getImageData(0, 0, sample.width, sample.height).data;
      safeHaloGaps.set(bitmap, pixels.some((value, index) => index % 4 === 3 && value) ? [y, y] : [top, bottom]);
    }
    return safeHaloGaps.get(bitmap);
  }
  function framedPortrait(bitmap, cardWidth, cardHeight, { y, gapTop, gapBottom, left, top, scale }) {
    const face = element("canvas", "op-roster-face is-framed");
    face.setAttribute("aria-hidden", "true");
    face.width = cardWidth * 2;
    face.height = cardHeight * 2;
    const ctx = face.getContext("2d");
    ctx.scale(2, 2);
    if (gapTop > y) ctx.drawImage(bitmap, 0, y, bitmap.width, gapTop - y, left, top, bitmap.width * scale, (gapTop - y) * scale);
    ctx.drawImage(
      bitmap,
      0,
      gapBottom,
      bitmap.width,
      bitmap.height - gapBottom,
      left,
      top + (gapTop - y) * scale,
      bitmap.width * scale,
      (bitmap.height - gapBottom) * scale
    );
    face.dataset.portraitScale = String(scale);
    return face;
  }
  function rosterFace(id) {
    const source = faceSource(id);
    const bitmap = source && assets.get(source);
    if (!bitmap) return avatar(content.characters[id]);
    const framing = content.rosterPortraits?.[id];
    const [x, y, width, height] = framing?.rect ?? [];
    let face;
    if (framing?.image === source && x + width <= bitmap.width && y + height <= bitmap.height) {
      const cardWidth = 162, cardHeight = 218, top = framing.topInset ?? 10;
      const margin = framing.sidePadding ?? 4;
      const [gapTop, gapBottom] = rosterHaloGap(bitmap, framing, y);
      const scale = Math.min(166 / 280, (cardWidth - 2 * margin) / width, (cardHeight - top - 16) / (height - gapBottom + gapTop));
      const center = framing.faceCenter ?? x + width / 2;
      const left = Math.max(margin - x * scale, Math.min(cardWidth / 2 - center * scale, cardWidth - margin - (x + width) * scale));
      face = framedPortrait(bitmap, cardWidth, cardHeight, { y, gapTop, gapBottom, left, top, scale });
    } else face = photoCanvas(bitmap, "op-roster-face");
    face.dataset.avatarSource = source;
    return face;
  }
  function formationFace(id, cut, format) {
    const person = content.characters[id];
    const source = faceSource(id);
    const bitmap = source && assets.get(source);
    if (!bitmap) return avatar(person);
    const savedFrame = content.rosterPortraits?.[id];
    const extent = paintedBounds(bitmap);
    const framing = savedFrame?.image === source ? savedFrame : { rect: [extent.x, extent.y, extent.width, extent.height] };
    const [x, y, width, height] = framing.rect;
    const [, , pixelWidth, pixelHeight] = cut.body;
    const cardWidth = pixelWidth / 2, frameHeight = pixelHeight / 2, cardHeight = Math.round(cut.footer);
    const slant = { compact: 20, list: 30, tall: 40 }[format];
    const inset = framing.topInset ?? 10, margin = framing.sidePadding ?? 4;
    const [gapTop, gapBottom] = rosterHaloGap(bitmap, framing, y);
    const gap = gapBottom - gapTop;
    const safeScale = Math.min(166 / 280, (cardWidth - slant - 2 * margin) / width, (cardHeight - inset - 4) / (height - gap));
    const crop = person.avatar?.crop && normalFaceCrop(person, bitmap);
    const faceRect = framing.formationFace ?? (crop ? [crop.x, crop.y, crop.width, crop.height] : framing.rect);
    const [faceX, faceY, faceWidth, faceHeight] = faceRect;
    const faceX2 = faceX + faceWidth, faceY2 = faceY + faceHeight;
    const belowGap = (sourceY) => sourceY - y - Math.max(0, Math.min(gap, sourceY - gapTop));
    const bodyHeight = belowGap(extent.y + extent.height);
    const maximumFaceScale = Math.min((cardWidth - slant - 22) / faceWidth, (cardHeight - 17) / faceHeight);
    const scale = Math.min(safeScale * (format === "compact" ? 1.3 : 1.53), maximumFaceScale);
    const faceOffsetTop = belowGap(faceY) * scale, faceOffsetBottom = belowGap(faceY2) * scale;
    const desiredTop = format === "compact" ? Math.min(inset, cardHeight - 12 - faceOffsetBottom) : -18;
    const top = Math.min(cardHeight - 8 - faceOffsetBottom, Math.max(desiredTop, cardHeight - bodyHeight * scale, 6 - faceOffsetTop));
    const faceTop = top + faceOffsetTop, faceBottom = top + faceOffsetBottom;
    const minLeft = slant * (1 - faceTop / frameHeight) + 9 - faceX * scale;
    const maxLeft = cardWidth - slant * faceBottom / frameHeight - 9 - faceX2 * scale;
    const left = (minLeft + maxLeft) / 2;
    const face = framedPortrait(bitmap, cardWidth, cardHeight, { y, gapTop, gapBottom, left, top, scale });
    face.dataset.avatarSource = source;
    return face;
  }
  function formationScene(id) {
    const person = content.characterDatabase?.people?.[id];
    const { schools, groups } = data.formationBackdrops;
    const group = Object.keys(groups).find((name) => person?.group?.startsWith(name));
    const location = (group && groups[group]) ?? schools[person?.school];
    return content.locations[location]?.background;
  }
  const formationBackdrops = /* @__PURE__ */ new Map();
  function formationBackdrop(name, width, height) {
    const stripes = assets.get(data.surroundArt.backdrop);
    if (!stripes) return "";
    const scene = name && assets.get(name);
    const key = [scene ? name : "", width, height].join(":");
    if (!formationBackdrops.has(key)) {
      const canvas = element("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(stripes, 0, 0, width, height);
      if (scene) {
        const scale = Math.max(width / scene.width, height / scene.height);
        const w = scene.width * scale, h = scene.height * scale;
        ctx.globalAlpha = 0.44;
        ctx.drawImage(scene, (width - w) / 2, (height - h) * 0.42, w, h);
      }
      formationBackdrops.set(key, `url("${canvas.toDataURL()}")`);
    }
    return formationBackdrops.get(key);
  }
  const starLabel = (n) => "★".repeat(n);
  function cutStars(count, total, width) {
    const row = element("span", "op-cut-stars");
    row.setAttribute("aria-label", `${count} 星`);
    row.style.setProperty("--op-star-size", width + "px");
    for (let i = 0; i < total; i++) {
      const star = element("span");
      star.dataset.opCut = i < count ? "star-full" : "star-empty";
      row.append(star);
    }
    return row;
  }
  function cutElement(tag, classes, key, caption) {
    const node = element(tag, classes, caption);
    node.dataset.opCut = key;
    return node;
  }
  const english = (text, kind = "op-english") => element("span", kind, text);
  const put = (container, list) => {
    list.forEach((node) => container.append(node));
    return container;
  };
  function characterCard(id, action, { picked = false, badge = "", code = "character", disabled = false, canUpgrade = false, fitName = false } = {}) {
    const combat = code !== "train";
    const row = control("", `${code}-${id}`, action, combat ? "op-character op-combat-character" : "op-character", disabled);
    row.dataset.position = registeredPosition(id);
    row.setAttribute("aria-pressed", String(picked));
    row.setAttribute("aria-label", label(id));
    if (combat) {
      row.dataset.school = balance.characters[id].school ?? "";
      row.dataset.role = role(id);
    }
    const figure = element("span", "op-character-picture");
    const format = fitName ? "compact" : code.startsWith("slot-") ? "tall" : "list";
    const key = `card-${row.dataset.position}-${format}`;
    const cut = combat && data.formationArt[key];
    if (cut) {
      row.dataset.opCut = key;
      row.dataset.formationScene = formationScene(id) ?? "";
      figure.dataset.opMask = key + "-mask";
      figure.append(formationFace(id, cut, format));
      figure.style.setProperty("--op-portrait-height", cut.footer + "px");
    } else figure.append(rosterFace(id));
    const copy = element("span", "op-character-copy");
    const stars = operationsStars(balance, operationsCharacter(saved(), id));
    const name = element("b", "op-fit-name", label(id));
    const level = `Lv${growth(id).level}`;
    if (cut) {
      const textAt = (node, slot) => {
        const [x, y, w, h] = cut.slots[slot];
        Object.assign(node.style, { left: x + "px", top: y + "px" });
        if (w) Object.assign(node.style, { width: w + "px", height: h + "px" });
        else node.classList.add("op-text-anchor");
        copy.append(node);
      };
      name.style.width = cut.nameWidth + "px";
      textAt(name, "name");
      textAt(cutStars(stars, Math.max(3, stars), { compact: 9, list: 10, tall: 14 }[format]), "stars");
      textAt(element("span", "op-card-level", level), "level");
      textAt(element("small", "op-card-role", `#${role(id)}`), "tag");
      if (badge !== "") textAt(element("span", "op-badge", String(badge)), "selection_order");
    } else {
      copy.append(element("span", "op-stars", starLabel(stars)), name, element("small", "", role(id)));
      row.append(element("span", "op-level-tag", level));
    }
    if (canUpgrade) {
      const dot = element("span", "op-upgrade-dot");
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", "可升級");
      dot.title = "可升級";
      row.append(dot);
    }
    row.append(figure, copy);
    return row;
  }
  function tile(name, key, action, image, describe, disabled = false) {
    const node = control("", key, action, "op-tile", disabled);
    if (image) node.append(art(image));
    node.append(element("strong", "", name));
    if (describe) node.append(element("small", "", describe));
    return node;
  }
  function stageMenu(next) {
    commission = activity = null;
    navigate(next);
  }
  function creditsHud() {
    return element("span", "op-credit-hud", `信用點 ${bounded(saved().items[balance.starShards.exchange.currency]).toLocaleString("zh-TW")}`);
  }
  function chapterStars(entry) {
    return entry.stages.reduce((sum, id) => sum + (saved().battle?.bestStars?.[id] ?? (firstClear(missions[id]) ? 1 : 0)), 0);
  }
  function mainChapter() {
    const entered = data.chapters.filter((chapter2) => !chapter2.locked && chapter2.stages.some((id) => state().unlocked(missions[id])));
    return entered.find((chapter2) => chapter2.stages.some((id) => !firstClear(missions[id]))) ?? entered.at(-1) ?? data.chapters.find((chapter2) => chapter2.id === data.startChapter);
  }
  function showHome(body) {
    const grid = element("section", "op-home");
    const main = mainChapter();
    const index = data.chapters.indexOf(main);
    const caption = index === 0 ? "序章" : `第 ${index} 章`;
    const illustrations = data.hubIllustrations;
    grid.append(
      tile("主線任務", "main-story", () => {
        chapterIndex = index;
        stageMenu("chapters");
      }, main.visual, `${caption}　${main.name}　★ ${chapterStars(main)}／${main.stages.length * 3}`),
      tile("委託", "commissions", () => stageMenu("commissions"), illustrations.commissions, "取得角色碎片"),
      tile("活動", "activities", () => stageMenu("activities"), illustrations.activities, `${data.activities.length} 項活動`),
      tile("養成", "growth", () => {
        growthReturn = "operations";
        navigate("growth");
      }, illustrations.growth),
      tile("交換所", "exchange", () => {
        exchangeReturn = "operations";
        navigate("exchange");
      }, illustrations.exchange)
    );
    const subheads = ["MAIN STORY", "COMMISSIONS", "STEEL CONTINENT", "CHARACTERS", "EXCHANGE"];
    [...grid.children].forEach((node, i) => {
      const title = node.querySelector("strong");
      title.after(english(subheads[i]));
      const picture = node.querySelector("canvas,.op-placeholder") ?? element("span", "op-home-art-placeholder");
      const image = put(element("span", "op-hub-image"), [picture]);
      image.classList.toggle("op-hub-main-image", i === 0);
      node.prepend(image);
      const caption2 = element("span", "op-hub-copy");
      caption2.append(title, node.querySelector(".op-english"));
      const details = node.querySelector("small");
      if (i === 0) {
        caption2.append(details);
        image.style.objectPosition = 100 * (main.visualFocus ?? 0.5) + "% 50%";
      } else details?.remove();
      node.append(caption2);
    });
    if (data.activities.length) grid.children[2].append(element("span", "op-activity-badge", String(data.activities.length)));
    body.append(grid);
  }
  function showChapters(body) {
    const frame = element("section", "op-chapter-carousel");
    const grid = element("div", "op-chapters");
    const count = data.chapters.length;
    const move = (index) => {
      chapterIndex = (index + count) % count;
      paint();
    };
    const enter = (entry) => {
      chapter = entry;
      selectMission(missions[entry.stages[0]]);
      navigate("stages");
    };
    const indices = [(chapterIndex + count - 1) % count, chapterIndex, (chapterIndex + 1) % count, (chapterIndex + 2) % count];
    for (const i of indices) {
      const entry = data.chapters[i];
      const open = entry.stages.some((id) => state().unlocked(missions[id]));
      const current = i === chapterIndex;
      const caption = entry.locked ? "尚未開放" : entry.description ?? `★ ${chapterStars(entry)}／${entry.stages.length * 3}`;
      const choice = tile(
        entry.name,
        `chapter-${entry.id}`,
        () => {
          if (current && open) enter(entry);
          else move(i);
        },
        entry.visual,
        caption,
        current && !open
      );
      choice.classList.toggle("is-current", current);
      choice.classList.toggle("is-locked", Boolean(entry.locked));
      choice.prepend(element("span", "op-chapter-no", String(i).padStart(2, "0")));
      if (entry.locked) choice.append(element("span", "op-chapter-lock", "LOCKED"));
      else if (!entry.visual) choice.append(element("span", "op-chapter-art-placeholder"));
      grid.append(choice);
    }
    const previous = control("‹", "chapter-arrow-prev", () => move(chapterIndex - 1), "op-arrow");
    previous.setAttribute("aria-label", "上一章");
    const next = control("›", "chapter-arrow-next", () => move(chapterIndex + 1), "op-arrow");
    next.setAttribute("aria-label", "下一章");
    const dots = element("div", "op-page-dots");
    for (const [i, entry] of data.chapters.entries()) {
      const dot = control("", "chapter-dot-" + entry.id, () => move(i));
      dot.setAttribute("aria-label", entry.name);
      dot.setAttribute("aria-pressed", String(i === chapterIndex));
      dots.append(dot);
    }
    let anchor;
    grid.addEventListener("pointerdown", (event) => {
      anchor = event.clientX;
    });
    grid.addEventListener("pointerup", (event) => {
      if (anchor !== void 0 && Math.abs(event.clientX - anchor) > 65) move(chapterIndex + (event.clientX < anchor ? 1 : -1));
      anchor = void 0;
    });
    frame.append(previous, grid, next, dots);
    body.append(frame);
  }
  function showStages(body) {
    const chosen = state().mission;
    const entry = chapter ?? data.chapters.find((ch) => ch.stages.includes(chosen.id));
    const panel = card("", "op-stage-panel");
    const tabs = element("div", "op-tabs");
    for (const [key, difficulty] of Object.entries(chosen.difficulties)) {
      if (difficulty.mode) continue;
      const tab = control(difficulty.name, `difficulty-${key}`, () => {
        selectMission(chosen, key);
        paint();
      });
      tab.setAttribute("aria-pressed", String(key === state().difficultyId));
      tabs.append(tab);
    }
    const tiles = entry?.nodes ?? [{ code: "1-1", stage: chosen.id }];
    const nodes = element("div", "op-nodes");
    const route = element("div", "op-stage-route");
    route.setAttribute("aria-hidden", "true");
    for (let i = 1; i < Math.min(tiles.length, 5); i++) route.append(cutElement("span", "op-stage-connector", "connector-line"));
    nodes.append(route);
    nodes.style.setProperty("--node-count", tiles.length);
    for (const [i, def] of tiles.entries()) {
      const pack = missions[def.stage];
      const node = control(def.code, `stage-${def.stage ?? i}`, () => {
        const key = state().difficultyId;
        selectMission(pack, Object.hasOwn(pack.difficulties, key) ? key : void 0);
        paint();
      }, def.boss ? "op-node is-boss" : "op-node", !pack || !state().unlocked(pack));
      node.style.setProperty("--lane", i % 2 ? "2%" : "55%");
      node.setAttribute("aria-pressed", String(pack === chosen));
      if (!pack) node.setAttribute("aria-label", def.code + " 尚未開放");
      const earned = pack ? saved().battle?.bestStars?.[pack.id] ?? (firstClear(pack) ? 1 : 0) : 0;
      if (def.boss) {
        node.textContent = "";
        const emblem = cutElement("span", "op-boss-symbol", "boss-emblem");
        emblem.setAttribute("aria-hidden", "true");
        node.append(emblem, element("span", "op-boss-label", "BOSS"));
        node.setAttribute("aria-label", pack ? def.code : `${def.code} 尚未開放`);
      }
      if (!def.boss) node.dataset.opCut = pack === chosen ? "node-selected" : earned ? "node-clear" : "node-open";
      if (earned) {
        node.setAttribute("aria-label", `${def.code}・已通關・${earned} 星`);
        const stars2 = cutStars(earned, 3, 16);
        stars2.classList.add("op-stage-stars");
        node.append(stars2);
      }
      nodes.append(node);
    }
    const heading = element("div", "op-stage-heading");
    heading.append(
      element("span", "op-chapter-no", String(data.chapters.indexOf(entry)).padStart(2, "0")),
      element("h3", "", entry?.name ?? chosen.chapter),
      cutStars(Math.min(3, entry ? chapterStars(entry) : 0), 3, 22)
    );
    const chapterLinks = element("div", "op-chapter-links");
    for (const [direction, text] of [[-1, "上一章"], [1, "下一章"]]) {
      const adjacent = data.chapters[data.chapters.indexOf(entry) + direction];
      chapterLinks.append(control(text, "adjacent-" + direction, () => {
        chapterIndex = data.chapters.indexOf(adjacent);
        navigate("chapters");
      }, "", !adjacent));
    }
    panel.append(tabs, heading, chapterLinks, nodes);
    const right = card(chosen.name, "op-stage-summary");
    const enemies = element("div", "op-stage-items");
    for (const foe of Object.values(chosen.enemies)) {
      const cell = element("div");
      const visual = foe.images?.normal ? stageIcon(foe.images.normal) : cutElement("span", "op-stage-signal", "relay-machine");
      visual.setAttribute("aria-hidden", "true");
      cell.append(put(cutElement("span", "op-stage-icon-slot", "reward-square"), [visual]), element("span", "op-stage-item-name", foe.name));
      enemies.append(cell);
    }
    enemies.classList.add("op-stage-enemies");
    const rewards = element("div", "op-stage-items op-stage-rewards");
    for (const [name, image] of [
      [content.world.itemNames[mode().firstReward.itemId], balance.growth.items[mode().firstReward.itemId].image],
      ["信用點", data.rewardIcons.credits],
      ...mode().firstShard ? [[label(mode().firstShard.character) + "碎片", data.rewardIcons.shards]] : []
    ]) {
      const cell = element("div");
      const icon = cutElement("span", "op-stage-icon-slot", "reward-hex");
      if (image) icon.append(stageIcon(image));
      else icon.textContent = name;
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", name);
      icon.title = name;
      cell.append(icon);
      rewards.append(cell);
    }
    const conditions = element("section", "op-stage-conditions");
    const stars = saved().battle?.bestStars?.[chosen.id] ?? (firstClear(chosen) ? 1 : 0);
    const best = saved().battle?.bestConditions?.[chosen.id];
    const objectives = [
      ["完成關卡", stars > 0],
      ["前排全員存活", best?.allSurvived ?? stars === 3],
      [`${data.starTimeLimit} 秒內通關`, best?.withinTime ?? stars === 3]
    ];
    conditions.append(element("h4", "", "通關條件"), ...objectives.map(([text, earned]) => {
      const row = element("p");
      row.append(cutStars(earned ? 1 : 0, 1, 17), element("span", "", text));
      return row;
    }));
    right.append(
      element("p", "op-stage-objective", chosen.objective),
      element("h4", "op-stage-enemy-label", "敵方"),
      enemies,
      conditions,
      element("h4", "op-stage-reward-label", "獎勵"),
      rewards,
      control("編隊出擊", "formation", () => navigate("team"), "battle-primary", !state().unlocked(chosen))
    );
    body.append(panel, right);
  }
  function showSpecial(body, isActivity) {
    const options = isActivity ? data.activities : data.commissions;
    const grid = element("section", "op-special-grid");
    for (const entry of options) {
      const pack = missions[entry.stage];
      const canFill = battleRosterCanFill(balance, pack.difficulties[entry.difficulty]);
      grid.append(tile(entry.name, `${isActivity ? "activity" : "commission"}-${entry.id}`, () => {
        activity = isActivity ? entry : null;
        commission = isActivity ? null : entry;
        selectMission(pack, entry.difficulty);
        navigate("team");
      }, pack.bannerImage, !canFill ? "可出戰的角色不足" : isActivity ? `第 ${entry.floor}／${entry.totalFloors} 層` : `${label(entry.character)}碎片 ×${entry.shards}`, !canFill || !state().unlocked(pack)));
    }
    body.append(grid);
  }
  function chooseSlot(index) {
    teamSlot = index;
    candidate = prepared()[index] ?? roster(mode().team).find((id) => mayStand(id, index));
    pickerAnchor = candidate;
    pickerSchool = "";
    navigate("replace");
  }
  function replaceCharacter(next) {
    const slots = prepared();
    const prior = slots.indexOf(next);
    if (next && (!mayStand(next, teamSlot) || prior >= 0 && type(prior) !== type(teamSlot))) return;
    if (prior >= 0 && prior !== teamSlot) slots[prior] = slots[teamSlot];
    slots[teamSlot] = next;
    updateLineup(slots);
    navigate("team");
  }
  function lineupRow(index) {
    if (!activity) return type(index);
    if (index >= mode().realtime.front) {
      let start2 = mode().realtime.front;
      for (const [group, count] of activity.supportPerGroup.entries()) {
        if (index < start2 + count) return `support-${group}`;
        start2 += count;
      }
    }
    let start = 0;
    for (const [group, count] of activity.groups.entries()) {
      if (index < start + count) return `${group}-${type(index)}`;
      start += count;
    }
    return type(index);
  }
  function attachDrag(button, index) {
    let origin, hold, active = false, suppress = false;
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      origin = { x: event.clientX, y: event.clientY };
      hold = setTimeout(() => {
        active = true;
        button.classList.add("is-dragging");
      }, balance.realtime.longPressMs);
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener("pointermove", (event) => {
      if (!active && origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 13) clearTimeout(hold);
    });
    const end = (event) => {
      clearTimeout(hold);
      origin = null;
      button.classList.remove("is-dragging");
      if (!active) return;
      active = false;
      suppress = true;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-lineup-index]");
      const other = target ? Number(target.dataset.lineupIndex) : -1;
      if (other >= 0 && index !== other && lineupRow(other) === lineupRow(index)) {
        const slots = prepared();
        [slots[index], slots[other]] = [slots[other], slots[index]];
        updateLineup(slots);
        paint();
      }
      setTimeout(() => {
        suppress = false;
      }, 0);
    };
    button.addEventListener("pointerup", end);
    button.addEventListener("pointercancel", () => {
      clearTimeout(hold);
      origin = null;
      active = false;
      button.classList.remove("is-dragging");
    });
    button.addEventListener("click", (event) => {
      if (suppress) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  function showTeam(body) {
    if (activity) body.classList.add("is-tower");
    const room = card("", "op-formation");
    const slots = prepared();
    if (!activity) {
      const group = element("div", "op-tabs");
      for (let i = 0; i < data.presets; i++) {
        const tab = control("隊伍 " + (i + 1), `party-${i + 1}`, () => {
          preset = i;
          paint();
        });
        tab.setAttribute("aria-pressed", String(i === preset));
        group.append(tab);
      }
      room.append(group);
    } else {
      const floor = card(`第 ${activity.floor} 層`, "op-tower-info");
      const cleared = bounded(saved().battle?.towers?.[activity.id]);
      const track = element("div", "op-floor-track");
      const last = Math.max(1, Math.min(cleared || 1, activity.totalFloors));
      for (let i = Math.max(1, last - 2); i <= last; i++) track.append(cutElement("span", "", i <= cleared ? "node-clear" : "node-open", String(i)));
      const prizeGrid = element("div", "op-floor-rewards");
      const prizes = [mode().clearReward.itemId, balance.starShards.exchange.currency];
      for (const id of prizes) {
        const name = content.world.itemNames[id];
        const image = id === balance.starShards.exchange.currency ? data.rewardIcons.credits : balance.growth.items[id]?.image;
        const icon = cutElement("span", "", "reward-hex");
        icon.title = name;
        icon.setAttribute("role", "img");
        icon.setAttribute("aria-label", name);
        icon.append(image ? art(image) : element("span", "", name));
        prizeGrid.append(icon);
      }
      floor.append(
        element("h4", "op-floor-progress-label", cleared ? "已通過" : "尚未通過"),
        track,
        element("h4", "op-floor-reward-label", "獎勵"),
        prizeGrid
      );
      const about = card("關卡介紹", "op-tower-introduction");
      about.append(element("p", "", activity.introduction ?? state().mission.objective));
      body.append(floor, about);
    }
    const slotNode = (i) => {
      const id = slots[i];
      const node = id ? characterCard(id, () => chooseSlot(i), { code: `slot-${i}`, fitName: Boolean(activity) }) : control(`＋ ${type(i)}`, `slot-${i}-empty`, () => chooseSlot(i), "op-slot-empty");
      node.dataset.lineupIndex = i;
      if (!id) node.dataset.opCut = `card-${i < mode().realtime.front ? "front" : "support"}-${activity ? "compact" : "tall"}`;
      if (id) attachDrag(node, i);
      return node;
    };
    const ranges = activity ? activity.groups : [mode().realtime.front, mode().realtime.support].filter(Boolean);
    let offset = 0, supportOffset = mode().realtime.front;
    for (const [group, count] of ranges.entries()) {
      const row = element("section", "op-team-row");
      row.append(element("h4", "", activity ? `第 ${group + 1} 隊` : offset === 0 ? "前排　STRIKER" : "支援　SPECIAL"));
      const lineup = element("div", "op-team-slots");
      for (let i = 0; i < count; i++) lineup.append(slotNode(offset + i));
      if (activity) {
        const supports = element("div", "op-tower-support");
        for (let i = 0; i < activity.supportPerGroup[group]; i++) supports.append(slotNode(supportOffset + i));
        supportOffset += activity.supportPerGroup[group];
        lineup.append(supports);
      }
      row.append(lineup);
      room.append(row);
      offset += count;
    }
    const footer = element("footer", "op-actions op-team-actions");
    footer.append(control("敵方情報", "enemy-info", () => {
      enemyInfo = !enemyInfo;
      paint();
    }), control("快速編隊", "quick", () => {
      quick = [...slots];
      teamFilter = "all";
      quickCharacter = quick.find(Boolean) ?? roster(mode().team)[0];
      pickerAnchor = quickCharacter;
      pickerSchool = "";
      navigate("quick");
    }), control(activity ? "挑戰本層" : "出擊", "launch", () => {
      if (!canLaunch(slots)) return;
      record((next) => {
        const battle = next.battle ?? {};
        next.battle = { ...battle, lineups: { ...battle.lineups, [lineupKey()]: slots } };
      });
      launch(slots);
    }, "battle-primary", !canLaunch(slots)));
    if (enemyInfo) room.append(element("p", "op-notice", Object.values(state().mission.enemies).map((x) => x.name).join("、")));
    if (!state().canSpend) room.append(element("p", "op-notice", "本時段剩餘行動不足。"));
    if (!activity) body.append(
      cutElement("span", "op-team-divider", "connector-line"),
      element("p", "op-team-drag", "↔　長按卡片拖曳，同排左右換位"),
      element("p", "op-team-cross", "前後排不能互換")
    );
    body.append(room, footer);
  }
  function introduction(id) {
    const panel = card(id ? label(id) : "角色資料", "op-intro");
    if (!id) return panel;
    const record2 = operationsCharacter(saved(), id);
    const stats = battleCharacterStats(balance, id, record2.xp, balance.growth.caps, record2);
    panel.classList.add("has-portrait");
    panel.append(element("span", "op-intro-backdrop"));
    const portrait = leftPortrait(normalArt(id), "op-intro-art");
    const stars = operationsStars(balance, record2);
    panel.append(
      portrait,
      put(element("p", "op-intro-level"), [element("span", "", "Lv " + stats.level), cutStars(stars, Math.max(3, stars), 19)]),
      element("p", "op-intro-role", `#${role(id)} ・ ${registeredPosition(id) === "front" ? "前排" : "支援"}`),
      cutElement("span", "op-intro-divider op-intro-divider-top", "connector-line"),
      cutElement("span", "op-intro-divider op-intro-divider-bottom", "connector-line"),
      put(element("dl", "op-intro-stats"), [
        ["耐久", stats.hp],
        ["攻擊", stats.attack],
        ["防禦", stats.guard]
      ].map(([name, value]) => put(element("div", "op-intro-stat"), [
        element("dt", "", name),
        element("dd", "", value.toLocaleString("zh-TW"))
      ]))),
      put(element("p", "op-intro-ex"), [
        element("span", "op-intro-ex-label", "大招"),
        element("span", "op-intro-ex-name", balance.characters[id].skills.ex.name)
      ])
    );
    return panel;
  }
  function leftPortrait(image, className) {
    const bitmap = image && assets.get(image);
    if (!bitmap) return art(image, className);
    const canvas = photoCanvas(bitmap, className, paintedBounds(bitmap));
    canvas.dataset.sourceWidth = bitmap.width;
    canvas.dataset.sourceHeight = bitmap.height;
    return canvas;
  }
  function pickerEntries(ids) {
    if (pickerAnchor && ids.includes(pickerAnchor)) ids = [pickerAnchor, ...ids.filter((id) => id !== pickerAnchor)];
    const items = ids.filter((id) => !pickerSchool || balance.characters[id].school === pickerSchool);
    if (pickerByLevel) items.sort((a, b) => growth(b).level - growth(a).level);
    pickerVisible = items;
    return { items };
  }
  function pickerFilters() {
    const wrap = element("div", "op-picker-filters");
    wrap.append(control(pickerByLevel ? "等級 ↓" : "等級 ▾", "picker-level", () => {
      pickerByLevel = !pickerByLevel;
      paint();
    }), rosterMenu(
      "篩選",
      "picker-school",
      [["", "所有學校"], ...[...new Set(roster({}).map((id) => balance.characters[id].school).filter(Boolean))].map((id) => [id, content.regions[id]?.name ?? id])],
      pickerSchool,
      (value) => {
        pickerSchool = value;
      }
    ));
    return wrap;
  }
  function showReplace(body) {
    const contentPanel = element("section", "op-picker-content");
    const grid = element("div", "op-character-grid");
    const slots = prepared();
    const page = pickerEntries(roster(mode().team).filter((person) => mayStand(person, teamSlot)));
    for (const id of page.items) {
      const from = slots.indexOf(id);
      grid.append(characterCard(id, () => {
        candidate = id;
        paint();
      }, {
        picked: candidate === id,
        badge: from >= 0 ? "隊伍中" : "",
        disabled: from >= 0 && type(from) !== type(teamSlot)
      }));
    }
    const top = element("div", "op-list-header");
    top.append(element("p", "op-position-label", type(teamSlot) === "前排" ? "只列 STRIKER" : "只列 SPECIAL"), pickerFilters());
    const bottom = element("div", "op-picker-footer");
    bottom.append(put(element("footer", "op-actions"), [
      control("卸下", "remove-character", () => replaceCharacter(null)),
      control("確定", "confirm-character", () => replaceCharacter(candidate), "battle-primary", !candidate)
    ]));
    contentPanel.append(top, grid, bottom);
    body.append(introduction(candidate), contentPanel);
  }
  function showQuick(body) {
    const slots = quick.map((id, index) => ({ id, index }));
    const visible = slots.filter(({ index }) => teamFilter === "all" || type(index) === teamFilter);
    const tabs = element("div", "op-tabs");
    for (const [key, name] of [["all", "全部"], ["前排", "前排"], ["支援", "支援"]]) {
      const tab = control(name, `quick-filter-${key}`, () => {
        teamFilter = key;
        paint();
      });
      tab.setAttribute("aria-pressed", String(key === teamFilter));
      tabs.append(tab);
    }
    const list = element("section", "op-character-grid");
    const page = pickerEntries(roster(mode().team).filter((id) => eligible(id, visible.map((x) => x.index))));
    for (const id of page.items) {
      const chosen = quick.indexOf(id);
      const where = visible.find((slot) => !slot.id && mayStand(id, slot.index))?.index;
      const selectable = chosen >= 0 ? visible.some((slot) => slot.index === chosen) : where !== void 0;
      list.append(characterCard(id, () => {
        quickCharacter = id;
        quick[chosen >= 0 ? chosen : where] = chosen >= 0 ? null : id;
        paint();
      }, { picked: chosen >= 0, badge: chosen >= 0 ? chosen + 1 : "", disabled: !selectable, code: "quick" }));
    }
    const picks = element("div", "op-quick-slots");
    for (const { id, index } of slots) {
      const name = type(index) === "前排" ? String(index + 1) : "支" + (index - mode().realtime.front + 1);
      const chip = cutElement("span", `${type(index) === "前排" ? "op-front-slot" : "op-support-slot"}${id ? " is-filled" : ""}`, "node-open", name);
      if (id) {
        chip.title = label(id);
        chip.append(avatar(content.characters[id]));
      }
      picks.append(chip);
    }
    const panel = element("section", "op-picker-content");
    const top = element("div", "op-list-header");
    top.append(tabs, pickerFilters());
    const bottom = element("div", "op-picker-footer");
    bottom.append(put(element("footer", "op-actions"), [
      control("全部清除", "clear-team", () => {
        quick = quick.map(() => null);
        paint();
      }),
      control("完成", "confirm-team", () => {
        updateLineup(quick);
        navigate("team");
      }, "battle-primary")
    ]));
    panel.append(top, list, picks, bottom);
    body.append(introduction(quickCharacter), panel);
  }
  function filteredRoster() {
    return roster({}).filter((id) => !school || balance.characters[id].school === school).sort((a, b) => (rosterSort === "level" ? growth(b).level - growth(a).level : 0) || label(a).localeCompare(label(b), "zh-Hant"));
  }
  function setCharacter(id, tab = "levels") {
    character = id;
    growthTab = tab;
    skillChoice = null;
    outfit = saved().outfits?.[id] ?? content.characters[id].defaultOutfit;
    previewExpression = "normal";
    training = {};
    notice = "";
    navigate("character");
  }
  function growthPaging() {
    const ids = filteredRoster().filter((id) => rosterFilter === "all" || registeredPosition(id) === rosterFilter);
    return { items: ids };
  }
  function rosterMenu(caption, key, choices, value, choose) {
    const menu = element("details", "op-filter-menu");
    const selected = choices.find(([id]) => id === value)?.[1];
    const toggle = element("summary", "", caption);
    toggle.title = selected ?? caption;
    toggle.append(element("span", "op-filter-caret", "▾"));
    toggle.setAttribute("aria-label", selected ? `${caption}：${selected}` : caption);
    toggle.dataset.battleControl = key;
    const list = element("div", "op-filter-options");
    for (const [id, name] of choices) {
      const option = control(name, `${key}-${id || "all"}`, () => {
        choose(id);
        paint();
        document.querySelector(`#battle-hub [data-battle-control="${key}"]`)?.focus();
      });
      option.setAttribute("aria-pressed", String(id === value));
      list.append(option);
    }
    menu.append(toggle, list);
    menu.addEventListener("toggle", () => {
      if (!menu.open) {
        scheduleRender();
        return;
      }
      for (const other of menu.parentElement.querySelectorAll(".op-filter-menu[open]")) {
        if (other !== menu) other.open = false;
      }
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && menu.open) {
        event.preventDefault();
        event.stopPropagation();
        menu.open = false;
        toggle.focus();
      }
    });
    menu.addEventListener("focusout", (event) => {
      if (!menu.contains(event.relatedTarget)) menu.open = false;
    });
    return menu;
  }
  function closeRosterFilter() {
    if (!rosterFilterDialog) return false;
    const key = rosterFilterDialog;
    rosterFilterDialog = null;
    paint();
    document.querySelector(`#battle-hub [data-battle-control="${key}"]`)?.focus({ preventScroll: true });
    return true;
  }
  function showCharacters(body) {
    const filters = element("div", "op-tabs");
    const total = Object.keys(balance.characters).length;
    const owned = roster({});
    const schools = [...new Set(owned.map((id) => balance.characters[id].school).filter(Boolean))];
    const schemes = {
      "role-filter": {
        title: "篩選",
        value: rosterFilter,
        choices: [["all", "全部位置"], ["front", "STRIKER"], ["support", "SPECIAL"]],
        apply: (id) => {
          rosterFilter = id;
        }
      },
      "school-filter": {
        title: "學校",
        value: school,
        choices: [["", "全部學校"], ...schools.map((id) => [id, content.regions[id]?.name ?? id])],
        apply: (id) => {
          school = id;
        }
      }
    };
    const bar = element("div", "op-list-header");
    filters.append(control(rosterSort === "level" ? "排序：等級" : "排序：姓名", "sort-characters", () => {
      rosterSort = rosterSort === "level" ? "name" : "level";
      const grid2 = body.querySelector(".op-f-grid");
      grid2.scrollTop = 0;
      visibleCardRow = 0;
      paint();
    }));
    for (const [key, scheme] of Object.entries(schemes)) {
      const trigger = control(scheme.title, key, () => {
        rosterFilterDialog = key;
        paint();
      });
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-expanded", String(rosterFilterDialog === key));
      trigger.title = scheme.choices.find(([id]) => id === scheme.value)?.[1] ?? scheme.title;
      filters.append(trigger);
    }
    bar.append(element("h3", "", `角色 ${owned.length} / ${total}`), filters);
    const grid = element("section", "op-character-grid op-f-grid");
    const availableXp = data.reportOrder.reduce((xp, id) => xp + bounded(saved().items[id]) * balance.growth.items[id].xp, 0);
    for (const id of growthPaging().items) {
      const current = growth(id);
      const canUpgrade = Boolean(current.next && availableXp >= current.next.xp - current.xp);
      grid.append(characterCard(id, () => setCharacter(id), { code: "train", canUpgrade }));
    }
    body.append(bar, grid);
    if (rosterFilterDialog) {
      const scheme = schemes[rosterFilterDialog];
      const layer = element("div", "op-roster-overlay");
      const dialog = card(scheme.title, "op-roster-dialog");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-label", scheme.title);
      dialog.setAttribute("aria-modal", "true");
      const choices = element("div", "op-roster-options");
      for (const [id, name] of scheme.choices) {
        const option = control(name, `${rosterFilterDialog}-${id || "all"}`, () => {
          scheme.apply(id);
          grid.scrollTop = 0;
          visibleCardRow = 0;
          closeRosterFilter();
        });
        option.setAttribute("aria-pressed", String(id === scheme.value));
        choices.append(option);
      }
      dialog.append(choices, control("關閉", "roster-filter-close", closeRosterFilter));
      layer.append(dialog);
      body.append(layer);
      bar.inert = grid.inert = true;
      queueMicrotask(() => choices.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true }));
    }
  }
  function selectedXp() {
    return Object.entries(training).reduce((sum, [id, count]) => sum + count * balance.growth.items[id].xp, 0);
  }
  function showLevels(panel) {
    const id = character;
    const row = operationsCharacter(saved(), id);
    const before = growth(id);
    const after = battleGrowth(balance, before.xp + selectedXp());
    const first = balance.growth.levels[before.level - 1].xp;
    const maximum = before.next?.xp ?? first;
    const bar = element("progress");
    bar.max = maximum - first || 1;
    bar.value = maximum === first ? 1 : before.xp - first;
    const top = element("div", "op-level-summary");
    const ring = element("div", "op-level-ring");
    ring.style.setProperty("--progress", `${Math.min(100, 100 * bar.value / bar.max)}%`);
    ring.append(element("span", "", "Lv"), element("strong", "", String(before.level)));
    ring.setAttribute("aria-label", `Lv${before.level}／${balance.growth.maxLevel}`);
    const levelData = element("div", "op-level-data");
    levelData.append(
      element("h3", "", selectedXp() ? `→ Lv ${after.level}` : `Lv${before.level}／${balance.growth.maxLevel}`),
      element("p", "", before.next ? `本級經驗 ${before.xp - first}／${maximum - first}` : "已達最高等級"),
      bar
    );
    top.append(ring, levelData);
    panel.append(top);
    panel.append(element("p", "op-level-preview", "升級道具"));
    const stats = battleCharacterStats(balance, id, before.xp, balance.growth.caps, row);
    const preview = battleCharacterStats(balance, id, after.xp, balance.growth.caps, row);
    const statList = element("div", "op-level-stats");
    for (const [name, before2, after2] of [["耐久", stats.hp, preview.hp], ["攻擊", stats.attack, preview.attack], ["防護", stats.guard, preview.guard], ["等級", stats.level, preview.level]]) {
      statList.append(element("p", "", `${name}　${before2} → ${after2}`));
    }
    panel.append(statList, element("p", "op-level-role", `${role(id)} ・ ${registeredPosition(id) === "front" ? "STRIKER" : "SPECIAL"}`));
    const reports = element("div", "op-materials");
    for (const id2 of data.reportOrder) {
      const have = bounded(saved().items[id2]), selected = training[id2] ?? 0;
      const add = () => {
        if ((training[id2] ?? 0) >= have || before.xp + selectedXp() >= before.cap) return false;
        training[id2] = (training[id2] ?? 0) + 1;
        return true;
      };
      const text = () => String(training[id2] ?? 0);
      const node = control(
        "",
        "report-" + id2,
        () => {
          if (!held && add()) paint();
        },
        "op-material",
        !before.next || selected >= have || before.xp + selectedXp() >= before.cap
      );
      const caption = element("span", "op-report-selected", text());
      const hex = element("span", "op-report-hex");
      const image = balance.growth.items[id2].image;
      hex.append(image ? art(image) : element("span", "", `+${balance.growth.items[id2].xp}`));
      node.append(hex, element("strong", "op-report-name", content.world.itemNames[id2]), caption, element("span", "op-report-owned", `持有 ${have}`));
      let held = false, holdTimer, repeat;
      const stop = () => {
        clearTimeout(holdTimer);
        clearInterval(repeat);
        if (held) paint();
      };
      node.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        held = false;
        const more = () => {
          if (!node.isConnected || !add()) {
            clearInterval(repeat);
            return;
          }
          caption.textContent = text();
        };
        holdTimer = setTimeout(() => {
          held = true;
          more();
          repeat = setInterval(more, 120);
        }, balance.realtime.longPressMs);
      });
      for (const event of ["pointerup", "pointerleave", "pointercancel"]) node.addEventListener(event, stop);
      reports.append(node);
    }
    panel.append(reports, put(element("footer", "op-actions"), [
      control("自動選", "auto-reports", () => {
        const sorted = [...data.reportOrder].sort((a, b) => balance.growth.items[b].xp - balance.growth.items[a].xp);
        let need = (before.next?.xp ?? before.xp) - before.xp;
        training = {};
        for (const key of sorted) {
          const xp = balance.growth.items[key].xp;
          const count = Math.min(bounded(saved().items[key]), Math.max(0, Math.floor(need / xp)));
          if (count) {
            training[key] = count;
            need -= count * xp;
          }
        }
        if (need > 0) {
          const key = data.reportOrder.find((key2) => bounded(saved().items[key2]) > (training[key2] ?? 0));
          if (key) training[key] = (training[key] ?? 0) + 1;
        }
        paint();
      }, "", !before.next),
      control("清除", "clear-reports", () => {
        training = {};
        paint();
      }, "", !selectedXp()),
      control("升級", "confirm-training", () => {
        if (record((next) => {
          const current = battleGrowth(balance, operationsCharacter(next, id).xp);
          if (!current.next || !selectedXp() || Object.entries(training).some(([item, n]) => bounded(next.items[item]) < n)) return false;
          next.items = { ...next.items };
          for (const [item, n] of Object.entries(training)) next.items[item] -= n;
          updateOperationsCharacter(next, id, { xp: Math.min(current.cap, current.xp + selectedXp()) });
        })) {
          training = {};
          notice = `${label(id)}已更新至 Lv${growth(id).level}`;
          paint();
        }
      }, "battle-primary", !selectedXp() || !before.next || save.blocked)
    ]));
  }
  function showStars(panel) {
    const id = character, row = operationsCharacter(saved(), id);
    const stars = operationsStars(balance, row), next = data.starLevels[stars], have = bounded(row.shards);
    const credits = bounded(saved().items[balance.starShards.exchange.currency]);
    const rowOfStars = (className, label2, filled) => {
      const group = element("div", `op-star-line ${className}`);
      group.setAttribute("aria-label", `${label2} ${filled} 星`);
      for (let i = 0; i < data.starLevels.length; i++) group.append(element("span", i < filled ? "is-lit" : "", "★"));
      return group;
    };
    const starRows = element("div", "op-star-comparison");
    starRows.append(element("span", "op-star-current-label", "目前"), rowOfStars("op-star-current", "目前", stars));
    if (next) starRows.append(element("span", "op-star-arrow", "→"), rowOfStars("op-star-next", "升星後", stars + 1));
    const icon = element("div", "op-shard-icon");
    icon.append(art(data.rewardIcons.shards));
    panel.append(
      starRows,
      icon,
      element("h4", "op-shard-label", "需要碎片"),
      element("p", "op-shard-count", next ? `${have}／${next.cost}` : "已達最高星等"),
      element("h4", "op-shard-sources-label", "取得方式")
    );
    if (next) {
      const bar = element("progress");
      bar.max = next.cost;
      bar.value = Math.min(have, next.cost);
      bar.setAttribute("aria-label", "碎片進度");
      const cost = element("p", "op-star-credits", `信用點 ${credits.toLocaleString("zh-TW")}／${next.credits.toLocaleString("zh-TW")}`);
      panel.append(bar, cost);
    }
    const bonuses = element("div", "op-star-bonuses");
    const current = data.starLevels[stars - 1].bonus;
    bonuses.append(...["耐久加成", "攻擊加成", "防護加成"].map((text, i) => {
      const row2 = put(element("p"), [element("span", "", text), element("span", "", `+${current[i]}%`)]);
      if (next) row2.append(element("span", "", `→ +${next.bonus[i]}%`));
      return row2;
    }));
    panel.append(bonuses);
    const sources = element("div", "op-star-sources");
    const labelFor = (title) => cutElement("span", "op-star-source", "tab-idle", title);
    sources.append(labelFor("角色委託"), labelFor("關卡首勝"));
    if (next && have < next.cost) {
      const shop = control("去交換所", "star-exchange", () => {
        shopTab = "shards";
        exchangeReturn = "character";
        purchase = { item: id, character: id, count: 1, name: `${label(id)}碎片` };
        navigate("purchase");
      }, "battle-primary op-star-shop-shortcut");
      const arrow = element("span", "op-star-shop-arrow", "→");
      arrow.setAttribute("aria-hidden", "true");
      shop.append(arrow);
      sources.append(shop);
    } else sources.append(labelFor("交換所"));
    panel.append(sources);
    panel.append(control("升星", "confirm-star", () => {
      if (record((saveData) => operationsUpgradeStar(balance, saveData, id, stars))) {
        notice = `${label(id)}升到 ${stars + 1} 星`;
        paint();
      }
    }, "battle-primary", !next || have < next.cost || credits < next.credits || save.blocked));
  }
  function showSkills(panel) {
    const id = character, profile = balance.characters[id];
    const currency = balance.starShards.exchange.currency, material = data.skillMaterial;
    const characterRow = operationsCharacter(saved(), id);
    const getName = (key) => key === "ex" ? balance.realtime.cards[id]?.name ?? profile.skills.ex.name : key === "skill" ? profile.skills.skill.name : profile.passiveNames?.[key];
    for (const [key, spec] of Object.entries(data.growthSkills)) {
      const rank = operationsSkillLevel(balance, characterRow, key);
      const capped = rank >= operationsSkillCap(balance, characterRow, key);
      const name = getName(key);
      const block = element("section", skillChoice === key ? "op-skill is-selected" : "op-skill");
      const skill = profile.skills[key];
      block.append(
        element("span", "op-skill-hex", key === "ex" ? "EX" : "◆"),
        element("span", "op-skill-kind", spec.name),
        element("h4", "", name ?? spec.name),
        element("span", "op-skill-cost", skill?.cost == null ? "" : `${skill.cost} 點`),
        element("p", "op-skill-desc", skill?.effects?.shieldBreak ? "可破盾" : skill?.effects?.interrupt ? "可打斷蓄力" : "強化戰鬥效果"),
        element("p", "op-skill-lv", `Lv${rank}／${spec.max}`)
      );
      const action = control(
        rank >= spec.max ? "已滿級" : capped ? `需要 ${rank + 1}★` : "升級",
        `skill-${key}`,
        () => {
          skillChoice = key;
          paint();
        },
        "",
        capped
      );
      action.setAttribute("aria-pressed", String(skillChoice === key));
      block.append(action);
      panel.append(block);
    }
    const preview = element("section", "op-skill-preview");
    if (!skillChoice) {
      const message = element("p", notice ? "op-skill-status" : "", notice || "升級預覽");
      if (notice) message.setAttribute("role", "status");
      preview.append(message, control("確認升級", "confirm-skill", () => {
      }, "battle-primary", true));
    } else {
      const key = skillChoice, spec = data.growthSkills[key], rank = operationsSkillLevel(balance, characterRow, key);
      const { materials: cost, credits } = data.skillUpgradeCosts[rank - 1], name = getName(key) ?? spec.name;
      const format = (level) => new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 2 }).format(operationsSkillBonus(balance, key, level) * 100);
      preview.append(
        element("strong", "", `${name}　Lv${rank} → Lv${rank + 1}`),
        element("p", "", `效果加成 ${format(rank)}% → ${format(rank + 1)}%`),
        element("p", "", `需要 ${content.world.itemNames[material]} ×${cost}・信用點 ${credits}`),
        control("確認升級", "confirm-skill", () => {
          if (record((next) => operationsTrainSkill(balance, next, id, key, rank))) {
            notice = `${name}升到 Lv${rank + 1}`;
            skillChoice = null;
            paint();
          }
        }, "battle-primary", rank >= operationsSkillCap(balance, characterRow, key) || bounded(saved().items[material]) < cost || bounded(saved().items[currency]) < credits || save.blocked)
      );
    }
    const confirm = preview.querySelector('[data-battle-control="confirm-skill"]');
    panel.append(preview, confirm);
  }
  function showOutfits(panel) {
    const person = content.characters[character];
    const grid = element("div", "op-outfits");
    const owned = Object.entries(person.outfits);
    const unowned = data.outfitPreviews.filter((row) => !person.outfits[row.key] && (row.key !== "swimsuit" || !owned.some(([id, clothing]) => id.includes("swim") || clothing.name.includes("泳裝"))));
    const all = [...owned.map(([id, value]) => ({ id, name: value.name })), ...unowned.map((row) => ({ id: row.key, name: row.name, locked: row.condition }))];
    for (const entry of all) {
      const { id, name, locked } = entry;
      const choice = control("", `outfit-${id}`, () => {
        outfit = id;
        previewExpression = "normal";
        paint();
      }, "op-outfit-card", Boolean(locked));
      choice.setAttribute("aria-pressed", String(outfit === id));
      if (locked) choice.append(element("div", "op-outfit-locked", `未解鎖
${locked}`));
      else choice.append(art(normalArt(character, id), "op-outfit-image"));
      const title = element("span", "op-outfit-title", name);
      if ((saved().outfits?.[character] ?? person.defaultOutfit) === id) title.append(element("small", "", "使用中"));
      choice.append(title);
      grid.append(choice);
    }
    panel.append(grid);
    panel.append(control("套用", "apply-outfit", () => {
      if (progress.chooseOutfit(character, outfit)) {
        save.flush();
        paint();
      }
    }, "battle-primary", !outfit || save.blocked));
  }
  function showCharacter(body) {
    const person = content.characters[character];
    const summary = card(label(character), "op-detail-portrait");
    summary.append(cutElement("span", "op-detail-backing", "portrait-backing"));
    const face = control("", "preview-expression", () => {
      const expressions = Object.keys(person.outfits[outfit].expressions);
      previewExpression = expressions[(expressions.indexOf(previewExpression) + 1) % expressions.length];
      paint();
    });
    face.setAttribute("aria-label", "預覽下一個表情");
    face.append(leftPortrait(normalArt(character, outfit, previewExpression), "op-detail-art"));
    summary.append(face);
    const roman = balance.characters[character].romanName;
    if (roman) summary.append(element("p", "op-person-roman", roman));
    const panel = card("", "op-detail");
    const detail = element("div", "op-detail-content");
    detail.dataset.growthTab = growthTab;
    if (notice && growthTab !== "skills") {
      const status = element("p", "op-notice", notice);
      status.setAttribute("role", "status");
      detail.append(status);
    }
    const tabs = element("div", "op-tabs");
    const fns = { levels: showLevels, stars: showStars, skills: showSkills, outfits: showOutfits };
    for (const [key, text] of Object.entries({ levels: "基本・等級", stars: "升星", skills: "技能", outfits: "換裝" })) {
      const tab = control(text, "growth-" + key, () => {
        growthTab = key;
        notice = "";
        paint();
      });
      tab.setAttribute("aria-pressed", String(growthTab === key));
      tabs.append(tab);
    }
    panel.append(tabs, detail);
    fns[growthTab](detail);
    body.append(summary, panel);
  }
  function showExchange(body, confirm = false) {
    const shop = element("section", "op-shop-main");
    shop.inert = confirm;
    const categories = card("交換所", "op-shop-categories");
    for (const [id, name] of [["shards", "角色碎片"], ["items", "道具"], ["events", "活動"]]) {
      const button = control(name, "shop-" + id, () => {
        shopTab = id;
        paint();
      }, "", id === "events");
      button.setAttribute("aria-pressed", String(id === shopTab));
      categories.append(button);
    }
    const shopBody = element("div", "op-shop-content");
    const feature = element("div", "op-shop-feature");
    const clerk = data.specialists.find((id) => content.characters[id]);
    if (clerk) feature.append(art(normalArt(clerk)));
    const grid = element("section", "op-shop-grid");
    const list = shopTab === "shards" ? roster({}).sort((a, b) => operationsPurchaseCount(balance, saved(), b) - operationsPurchaseCount(balance, saved(), a) || label(a).localeCompare(label(b), "zh-Hant")) : Object.keys(data.shopItems);
    for (const id of list) {
      const person = shopTab === "shards" ? id : null;
      const quote = operationsQuote(balance, saved(), id, 1, person);
      const name = person ? `${label(id)}碎片` : content.world.itemNames[id];
      const item = control("", `buy-${id}`, () => {
        purchase = { item: id, character: person, count: 1, name };
        navigate("purchase");
      }, "op-shop-item");
      const illustration = element("div", "op-shop-art");
      illustration.append(person ? avatar(content.characters[id]) : art(balance.growth.items[id]?.image));
      item.append(
        illustration,
        element("strong", "op-shop-name", name),
        element("span", "op-shop-count", person ? `已買 ${quote.bought} 次` : `持有 ${bounded(saved().items[id])}`),
        element("span", "op-shop-price", `信用點 ${quote.cost}`)
      );
      grid.append(item);
    }
    shopBody.append(grid, element("p", "op-shop-notice", "角色碎片不限量，同一位角色的碎片越買越貴。"));
    shop.append(categories, feature, shopBody);
    body.append(shop);
  }
  function showPurchase(body) {
    showExchange(body, true);
    const { item, character: character2, count, name } = purchase;
    const quote = operationsQuote(balance, saved(), item, count, character2);
    const overlay = element("div", "op-purchase-overlay");
    const panel = card("購買確認", "op-purchase-card");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "購買確認");
    panel.setAttribute("aria-modal", "true");
    const figure = element("div", "op-purchase-art");
    figure.append(character2 ? avatar(content.characters[character2]) : art(balance.growth.items[item]?.image));
    const details = element("div", "op-purchase-details");
    details.append(element("h3", "op-purchase-item", name), element("p", "op-purchase-held", `持有 ${character2 ? bounded(operationsCharacter(saved(), character2).shards) : bounded(saved().items[item])}`));
    const available = bounded(saved().items[balance.starShards.exchange.currency]);
    details.append(put(element("div", "op-quantity"), [
      control("－", "minus", () => {
        purchase.count--;
        paint();
      }, "", count === 1),
      element("strong", "", String(count)),
      control("＋", "plus", () => {
        purchase.count++;
        paint();
      }, "", !operationsQuote(balance, saved(), item, count + 1, character2))
    ]));
    const increment = character2 ? balance.starShards.exchange.increasePerPurchase : 0;
    const math = increment ? count > 6 ? `${quote.first}＋${quote.first + increment}＋…＋${quote.last}` : Array.from({ length: count }, (_, i) => quote.first + i * increment).join("＋") : `${quote.first} × ${count}`;
    details.append(element("p", "op-price-breakdown", math), element("p", "op-price-total", `合計信用點 ${quote.cost} ・ 持有 ${available}`));
    const receipt = element("div", "op-purchase-receipt");
    receipt.append(figure, details);
    panel.firstElementChild.append(english("PURCHASE"));
    panel.append(receipt, put(element("div", "op-actions"), [
      control("取消", "cancel-buy", () => navigate("exchange")),
      control(
        "購買",
        "confirm-buy",
        () => {
          if (record((next) => operationsPurchase(balance, next, item, count, character2))) {
            purchase = null;
            navigate("exchange");
          }
        },
        "battle-primary",
        available < quote.cost || save.blocked
      )
    ]));
    overlay.append(panel);
    body.append(overlay);
  }
  function outcomeLine(outcome) {
    return outcome === "loss" ? "失敗不扣東西、不給獎勵" : outcome === "retreat" ? "撤退不扣東西、不給獎勵" : "本局獎勵尚未入帳";
  }
  function showResult(body, run, result, waiting, retry, returnTo) {
    const won = result.outcome === "win";
    const title = { win: "作戰完成", loss: "作戰失敗", retreat: "已撤退", unrecorded: "本局未能記錄" }[result.outcome];
    const panel = card(title, won ? "op-victory" : "op-defeat");
    const wordmark = result.outcome === "win" ? balance.realtime.uiArt.resultWin : result.outcome === "loss" ? balance.realtime.uiArt.resultLoss : null;
    const bitmap = wordmark && assets.get(wordmark.image);
    if (bitmap) {
      const heading = panel.querySelector("h3");
      heading.classList.add("sr-only");
      heading.after(photoCanvas(bitmap, "rt-result-wordmark"));
    }
    body.classList.toggle("is-defeat", !won);
    if (!won) panel.append(element("span", "op-defeat-banner"));
    panel.append(english(won ? "MISSION COMPLETE" : result.outcome === "retreat" ? "MISSION RETREATED" : "MISSION FAILED", "op-result-english"));
    const allies = run.state.team;
    if (won) {
      const most = [...allies, ...run.state.support.map((id) => ({ id, hp: 1 }))].reduce((a, b) => (run.state.activity[b.id] ?? 0) > (run.state.activity[a.id] ?? 0) ? b : a);
      const hero = element("section", "op-detail-portrait op-mvp");
      hero.append(element("h3", "", "MVP"), art(normalArt(most.id, saved().outfits?.[most.id])));
      body.append(hero);
      const objectives = [true, allies.every((unit) => unit.hp > 0), run.state.time <= data.starTimeLimit];
      const stars = objectives.filter(Boolean).length;
      panel.append(
        element("p", "op-stars", starLabel(stars)),
        put(element("div", "op-result-conditions"), objectives.map((value, i) => element("p", "", `${value ? "★" : "☆"}　${["通關", "前排全員存活", `${data.starTimeLimit} 秒內通關`][i]}`)))
      );
      const units = element("div", "op-result-team");
      const peak = Math.max(1, ...Object.values(run.state.activity));
      for (const id of allies.map((unit) => unit.id)) {
        const row = element("div");
        const bar = element("progress");
        bar.max = peak;
        bar.value = run.state.activity[id] ?? 0;
        row.append(avatar(content.characters[id]), element("b", "", label(id)), bar);
        units.append(row);
      }
      panel.append(element("h4", "op-result-team-label", "出戰角色"), units);
    } else {
      const shortcuts = element("div", "op-defeat-shortcuts");
      shortcuts.append(
        tile("養成", "result-growth", () => {
          growthReturn = "result";
          navigate("growth");
        }, null, "使用活動報告提升等級"),
        tile("編隊", "result-team", retry, null, "調整角色與位置"),
        tile("升星", "result-stars", () => {
          growthReturn = "result";
          setCharacter(team().find(Boolean) ?? roster({})[0], "stars");
        }, null, "用角色碎片升星")
      );
      ["GROWTH", "FORMATION", "STAR RANK"].forEach((text, i) => shortcuts.children[i].querySelector("strong").after(english(text)));
      panel.append(shortcuts, element("p", "op-outcome-note", outcomeLine(result.outcome)));
    }
    if (won) {
      const rewards = element("div", "op-result-rewards");
      const currencyId = balance.starShards.exchange.currency;
      const items = result.items ?? [];
      const materials = items.filter((item) => item.itemId !== currencyId);
      const credits = items.find((item) => item.itemId === currencyId);
      const materialsBox = element("div", "op-result-materials");
      for (const item of materials) {
        materialsBox.append(element("span", "", `${content.world.itemNames[item.itemId]} ×${item.amount}`));
      }
      const creditBox = element("div");
      if (credits) creditBox.append(element("span", "", "信用點"), element("strong", "", `×${credits.amount}`));
      const shardBox = element("div");
      if (result.shard) shardBox.append(element("span", "", `${label(result.shard.character)}碎片`), element("strong", "", `×${result.shard.amount}`));
      const firstBox = element("div", "op-stars");
      if (result.first) firstBox.append(element("span", "", "首勝"), element("strong", "", "NEW"));
      for (const box of [materialsBox, creditBox, shardBox, firstBox]) {
        if (!box.childElementCount) box.append(element("span", "", "—"));
        rewards.append(box);
      }
      panel.append(element("h4", "op-result-rewards-label", "獲得"), rewards);
    }
    if (result.reward) {
      const status = element("p", "battle-note");
      status.dataset.battleSave = "";
      status.setAttribute("role", "status");
      panel.append(status);
    }
    panel.append(put(element("footer", "op-actions"), [
      control("再挑戰", "retry", retry, "", waiting),
      control(won ? "確認" : "回關卡", "back-operations", returnTo, "battle-primary", waiting)
    ]));
    body.append(panel);
  }
  const formationImages = (id) => [faceSource(id), formationScene(id)];
  function wanted(page) {
    if (page === "operations") return [mainChapter().visual, ...Object.values(data.hubIllustrations)];
    if (page === "chapters") return data.chapters.map((ch) => ch.visual);
    if (page === "stages") return [
      state().mission.bannerImage,
      balance.growth.items[mode().firstReward.itemId]?.image,
      ...Object.values(data.rewardIcons),
      ...Object.values(state().mission.enemies).map((enemy) => enemy.images?.normal)
    ];
    if (page === "growth") return growthPaging().items.slice(visibleCardRow * 8, visibleCardRow * 8 + 24).map(faceSource);
    const visiblePicker = () => pickerVisible.slice(visibleCardRow * 5, visibleCardRow * 5 + 15).flatMap(formationImages);
    if (page === "replace") return [candidate && normalArt(candidate), ...visiblePicker()];
    if (page === "quick") return [quickCharacter && normalArt(quickCharacter), ...visiblePicker()];
    if (page === "commissions" || page === "activities") return (page === "commissions" ? data.commissions : data.activities).map((entry) => missions[entry.stage].bannerImage);
    if (page === "team") return [
      ...prepared().filter(Boolean).flatMap(formationImages),
      data.rewardIcons.credits,
      balance.growth.items[mode().clearReward.itemId]?.image
    ];
    if (page === "character") return [data.rewardIcons.shards, normalArt(character, outfit, previewExpression), ...growthTab === "outfits" ? Object.keys(content.characters[character].outfits).map((id) => normalArt(character, id)) : Object.values(balance.growth.items).map((x) => x.image)];
    if (page === "exchange" || page === "purchase") return [
      data.specialists[0] && normalArt(data.specialists[0]),
      ...Object.values(balance.growth.items).map((x) => x.image)
    ];
    if (page === "result") return [
      balance.realtime.uiArt.resultWin.image,
      balance.realtime.uiArt.resultLoss.image,
      ...Object.values(data.rewardIcons),
      ...Object.values(balance.growth.items).map((x) => x.image),
      ...prepared().filter(Boolean).map((id) => normalArt(id, saved().outfits?.[id]))
    ];
    return [];
  }
  const surroundPages = {
    operations: ["plaqueLarge", "plaqueMedium", "plaqueSmall", "outline", "rosterFrame"],
    growth: ["characterName", "level", "rosterFrame", "outline", "rosterFront", "rosterSupport"],
    stages: ["outline"],
    team: ["outline", "characterName", "level"],
    replace: ["outline", "characterName", "level"],
    quick: ["outline", "characterName", "level"]
  };
  function decorationKeys(page) {
    const keys = surroundPages[page];
    return keys ? ["backdrop", "info", ...keys] : [];
  }
  const decorationUrls = /* @__PURE__ */ new WeakMap();
  const countUrls = /* @__PURE__ */ new WeakMap();
  function decorationUrl(name, crop, warm = false) {
    const bitmap = assets.get(name);
    if (!bitmap) return "";
    if (!decorationUrls.has(bitmap)) decorationUrls.set(bitmap, /* @__PURE__ */ new Map());
    const variants = decorationUrls.get(bitmap);
    const key = JSON.stringify([crop, warm]);
    if (!variants.has(key)) {
      const canvas = photoCanvas(bitmap, "", crop);
      if (warm) {
        const ctx = canvas.getContext("2d");
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < pixels.data.length; i += 4) {
          const [red, green, blue] = pixels.data.subarray(i, i + 3);
          if (red < 235 || Math.max(red, green, blue) - Math.min(red, green, blue) > 14) continue;
          pixels.data[i + 1] = Math.min(green, red - 3);
          pixels.data[i + 2] = Math.min(blue, red - 7);
        }
        ctx.putImageData(pixels, 0, 0);
      }
      variants.set(key, `url("${canvas.toDataURL()}")`);
    }
    return variants.get(key);
  }
  function countPlateUrl(bitmap) {
    if (!countUrls.has(bitmap)) {
      const canvas = element("canvas");
      canvas.width = 320;
      canvas.height = 106;
      const ctx = canvas.getContext("2d");
      for (let y = 0; y < canvas.height; y++) {
        const ratio = y / (canvas.height - 1);
        const left = 39 - 38 * ratio, right = 358 - 43 * ratio;
        ctx.drawImage(bitmap, left, y + 1, right - left, 1, 0, y, canvas.width, 1);
      }
      countUrls.set(bitmap, `url("${canvas.toDataURL()}")`);
    }
    return countUrls.get(bitmap);
  }
  const formationPages = /* @__PURE__ */ new Set(["stages", "team", "replace", "quick"]);
  const formationCuts = [...new Set(Object.values(data.formationArt).map((asset) => asset.image))];
  const stateCuts = ["tab-idle", "tab-active", "button-primary", "button-disabled"];
  function decorations(page) {
    const surround = decorationKeys(page).map((key) => data.surroundArt[key]);
    if (page !== "fight" && !surround.length) surround.push(data.surroundArt.info);
    return [
      ...surround,
      ...formationPages.has(page) ? formationCuts : page === "fight" ? [] : [...stateCuts, ...page === "character" ? ["portrait-backing"] : []].map((key) => data.formationArt[key].image)
    ];
  }
  function decorationStatus(page) {
    const files = decorations(page);
    if (files.some((name) => !assets.has(name) || assets.failed(name))) return "missing";
    return files.every((name) => assets.get(name)) ? "ready" : "loading";
  }
  function cutArtwork(node, key) {
    if (!node) return;
    const source = data.formationArt[key];
    const [x, y, width, height] = source.body;
    let cropHeight = height;
    const bitmap = key === "portrait-backing" && assets.get(source.image);
    if (bitmap) {
      const visible = paintedBounds(bitmap);
      cropHeight = Math.min(height, visible.y + visible.height - y);
    }
    const url = decorationUrl(source.image, { x, y, width, height: cropHeight }, key === "button-secondary");
    if (!url) return;
    node.classList.add("op-cut");
    node.dataset.renderedOpCut = key;
    node.style.setProperty("--op-cut-image", url);
    node.style.backgroundImage = source.slice ? "none" : url;
    if (source.slice) {
      node.classList.add("op-cut-stretch");
      const [left, top, right, bottom] = source.slice;
      node.style.setProperty("--op-cut-slice", `${top} ${right} ${bottom} ${left}`);
      node.style.setProperty("--op-cut-width", `${top / 2}px ${right / 2}px ${bottom / 2}px ${left / 2}px`);
    }
  }
  function decorateFormation(page, frame) {
    if (!formationPages.has(page)) return;
    const art2 = data.formationArt;
    const cut = cutArtwork;
    frame.classList.add("op-approved-m944");
    const assign = (selector, key) => frame.querySelectorAll(selector).forEach((node) => cut(node, key));
    assign(".battle-header", "page-header");
    assign(".battle-header button", "back-arrow");
    assign(".op-stage-summary", "stage-detail-panel");
    assign(".op-intro,.op-tower-info,.op-tower-introduction", "left-info-panel");
    assign(".op-intro-backdrop", "portrait-backing");
    assign(".op-position-label", "tab-active");
    frame.querySelectorAll(".op-picker-filters :is(button,summary)").forEach((node) => {
      const key = node.getAttribute("aria-pressed") === "true" ? page === "team" ? "tab-team" : "tab-active" : "tab-idle";
      cut(node, key);
    });
    assign(".op-chapter-links button,.op-actions button,.op-stage-summary button", "button-secondary");
    assign(".op-chapter-links button:disabled,.op-actions button:disabled,.op-stage-summary button:disabled", "button-disabled");
    for (const node of frame.querySelectorAll("[data-op-cut]")) cut(node, node.dataset.opCut);
    for (const node of frame.querySelectorAll(".op-combat-character")) {
      node.style.backgroundImage = "none";
      const [, , width, height] = art2[node.dataset.opCut].body;
      const backdrop = formationBackdrop(node.dataset.formationScene, width, height);
      if (backdrop) node.style.setProperty("--op-card-interior", backdrop);
    }
    for (const node of frame.querySelectorAll("[data-op-mask]")) {
      const source = art2[node.dataset.opMask];
      const [x, y, width, height] = source.body;
      const url = decorationUrl(source.image, { x, y, width, height });
      if (url) node.style.setProperty("--op-portrait-mask", url);
    }
  }
  function decorateAction(node) {
    cutArtwork(node, node.disabled ? "button-disabled" : "button-primary");
  }
  function decorate(page, frame) {
    const images = data.surroundArt;
    const keys = decorationKeys(page);
    const creditsArt = decorationUrl(images.outline);
    if (creditsArt) frame.style.setProperty("--op-art-outline", creditsArt);
    if (!formationPages.has(page)) {
      const headerArt = decorationUrl(images.info, { x: 120, y: 32, width: 1100, height: 56 });
      if (headerArt) {
        frame.classList.add("op-light-header");
        frame.style.setProperty("--op-art-flatHeader", headerArt);
      }
    }
    if (page === "character") {
      for (const node of frame.querySelectorAll("[data-op-cut]")) cutArtwork(node, node.dataset.opCut);
    }
    for (const node of frame.querySelectorAll(".op-tabs button[aria-pressed],.op-shop-categories button[aria-pressed]")) {
      const selected = node.getAttribute("aria-pressed") === "true";
      const key = selected ? page === "team" ? "tab-team" : "tab-active" : "tab-idle";
      cutArtwork(node, node.disabled ? "button-disabled" : key);
    }
    if (keys.length && keys.every((key) => assets.get(images[key]))) {
      decorateSurround(page, frame, images, keys);
    }
    frame.querySelectorAll("button.battle-primary").forEach(decorateAction);
  }
  function decorateSurround(page, frame, images, keys) {
    frame.classList.add("op-approved-surround");
    for (const key of keys) {
      const url = decorationUrl(images[key]);
      if (url) frame.style.setProperty("--op-art-" + key, url);
    }
    if (page === "growth") frame.style.setProperty("--op-art-rosterCount", countPlateUrl(assets.get(images.level)));
    decorateFormation(page, frame);
  }
  return {
    get commission() {
      return commission;
    },
    get activity() {
      return activity;
    },
    team,
    decorate,
    decorateAction,
    showResult,
    creditsHud,
    closeRosterFilter,
    decorationStatus,
    wanted(page) {
      return [
        ...decorations(page),
        ...page === "fight" ? [] : [data.surroundArt.outline],
        ...wanted(page)
      ];
    },
    setVisibleCardRow(row) {
      if (row === visibleCardRow) return;
      visibleCardRow = row;
      scheduleRender();
    },
    eligibleLineup: (team2) => team2.every((id, index) => id && mayStand(id, index)),
    exitTo(page) {
      if (page === "team") return activity ? "activities" : commission ? "commissions" : "stages";
      return {
        chapters: "operations",
        stages: "chapters",
        commissions: "operations",
        activities: "operations",
        growth: growthReturn,
        exchange: exchangeReturn,
        character: "growth",
        purchase: "exchange",
        quick: "team",
        replace: "team",
        result: activity ? "activities" : commission ? "commissions" : "stages"
      }[page];
    },
    reset() {
      chapter = null;
      chapterIndex = data.chapters.findIndex((row) => row.id === data.startChapter);
      activity = commission = null;
      preset = 0;
      parties.clear();
    },
    render(page, body) {
      ({
        operations: showHome,
        chapters: showChapters,
        stages: showStages,
        commissions: (b) => showSpecial(b, false),
        activities: (b) => showSpecial(b, true),
        team: showTeam,
        replace: showReplace,
        quick: showQuick,
        growth: showCharacters,
        character: showCharacter,
        exchange: showExchange,
        purchase: showPurchase
      })[page]?.(body);
    }
  };
}
