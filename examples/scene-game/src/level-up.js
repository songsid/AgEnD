// Game scene runtime: level up.
function createLevelUp(host, content, world, clock) {
  const queue = [];
  let current = null;
  let photo;
  let drawn = null;
  let ribbon;
  let number;
  let drawnRibbon = null;
  let dialogue;
  let drawnPanel = null;
  const panelArt = content.artwork.layout.ui.panel;
  const art = content.artwork.layout.ui.levelup;
  function update(visible, startNext = true) {
    if (!visible) {
      hide();
      return;
    }
    const now = clock.time();
    if (current && now >= current.until) {
      current = null;
      host.replaceChildren();
    }
    if (current) {
      host.hidden = false;
      return;
    }
    const change = startNext ? queue.shift() : null;
    host.hidden = !change;
    if (!change) return;
    const person = world.character(change.id);
    const response = reactionFor(person, "levelup", change.level, { line: "又更熟悉彼此了。", expression: "happy" });
    const location = content.locations[world.place.locationId];
    current = { ...change, until: now + 3e3, image: portraitName(person, location, response.expression) };
    drawn = null;
    drawnRibbon = null;
    drawnPanel = null;
    ribbon = element("div", "level-up-ribbon");
    number = element("p", "level-up-number", `Lv. ${change.level}`);
    ribbon.append(number);
    photo = element("div", "level-up-photo");
    photo.append(avatar(person));
    const card = element("div", "level-up-card");
    const sparkles = element("div", "level-up-sparkles");
    sparkles.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 9; i++) {
      const star = element("span");
      star.style.setProperty("--sparkle-angle", `${i * 40}deg`);
      star.style.setProperty("--sparkle-delay", `${i * 38}ms`);
      sparkles.append(star);
    }
    const header = element("div", "level-up-header");
    header.append(element("strong", "level-up-title", `${person.name}的好感升級`), ribbon);
    dialogue = element("div", "level-up-dialogue");
    dialogue.append(element("p", "level-up-line", `「${response.line}」`));
    card.append(sparkles, header, dialogue);
    host.replaceChildren(photo, card);
  }
  function hide() {
    host.hidden = true;
  }
  function paint() {
    if (host.hidden || !current) return;
    const background = art && assets.get(art.name);
    if (background && background !== drawnRibbon && art.text) {
      drawnRibbon = background;
      ribbon.classList.add("has-ribbon");
      normalizeLayer(number, art.text);
      ribbon.prepend(photoCanvas(background));
    }
    const panelImage = panelArt && assets.get(panelArt.name);
    if (panelImage && panelImage !== drawnPanel) {
      drawnPanel = panelImage;
      dialogue.querySelector(".menu-paper")?.remove();
      paintPanelArt(dialogue);
    }
    const bitmap = assets.get(current.image);
    if (bitmap && bitmap !== drawn) {
      drawn = bitmap;
      photo.replaceChildren(portraitCanvas(bitmap));
    }
  }
  return {
    update,
    hide,
    paint,
    get active() {
      return current !== null;
    },
    enqueue(id, level) {
      queue.push({ id, level });
    },
    due() {
      return Boolean(current && clock.time() >= current.until && !host.hidden);
    },
    images() {
      return host.hidden ? [] : [current?.image, art?.name, panelArt?.name];
    }
  };
}
