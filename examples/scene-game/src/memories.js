// Game scene runtime: memories.
function memoryImage(id) {
  return `ui/memories/${id}.webp`;
}
function memoryCast(pack) {
  return [...new Set(Object.values(pack.nodes).flatMap((node) => [
    ...(node.portraits ?? []).map(({ characterId }) => characterId),
    node.speakerId
  ].filter(Boolean)))];
}
function createMemoryGallery(host, { content, completed, replay, onOpen, onClose }) {
  const grid = host.querySelector("#memory-grid");
  const detail = host.querySelector("#memory-detail");
  const filters = host.querySelector("#memory-filters");
  const count = host.querySelector("#memory-count");
  let chosen;
  let filter;
  let played = false;
  let thumbnails = [];
  let detailShot = null;
  let avatarBitmap;
  function thumbnail(pack) {
    const element2 = document.createElement("span");
    element2.className = "memory-thumb";
    element2.dataset.memoryImage = memoryImage(pack.id);
    element2.setAttribute("aria-hidden", "true");
    return element2;
  }
  function avatars(ids) {
    const row = element("span", "memory-avatars");
    row.dataset.people = ids.join(" ");
    paintAvatars(row);
    return row;
  }
  function paintAvatars(row) {
    row.replaceChildren();
    for (const id of row.dataset.people.split(" ").filter(Boolean)) {
      const person = content.characters[id];
      const icon = avatar(person);
      icon.removeAttribute("aria-hidden");
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", person.name);
      icon.title = person.name;
      row.append(icon);
    }
  }
  function paintThumbnail(node) {
    const bitmap = assets.get(node.dataset.memoryImage);
    if (bitmap && !node.childElementCount) node.append(photoCanvas(bitmap));
  }
  function describe(pack) {
    detailShot = null;
    detail.hidden = !pack;
    detail.replaceChildren();
    if (!pack) return;
    detailShot = thumbnail(pack);
    const place = content.locations[pack.when?.locationId];
    const play = button("▶ 重播", () => {
      if (!replay(pack.id)) {
        detail.querySelector("[role=status]").textContent = "目前無法重播，請確認剩餘行動。";
        return;
      }
      played = true;
      host.close();
    }, "memory-replay");
    const message = element("p", "memory-status");
    message.setAttribute("role", "status");
    detail.append(detailShot, element("h3", "", pack.name));
    if (place) detail.append(element("p", "memory-place", place.name));
    if (pack.summary) detail.append(element("p", "memory-description", pack.summary));
    detail.append(element("h4", "", "出場角色"), avatars(memoryCast(pack)), play, message);
    paintThumbnail(detailShot);
  }
  function list() {
    const packs = completed();
    count.textContent = `已看 ${packs.length} 篇`;
    const shown = packs.filter((pack) => !filter || memoryCast(pack).includes(filter));
    const current = shown.find((pack) => pack.id === chosen);
    if (!current) chosen = void 0;
    const keys = new Set(packs.flatMap(memoryCast));
    filters.replaceChildren();
    for (const id of [null, ...keys]) {
      const tab = button(id ? content.characters[id].name : "全部", () => {
        filter = id;
        list();
        filters.querySelector('[aria-pressed="true"]')?.focus();
      });
      tab.setAttribute("aria-pressed", String(filter === id));
      filters.append(tab);
    }
    thumbnails = [];
    grid.replaceChildren();
    for (const pack of shown) {
      const shot = thumbnail(pack);
      thumbnails.push(shot);
      const tile = button("", () => {
        chosen = pack.id;
        for (const control of grid.querySelectorAll(".memory-card")) {
          control.setAttribute("aria-pressed", String(control === tile));
        }
        describe(pack);
      }, "memory-card");
      tile.setAttribute("aria-label", pack.name);
      tile.setAttribute("aria-pressed", String(chosen === pack.id));
      const foot = element("span", "memory-card-foot");
      foot.append(avatars(memoryCast(pack).slice(0, 3)), element("span", "memory-seen", "✓ 已看"));
      tile.append(shot, element("strong", "", pack.name), foot);
      grid.append(tile);
    }
    if (!shown.length) grid.append(element("p", "memory-empty", "看完的劇情會收在這裡。"));
    describe(current);
  }
  host.querySelector("#memory-close").addEventListener("click", () => host.close());
  host.addEventListener("close", () => {
    thumbnails = [];
    detailShot = null;
    grid.replaceChildren();
    detail.replaceChildren();
    onClose(played);
    played = false;
  });
  return {
    open() {
      if (host.open) return;
      chosen = void 0;
      filter = null;
      list();
      host.showModal();
      host.querySelector("#memory-close").focus();
      onOpen();
    },
    get active() {
      return host.open;
    },
    wanted: () => host.open ? [content.artwork.atlas, ...completed().map(({ id }) => memoryImage(id))] : [],
    paint() {
      if (!host.open) return;
      const bitmap = assets.get(content.artwork.atlas);
      if (bitmap !== avatarBitmap) {
        avatarBitmap = bitmap;
        host.querySelectorAll(".memory-avatars").forEach(paintAvatars);
      }
      for (const node of thumbnails) paintThumbnail(node);
      if (detailShot) paintThumbnail(detailShot);
    }
  };
}
