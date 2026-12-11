// Game scene runtime: world map.
function createWorldOverview(content2, world, chooseRegion, previewRegion) {
  const entries = Object.values(content2.regions).map((region) => ({
    ...region,
    center: content2.artwork.layout.regions[region.id]?.center ?? region.worldPin
  })).sort((a, b) => a.center.x - b.center.x);
  const map = createMapOverview("世界地圖", entries, chooseRegion, { fit: "width", previewRegion });
  return {
    suspend: map.suspend,
    render(host, heading, { pending, selectedRegion, timeSlot }) {
      map.render(host, null, content2.world.mapImage, selectedRegion, timeSlot, (region) => {
        const hasReport = world.characters.some(({ id }) => {
          const person = world.character(id);
          return person.memberId && pending(id) && content2.locations[world.locationFor(person)]?.regionId === region.id;
        });
        const alert = content2.artwork.layout.ui.alert?.name;
        return { key: `${hasReport}/${Boolean(alert && assets.get(alert))}`, draw: () => hasReport ? [badge()] : [] };
      }, (region) => !world.regionOpen(region.id));
    }
  };
}
function createRegionOverview(region, sites, navigate, { openBattle, battleUnlocked, openBuilding } = {}) {
  const map = createMapOverview(region.name + "地圖", sites, (id) => {
    const site = sites.find((entry) => entry.id === id);
    if (site.battle) {
      if (battleUnlocked()) openBattle();
    } else if (site.locked) announce("尚未開放", 1800);
    else if (site.routes?.length > 1) {
      map.showDestinations(site, site.routes.map((locationId) => ({
        name: content.locations[locationId].name,
        open: () => navigate(region.id, locationId)
      })));
    } else if (site.routes?.length === 1) navigate(region.id, site.routes[0]);
    else if (site.buildingId) openBuilding(site.buildingId);
    else navigate(region.id, site.locationId);
  }, { regional: true, fit: region.mapFit, fixedMarkers: region.fixedMarkers === true });
  return {
    suspend: map.suspend,
    render(host, heading, timeSlot, indicators) {
      map.render(
        host,
        heading,
        region.mapImage,
        null,
        timeSlot,
        ({ locationId }) => locationId && indicators(locationId),
        battleUnlocked && ((site) => site.battle ? !battleUnlocked() : site.locked)
      );
    }
  };
}
function createBuildingMenu(building, navigate) {
  const menu = element("section", "building-facility-menu");
  menu.setAttribute("aria-label", building.name);
  menu.append(element("h2", "", building.name));
  for (const entry of building.menu) {
    const control = button(entry.name, () => navigate(building.regionId, entry.locationId, building.id));
    if (entry.locationId) control.dataset.locationId = entry.locationId;
    else control.disabled = true;
    menu.append(control);
  }
  return {
    suspend() {
    },
    render(host) {
      if (menu.parentNode !== host) host.replaceChildren(menu);
    }
  };
}
function createDungeonOverview(pack, navigate) {
  const sites = pack.nodes.map((node) => ({ ...node, name: content.locations[node.locationId]?.name ?? node.name }));
  return createRegionOverview({ id: null, name: pack.name, mapImage: pack.mapImage }, sites, navigate);
}
function createMapOverview(label, sites, choose, { regional = false, fit = "contain", previewRegion, fixedMarkers = false } = {}) {
  const viewport = element("div", "world-map-viewport");
  viewport.classList.toggle("is-region-map", regional);
  viewport.tabIndex = 0;
  viewport.setAttribute("aria-label", label);
  const plane = element("div", "world-map-plane");
  const pins = element("div", "regions");
  const controls = element("div", "map-tools");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "地圖縮放");
  const zoomOut = button("−");
  const reset = button("100%");
  const zoomIn = button("+");
  zoomOut.setAttribute("aria-label", "縮小地圖");
  reset.setAttribute("aria-label", "重設地圖縮放");
  zoomIn.setAttribute("aria-label", "放大地圖");
  controls.append(zoomOut, reset, zoomIn);
  const destinations = regional ? element("section", "map-destinations") : null;
  if (destinations) {
    destinations.hidden = true;
    destinations.setAttribute("aria-label", "選擇路口去向");
  }
  viewport.append(plane, pins, controls, ...destinations ? [destinations] : []);
  const dragHint = regional ? null : element("p", "world-map-drag-hint", "拖動地圖可看更多區域");
  if (dragHint) {
    dragHint.hidden = true;
    viewport.append(dragHint);
  }
  let learnedDrag = false;
  const dismissDragHint = () => {
    if (!dragHint) return;
    learnedDrag = true;
    dragHint.hidden = true;
  };
  const entries = sites.map((region) => {
    const pin = button("", null, region.locked ? "region-pin is-locked" : "region-pin");
    pin.dataset.mapSite = region.id;
    if (regional) {
      pin.classList.add("location-button");
      if (region.locationId) pin.dataset.locationId = region.locationId;
      if (region.buildingId) pin.dataset.buildingId = region.buildingId;
      if (region.battle) pin.classList.add("battle-map-entrance");
    } else pin.dataset.regionId = region.id;
    if (region.locked && regional) pin.setAttribute("aria-label", `${region.name}，尚未開放`);
    const symbol = element("span", "pin-dot");
    symbol.setAttribute("aria-hidden", "true");
    if (region.locked) symbol.append(element("span", "pin-lock"));
    const label2 = element("span", "pin-label", region.name);
    if (!regional) label2.append(element("small", "", region.locked ? "尚未開放" : "可前往"));
    const report = element("span", regional ? "location-indicators" : "pin-report");
    pin.append(label2);
    const leader = fixedMarkers ? element("span", "map-location-leader") : null;
    if (leader) {
      leader.hidden = symbol.hidden = true;
      leader.setAttribute("aria-hidden", "true");
      symbol.classList.add("fixed-map-marker");
      symbol.classList.toggle("is-locked", Boolean(region.locked));
      symbol.dataset.fixedMarker = region.id;
      pins.prepend(leader, symbol);
    } else pin.prepend(symbol);
    pin.append(report);
    pins.append(pin);
    const road = region.navigationButton && button("", null, "map-road-button");
    if (road) {
      road.hidden = true;
      pin.classList.add("has-road-button");
      road.dataset.mapSite = region.id;
      road.setAttribute("aria-label", region.name);
      pins.append(road);
    }
    return { region, pin, symbol, leader, road, anchor: region.labelAnchor ?? region.center, report, area: null, signature: "" };
  });
  function locationAreas() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "map-location-areas");
    svg.setAttribute("viewBox", "0 0 1 1");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    for (const entry of entries) {
      const { region } = entry;
      if (!region.polygon) continue;
      const area = document.createElementNS(svg.namespaceURI, "polygon");
      area.dataset.mapSite = region.id;
      area.setAttribute("points", region.polygon.map(({ x, y }) => `${x},${y}`).join(" "));
      area.classList.toggle("is-locked", region.locked);
      svg.append(area);
      entry.area = area;
    }
    return svg;
  }
  function showRoadIcon(button2, art, selected) {
    const normal = assets.get(art.image);
    const image = selected ? assets.get(art.hoverImage ?? art.selectedImage) ?? normal : normal;
    if (image === button2.roadArt && button2.childNodes.length) return;
    button2.roadArt = image;
    button2.replaceChildren(image ? photoCanvas(image, "map-road-icon") : element("span", "", "→"));
  }
  function shadedRegionArt(bitmap) {
    const canvas = photoCanvas(bitmap);
    const { width, height } = canvas;
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.beginPath();
    for (const { region } of entries) {
      if (!region.locked || !region.polygon) continue;
      const [first, ...corners] = region.polygon;
      ctx.moveTo(first.x * width, first.y * height);
      for (const { x, y } of corners) ctx.lineTo(x * width, y * height);
      ctx.closePath();
    }
    ctx.clip();
    ctx.filter = "grayscale(.92) brightness(.58)";
    ctx.drawImage(bitmap, 0, 0);
    ctx.restore();
    return canvas;
  }
  function tintMap(canvas, image, light) {
    if (!light) return canvas;
    const { width, height } = canvas;
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    const tint = ctx.createLinearGradient(0, 0, 0, height);
    tint.addColorStop(0, light === "night" ? "#354875" : "#ffc494");
    tint.addColorStop(1, light === "night" ? "#5879ae" : "#f5ad8a");
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = light === "night" ? "#181f3c" : "#4c220c";
    ctx.fillRect(0, 0, width, height);
    if (light === "night") {
      ctx.fillStyle = "#fbc779c8";
      ctx.shadowColor = "#ffc77d";
      ctx.shadowBlur = width * 5e-3;
      for (const [x, y, w, h] of content.world.mapLights?.[image] ?? []) {
        ctx.fillRect(x * width, y * height, w * width, h * height);
      }
    }
    ctx.restore();
    return canvas;
  }
  let highlighted = null;
  let choiceSite = null;
  let previewed = null;
  let previewTimer;
  function preview(id) {
    if (!previewRegion || id === previewed) return;
    clearTimeout(previewTimer);
    previewed = id;
    if (id) previewTimer = setTimeout(() => previewRegion(id), 160);
  }
  function highlight(id) {
    id ??= choiceSite;
    if (!regional || id === highlighted) return;
    for (const { region, pin, area, road } of entries) {
      pin.classList.toggle("is-hovered", region.id === id);
      area?.classList.toggle("is-hovered", region.id === id);
      if (road) showRoadIcon(road, region.navigationButton, region.id === id);
    }
    highlighted = id;
  }
  function lockedAreaShade(width, height) {
    const shade = element("canvas", "map-locked-shade");
    shade.setAttribute("aria-hidden", "true");
    shade.width = 320;
    shade.height = Math.round(320 * height / width);
    const ctx = shade.getContext("2d");
    const points2 = entries.map(({ anchor, region }) => ({
      x: anchor.x * shade.width,
      y: anchor.y * shade.height,
      locked: region.locked
    }));
    for (const site of points2.filter(({ locked }) => locked)) {
      let polygon = [[0, 0], [shade.width, 0], [shade.width, shade.height], [0, shade.height]];
      for (const other of points2) {
        if (other === site) continue;
        const midX = (site.x + other.x) / 2;
        const midY = (site.y + other.y) / 2;
        const side = ([x, y]) => (x - midX) * (other.x - site.x) + (y - midY) * (other.y - site.y);
        polygon = polygon.flatMap((from, index) => {
          const to = polygon[(index + 1) % polygon.length];
          const a = side(from);
          const b = side(to);
          if (a <= 0 === b <= 0) return a <= 0 ? [from] : [];
          const t = a / (a - b);
          const cross = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
          return a <= 0 ? [from, cross] : [cross];
        });
      }
      if (!polygon.length) continue;
      ctx.moveTo(...polygon[0]);
      for (const point of polygon.slice(1)) ctx.lineTo(...point);
      ctx.closePath();
    }
    ctx.fillStyle = "#131b2b99";
    ctx.fill();
    return shade;
  }
  const points = /* @__PURE__ */ new Map();
  let map = null;
  let lighting = "";
  let zoom = 1;
  let centerX = 0.5;
  let centerY = 0.5;
  let gesturing = false;
  let pressed = null;
  let viewWidth = 0;
  let viewHeight = 0;
  let frame = 0;
  let previousFrame = 0;
  let momentum = null;
  let velocity = { x: 0, y: 0, time: 0 };
  let canCoast = false;
  let zoomToolsTimer;
  function hideZoomTools() {
    clearTimeout(zoomToolsTimer);
    controls.classList.remove("is-revealed");
  }
  function revealZoomTools() {
    clearTimeout(zoomToolsTimer);
    controls.classList.add("is-revealed");
    zoomToolsTimer = setTimeout(hideZoomTools, 1e3);
  }
  function geometry() {
    const w = viewWidth;
    const h = viewHeight;
    const scale = map ? (fit === "width" ? w / map.width : Math.min(w / map.width, h / map.height)) * zoom : 0;
    const width = map ? map.width * scale : 0;
    const height = map ? map.height * scale : 0;
    const limit = (center, art, view) => art <= view ? (view - art) / 2 : Math.min(0, Math.max(view - art, view / 2 - center * art));
    return { w, h, width, height, x: limit(centerX, width, w), y: limit(centerY, height, h) };
  }
  function measurePinBoxes() {
    if (!regional) return;
    const hidden = entries.filter(({ pin }) => pin.hidden);
    for (const { pin } of hidden) pin.hidden = false;
    for (const entry of entries) {
      entry.size = { width: entry.pin.offsetWidth, height: entry.pin.offsetHeight };
    }
    for (const { pin } of hidden) pin.hidden = true;
  }
  function positionRegionLabels(labels, w, h, markers, roadBoxes) {
    const placed = [
      ...[...markers.values()].map(({ x, y }) => ({ left: x - 12, right: x + 12, top: y - 24, bottom: y })),
      ...roadBoxes
    ];
    const gap = 4;
    labels.sort((a, b) => Number(a.entry.region.locked ?? false) - Number(b.entry.region.locked ?? false));
    for (const { entry, left, top } of labels) {
      const { width, height } = entry.size;
      const minX = width / 2 + gap, maxX = w - minX;
      const minY = height / 2 + gap, maxY = h - minY;
      const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
      const x = clamp(left, minX, maxX), y = clamp(top, minY, maxY);
      const xs = [x, minX, maxX];
      const ys = [y, minY, maxY];
      for (const box of placed) {
        xs.push(box.left - minX, box.right + minX);
        ys.push(box.top - minY, box.bottom + minY);
      }
      let best = null, distance = Infinity;
      for (const nextX of xs) {
        if (nextX < minX || nextX > maxX) continue;
        for (const nextY of ys) {
          if (nextY < minY || nextY > maxY) continue;
          const cost = (nextX - x) ** 2 + (nextY - y) ** 2;
          if (cost >= distance) continue;
          const box = {
            left: nextX - width / 2,
            right: nextX + width / 2,
            top: nextY - height / 2,
            bottom: nextY + height / 2
          };
          if (placed.some((other) => box.left < other.right + gap && box.right > other.left - gap && box.top < other.bottom + gap && box.bottom > other.top - gap)) continue;
          distance = cost;
          best = { x: nextX, y: nextY, box };
        }
      }
      if (!best) {
        entry.pin.hidden = true;
        continue;
      }
      placed.push(best.box);
      entry.pin.style.transform = `translate3d(${best.x}px, ${best.y}px, 0) translate(-50%, -50%)`;
      const marker = markers.get(entry);
      if (marker) {
        const x2 = marker.x, y2 = marker.y - 11;
        const dx = clamp(x2, best.box.left, best.box.right) - x2;
        const dy = clamp(y2, best.box.top, best.box.bottom) - y2;
        entry.leader.style.width = `${Math.hypot(dx, dy)}px`;
        entry.leader.style.transform = `translate3d(${x2}px, ${y2}px, 0) rotate(${Math.atan2(dy, dx)}rad)`;
        entry.leader.hidden = false;
      }
    }
  }
  function paintCamera() {
    if (!map) return;
    const { w, h, width, height, x, y } = geometry();
    if (!width || !height) return;
    plane.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
    const labels = [];
    const markers = /* @__PURE__ */ new Map();
    const roadBoxes = [];
    for (const entry of entries) {
      const { pin, anchor, symbol, leader, road } = entry;
      if (road) {
        const { position, viewportPadding = 4 } = entry.region.navigationButton;
        const roadX = x + position.x * width;
        const roadY = y + position.y * height;
        const inset = 22 + viewportPadding;
        road.hidden = roadX < 0 || roadX > w || roadY < 0 || roadY > h;
        if (!road.hidden) {
          const screenX = Math.min(w - inset, Math.max(inset, roadX));
          const screenY = Math.min(h - inset, Math.max(inset, roadY));
          const box = { left: screenX - 22, top: screenY - 22, right: screenX + 22, bottom: screenY + 22 };
          road.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`;
          roadBoxes.push(box);
        }
      }
      if (leader) {
        const marker = { x: x + entry.region.center.x * width, y: y + entry.region.center.y * height };
        symbol.hidden = marker.x < 0 || marker.x > w || marker.y < 0 || marker.y > h;
        leader.hidden = true;
        if (!symbol.hidden) {
          symbol.style.transform = `translate3d(${marker.x}px, ${marker.y}px, 0) translate(-50%, -100%)`;
          markers.set(entry, marker);
        }
      }
      const left = x + anchor.x * width;
      const top = y + anchor.y * height;
      const visible = leader ? markers.has(entry) : left >= 0 && left <= w && top >= 0 && top <= h;
      if (pin.hidden === visible) pin.hidden = !visible;
      if (!visible) continue;
      if (regional) {
        labels.push({ entry, left, top });
        continue;
      }
      const margin = Math.min(w / 2, w <= 480 ? 50 : 54);
      const pinX = Math.min(w - margin, Math.max(margin, left));
      const pinY = Math.min(h - 68, Math.max(48, top));
      pin.style.transform = `translate3d(${pinX}px, ${pinY}px, 0) translateX(-50%)`;
    }
    if (regional) positionRegionLabels(labels, w, h, markers, roadBoxes);
  }
  function syncCamera() {
    const { w, h, width, height, x, y } = geometry();
    if (!width || !height) return;
    centerX = (w / 2 - x) / width;
    centerY = (h / 2 - y) / height;
    schedulePaint();
  }
  function syncZoomControls() {
    const { w, h, width, height } = geometry();
    zoomOut.disabled = zoom <= 1;
    zoomIn.disabled = zoom >= 4;
    reset.textContent = `${Math.round(zoom * 100)}%`;
    const canPan = width > w + 1 || height > h + 1;
    viewport.classList.toggle("can-pan", canPan);
    if (dragHint) dragHint.hidden = learnedDrag || !canPan;
  }
  function measure() {
    viewWidth = viewport.clientWidth;
    viewHeight = viewport.clientHeight;
    const { width, height } = geometry();
    if (!width || !height) return;
    plane.style.width = `${width / zoom}px`;
    plane.style.height = `${height / zoom}px`;
    measurePinBoxes();
    syncZoomControls();
    syncCamera();
  }
  function schedulePaint() {
    if (!frame) frame = requestAnimationFrame(paintFrame);
  }
  function paintFrame(now) {
    frame = 0;
    if (!viewport.isConnected || !map || !viewWidth || !viewHeight) {
      momentum = null;
      return;
    }
    if (momentum) {
      const dt = Math.min(32, Math.max(0, now - previousFrame));
      const { w, h, width, height, x, y } = geometry();
      const nextX = glide(momentum.x, x, w - width, now, dt);
      const nextY = glide(momentum.y, y, h - height, now, dt);
      centerX = (w / 2 - nextX) / width;
      centerY = (h / 2 - nextY) / height;
      if (momentum.x.done && momentum.y.done) momentum = null;
      previousFrame = now;
    }
    paintCamera();
    if (momentum) schedulePaint();
  }
  function glide(axis, position, min, now, dt) {
    if (axis.done || min >= 0) {
      axis.done = true;
      return position;
    }
    if (axis.bounce) {
      const t = Math.min(1, (now - axis.bounce.start) / 180);
      axis.done = t === 1;
      return axis.bounce.edge + axis.bounce.distance * Math.sin(Math.PI * t);
    }
    const next = position + axis.speed * dt;
    if (next < min || next > 0) {
      const edge = next > 0 ? 0 : min;
      const distance = Math.min(-min, 22, Math.max(5, Math.abs(axis.speed) * 12));
      axis.bounce = { edge, start: now, distance: next > 0 ? -distance : distance };
      return edge;
    }
    axis.speed *= Math.exp(-dt / 210);
    axis.done = Math.abs(axis.speed) < 0.025;
    return next;
  }
  function releaseMomentum() {
    const now = performance.now();
    if (!canCoast || now - velocity.time > 110 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    momentum = {
      x: { speed: velocity.x, done: Math.abs(velocity.x) < 0.06 },
      y: { speed: velocity.y, done: Math.abs(velocity.y) < 0.06 }
    };
    previousFrame = now;
    schedulePaint();
  }
  function pan(dx, dy) {
    const { width, height } = geometry();
    if (!width || !height) return;
    centerX -= dx / width;
    centerY -= dy / height;
    syncCamera();
  }
  function changeZoom(factor, x, y, nextX = x, nextY = y) {
    const before = geometry();
    if (!before.width || !before.height) return;
    revealZoomTools();
    const worldX = (x - before.x) / before.width;
    const worldY = (y - before.y) / before.height;
    zoom = Math.min(4, Math.max(1, zoom * factor));
    const after = geometry();
    centerX = worldX + (after.w / 2 - nextX) / after.width;
    centerY = worldY + (after.h / 2 - nextY) / after.height;
    syncZoomControls();
    syncCamera();
  }
  let pointerBounds = null;
  const relative = (event, box = pointerBounds ?? viewport.getBoundingClientRect()) => {
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) });
  viewport.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".map-tools, .map-destinations") || event.pointerType === "mouse" && event.button !== 0) return;
    if (points.size >= 2) return;
    preview(null);
    if (points.size === 0) pointerBounds = viewport.getBoundingClientRect();
    const point = relative(event);
    points.set(event.pointerId, point);
    if (points.size === 1) {
      pressed = { ...point, site: event.target.closest("[data-map-site]")?.dataset.mapSite };
      gesturing = false;
      canCoast = true;
      momentum = null;
      velocity = { x: 0, y: 0, time: performance.now() };
    } else {
      gesturing = true;
      canCoast = false;
    }
    viewport.setPointerCapture(event.pointerId);
  });
  viewport.addEventListener("pointermove", (event) => {
    const previous = points.get(event.pointerId);
    if (!previous) {
      if (event.pointerType === "mouse") {
        const site = event.target.closest("[data-map-site]")?.dataset.mapSite ?? null;
        highlight(site);
        preview(site);
      }
      return;
    }
    if (!map) return;
    const point = relative(event);
    points.set(event.pointerId, point);
    if (points.size === 2) {
      const other = [...points].find(([id]) => id !== event.pointerId)[1];
      const before = midpoint(previous, other);
      const after = midpoint(point, other);
      if (before.d > 0 && after.d > 0) changeZoom(after.d / before.d, before.x, before.y, after.x, after.y);
    } else if (gesturing || pressed && Math.hypot(point.x - pressed.x, point.y - pressed.y) > 7) {
      const origin = gesturing ? previous : pressed;
      pan(point.x - origin.x, point.y - origin.y);
      const now = performance.now();
      const dt = Math.max(8, now - velocity.time);
      const speed = (axis) => Math.max(-2.5, Math.min(
        2.5,
        velocity[axis] * 0.25 + (point[axis] - origin[axis]) / dt * 0.75
      ));
      velocity = { x: speed("x"), y: speed("y"), time: now };
      gesturing = true;
    }
    if (gesturing) {
      highlight(null);
      dismissDragHint();
    }
    viewport.classList.toggle("is-panning", gesturing);
  });
  function stop(event, activate) {
    if (!points.has(event.pointerId)) return;
    points.delete(event.pointerId);
    if (points.size) return;
    const id = pressed?.site;
    if (activate && gesturing) releaseMomentum();
    else if (activate && id && pressed) {
      const end = relative(event);
      if (Math.hypot(end.x - pressed.x, end.y - pressed.y) <= 7) choose(id, event.pointerType !== "mouse");
    }
    pressed = null;
    pointerBounds = null;
    gesturing = false;
    viewport.classList.remove("is-panning");
  }
  viewport.addEventListener("pointerup", (event) => stop(event, true));
  viewport.addEventListener("pointercancel", (event) => stop(event, false));
  viewport.addEventListener("lostpointercapture", (event) => stop(event, false));
  viewport.addEventListener("click", (event) => {
    if (event.pointerType || event.detail !== 0) return;
    const id = event.target.closest("button[data-map-site]")?.dataset.mapSite;
    if (id) choose(id);
  });
  viewport.addEventListener("pointerleave", () => {
    highlight(null);
    preview(null);
  });
  viewport.addEventListener("focusin", (event) => highlight(event.target.closest("button[data-map-site]")?.dataset.mapSite));
  viewport.addEventListener("focusout", () => highlight(null));
  viewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (!map || event.target.closest(".map-tools")) return;
    momentum = null;
    const { x, y } = relative(event, viewport.getBoundingClientRect());
    const amount = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    changeZoom(Math.exp(-Math.max(-140, Math.min(140, amount)) * 4e-3), x, y);
  }, { passive: false });
  viewport.addEventListener("keydown", (event) => {
    if (event.target !== viewport || !map) return;
    const directions = { ArrowLeft: [64, 0], ArrowRight: [-64, 0], ArrowUp: [0, 64], ArrowDown: [0, -64] };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    momentum = null;
    pan(...direction);
  });
  controls.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse") revealZoomTools();
  });
  controls.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") revealZoomTools();
  });
  onSurfacePress(controls, (event) => event.target.closest("button:not(:disabled)"), (chosen) => {
    momentum = null;
    if (chosen === reset) {
      revealZoomTools();
      zoom = 1;
      centerX = centerY = 0.5;
      syncZoomControls();
      syncCamera();
    } else {
      changeZoom(chosen === zoomIn ? 1.3 : 1 / 1.3, viewWidth / 2, viewHeight / 2);
    }
  });
  new ResizeObserver(() => {
    if (points.size) pointerBounds = viewport.getBoundingClientRect();
    measure();
  }).observe(viewport);
  return {
    showDestinations(site, choices) {
      if (!destinations) return;
      const controls2 = choices.map(({ name, open }) => button(name, open));
      const close = button("取消", () => {
        destinations.hidden = true;
        choiceSite = null;
        highlight(null);
        entries.find((entry) => entry.region.id === site.id)?.pin.focus();
      });
      destinations.replaceChildren(element("strong", "", site.name), ...controls2, close);
      destinations.hidden = false;
      choiceSite = site.id;
      highlight(site.id);
      controls2[0]?.focus({ preventScroll: true });
    },
    suspend() {
      if (destinations) destinations.hidden = true;
      choiceSite = null;
      hideZoomTools();
      preview(null);
      momentum = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      points.clear();
      pressed = null;
      pointerBounds = null;
      gesturing = false;
      viewport.classList.remove("is-panning");
      highlight(null);
      if (!map) return;
      map = null;
      plane.replaceChildren();
    },
    render(host, heading, image, selected, timeSlot, indicators, lockFor) {
      const mounting = viewport.parentElement !== host;
      if (mounting) host.replaceChildren(viewport, ...heading ? [heading] : []);
      const bitmap = assets.get(image);
      const changedArt = bitmap !== map;
      let changedLocks = false;
      if (lockFor) for (const entry of entries) {
        const { region, pin, report } = entry;
        const locked = lockFor(region);
        if (locked === Boolean(region.locked)) continue;
        region.locked = locked;
        changedLocks = true;
        pin.classList.toggle("is-locked", locked);
        if (entry.leader) entry.symbol.classList.toggle("is-locked", locked);
        if (!regional) pin.querySelector(".pin-label small").textContent = locked ? "尚未開放" : "可前往";
        if (region.battle) {
          pin.disabled = locked;
          pin.setAttribute("aria-label", locked ? `${region.name}，尚未開放` : region.name);
        }
        if (region.unlockHint && locked) pin.title = region.unlockHint;
        else pin.removeAttribute("title");
        report.replaceChildren();
        entry.signature = "";
      }
      const nextLight = ["evening", "night"].includes(timeSlot) ? timeSlot : "";
      if (changedArt || changedLocks || lighting !== nextLight) {
        map = bitmap;
        lighting = nextLight;
        highlight(null);
        if (map) {
          const art = tintMap(regional ? shadedRegionArt(map) : photoCanvas(map), image, lighting);
          plane.replaceChildren(art, regional ? locationAreas() : lockedAreaShade(map.width, map.height));
        } else plane.replaceChildren();
      }
      viewport.dataset.lighting = lighting || "day";
      viewport.classList.toggle("has-world-art", Boolean(map));
      controls.hidden = !map;
      let labelsChanged = false;
      const markerName = content.artwork.layout.ui.marker?.name;
      for (const entry of entries) {
        const { region, pin, report, road } = entry;
        if (road) showRoadIcon(road, region.navigationButton, highlighted === region.id);
        const dot = entry.symbol;
        if (region.battle) {
          const states = Object.values(content.battleBalance.entrance.icons?.room ?? {});
          const state = states.map((name) => Boolean(assets.get(name))).join();
          if (dot.dataset.art !== state) {
            dot.dataset.art = state;
            dot.replaceChildren(battleEntranceIcon("room"));
          }
        } else {
          const icon = !regional && assets.get(region.worldPinImage) || assets.get(markerName);
          if (region.locked && changedLocks && !dot.querySelector(".pin-lock")) dot.replaceChildren(element("span", "pin-lock"));
          if (!region.locked && (changedLocks || icon !== entry.marker)) dot.replaceChildren(...icon ? [photoCanvas(icon, "map-marker")] : []);
          entry.marker = icon;
        }
        if (!regional) pin.setAttribute("aria-pressed", String(selected === region.id));
        const decoration = !region.locked && indicators(region);
        if (decoration && decoration.key !== entry.signature) {
          report.replaceChildren(...decoration.draw());
          entry.signature = decoration.key;
          labelsChanged = true;
        }
        if (!map) {
          pin.hidden = false;
          if (entry.leader) entry.leader.hidden = dot.hidden = true;
          if (road) road.hidden = true;
        }
      }
      if (map && (mounting || changedArt || changedLocks)) measure();
      else if (map && regional && labelsChanged) {
        measurePinBoxes();
        schedulePaint();
      }
    }
  };
}
