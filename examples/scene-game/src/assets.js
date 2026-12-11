// Game scene runtime: assets.
function createAssets(bridge, artwork, changed, onMissing) {
  const entries = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  const sentTimes = [];
  let catalog = /* @__PURE__ */ new Set();
  let sentBytes = 0;
  let peakDecodedBytes = 0;
  let requestCount = 0;
  let wakeup;
  let serial = 0;
  let wanted = /* @__PURE__ */ new Set();
  let warming = null;
  let warmTimer;
  const sealed = /* @__PURE__ */ new Map();
  let sealedKey = null;
  let atlasCells = [];
  const canonical = (name) => sealed.has(name) ? name : artwork.aliases[name] ?? name;
  const known = (name) => catalog.has(name) || sealed.has(name);
  const setPack = (pack) => {
    catalog = /* @__PURE__ */ new Set();
    if (pack?.id !== artwork.packId) return "wrong-pack";
    if (!Array.isArray(pack.files) || !pack.files.includes(artwork.versionTag)) return "wrong-version";
    catalog = new Set(pack.files);
    return artwork.files.every((name) => catalog.has(name)) ? "ok" : "missing-files";
  };
  const forget = (entry) => {
    if (entry.req) pending.delete(entry.req);
    clearTimeout(entry.timer);
    entry.bitmap?.close();
    entries.delete(entry.name);
  };
  function pump() {
    clearTimeout(wakeup);
    const now = performance.now();
    while (sentTimes.length && now - sentTimes[0] >= 1050) sentTimes.shift();
    for (const entry of entries.values()) {
      if (entry.state !== "queued") continue;
      if (pending.size >= 4) return;
      if (sentTimes.length >= 50) {
        wakeup = setTimeout(pump, sentTimes[0] + 1050 - now);
        return;
      }
      const req = `art-${++serial}`;
      entry.req = req;
      entry.state = "waiting";
      entry.timer = setTimeout(() => receive({ req, name: entry.name, bytes: null }), 12e3);
      pending.set(req, entry);
      sentTimes.push(now);
      requestCount++;
      entry.file = sealed.get(entry.name) ?? entry.name;
      bridge.send("asset.get", { req, name: entry.file });
    }
  }
  async function receive({ req, name, bytes, missing }) {
    const entry = pending.get(req);
    if (!entry || entry.file !== name || entry.state !== "waiting") return;
    clearTimeout(entry.timer);
    entry.state = "decoding";
    let bitmap = null;
    try {
      if (bytes instanceof ArrayBuffer) {
        sentBytes += bytes.byteLength;
        const picture = sealed.has(entry.name) ? await openSealedPicture(sealedKey, bytes) : bytes;
        if (picture) bitmap = await createImageBitmap(new Blob([picture]));
        if (bitmap && entry.name === artwork.atlas && atlasCells.length) bitmap = await paintCells(bitmap);
      }
    } catch {
    }
    if (pending.get(req) !== entry) {
      bitmap?.close();
      return;
    }
    pending.delete(req);
    entry.bitmap = bitmap;
    entry.state = bitmap ? "ready" : "absent";
    if (!bitmap && wanted.has(entry.name) && typeof missing === "string" && missing.length <= 50) onMissing?.(missing);
    peakDecodedBytes = Math.max(peakDecodedBytes, stats().decodedBytes);
    pump();
    if (wanted.has(entry.name)) changed();
  }
  function reconcile() {
    for (const entry of entries.values()) if (!wanted.has(entry.name) && entry.name !== warming) forget(entry);
    for (const name of wanted) queue(name);
    if (warming) queue(warming);
    pump();
  }
  function queue(name) {
    if (!entries.has(name)) entries.set(name, { name, state: "queued" });
  }
  function clearWarm() {
    clearTimeout(warmTimer);
    warming = null;
  }
  function keep(names) {
    wanted = new Set(names.filter(Boolean).map(canonical).filter(known));
    if (wanted.has(warming)) {
      const entry = entries.get(warming);
      if (entry?.state === "absent") forget(entry);
      clearWarm();
    }
    reconcile();
  }
  function warm(name) {
    if (!name) return;
    name = canonical(name);
    if (!known(name) || wanted.has(name) || warming === name) return;
    clearWarm();
    warming = name;
    warmTimer = setTimeout(() => {
      clearWarm();
      reconcile();
    }, 3500);
    reconcile();
  }
  function stats() {
    let decoded = 0;
    let decodedBytes = 0;
    for (const { bitmap } of entries.values()) {
      if (!bitmap) continue;
      decoded++;
      decodedBytes += bitmap.width * bitmap.height * 4;
    }
    return { decoded, decodedBytes, peakDecodedBytes, requestCount, sentBytes };
  }
  async function paintCells(atlas) {
    const canvas = new OffscreenCanvas(atlas.width, atlas.height);
    const context = canvas.getContext("2d");
    context.drawImage(atlas, 0, 0);
    for (const { x, y, image } of atlasCells) context.drawImage(image, x, y);
    atlas.close();
    return createImageBitmap(canvas);
  }
  async function addSealed(pictures, avatars, key) {
    sealedKey = key;
    for (const [name, file] of Object.entries(pictures)) if (catalog.has(file)) sealed.set(name, file);
    const cells = await Promise.all(Object.values(avatars).map(async ({ x, y, data }) => {
      try {
        return { x, y, image: await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])) };
      } catch {
        return null;
      }
    }));
    atlasCells = cells.filter(Boolean);
    const atlas = entries.get(artwork.atlas);
    if (atlas) forget(atlas);
    reconcile();
    changed();
  }
  return {
    setPack,
    receive,
    keep,
    warm,
    stats,
    addSealed,
    get(name) {
      return entries.get(canonical(name))?.bitmap ?? null;
    },
    has(name) {
      return known(canonical(name));
    },
    failed(name) {
      return entries.get(canonical(name))?.state === "absent";
    },
    hasOriginal(name) {
      return known(name);
    },
    release() {
      clearWarm();
      keep([]);
    }
  };
}
function photoCanvas(bitmap, className = "", crop = null) {
  const canvas = element("canvas", className);
  canvas.setAttribute("aria-hidden", "true");
  const width = crop?.width ?? bitmap.width;
  const height = crop?.height ?? bitmap.height;
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(bitmap, crop?.x ?? 0, crop?.y ?? 0, width, height, 0, 0, width, height);
  return canvas;
}
const portraitHeights = /* @__PURE__ */ new WeakMap();
function portraitCanvas(bitmap, className) {
  let height = portraitHeights.get(bitmap);
  if (height === void 0) {
    const probe = document.createElement("canvas");
    probe.width = bitmap.width;
    probe.height = Math.min(bitmap.height, 24);
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    const top = bitmap.height - probe.height;
    ctx.drawImage(bitmap, 0, top, probe.width, probe.height, 0, 0, probe.width, probe.height);
    const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
    for (let row = probe.height - 1; row >= 0 && height === void 0; row--) {
      const rowStart = row * probe.width * 4;
      for (let alpha = rowStart + 3; alpha < rowStart + probe.width * 4; alpha += 4) {
        if (data[alpha] >= 64) {
          height = top + row + 1;
          break;
        }
      }
    }
    height ??= bitmap.height;
    portraitHeights.set(bitmap, height);
  }
  if (height === bitmap.height) return photoCanvas(bitmap, className);
  const canvas = element("canvas", className);
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(
    bitmap,
    0,
    0,
    bitmap.width,
    height,
    0,
    bitmap.height - height,
    bitmap.width,
    height
  );
  return canvas;
}
function placePortrait(canvas, width, height, station, offsetY, dialogue) {
  if (!canvas) return;
  const rect = portraitRectangle(width, height, canvas.width, canvas.height, station, offsetY, dialogue);
  canvas.style.setProperty("--portrait-left", `${rect.left}px`);
  canvas.style.setProperty("--portrait-bottom", `${height - rect.bottom}px`);
  canvas.style.setProperty("--portrait-width", `${rect.width}px`);
  canvas.style.setProperty("--portrait-height", `${rect.height}px`);
  canvas.classList.toggle("raised-portrait", rect.fadeHeight > 0);
  if (rect.fadeHeight) canvas.style.setProperty("--portrait-cut-fade", `${rect.fadeHeight}px`);
}
function normalizeLayer(node, rect) {
  node.style.left = `${rect.x * 100}%`;
  node.style.top = `${rect.y * 100}%`;
  node.style.width = `${rect.w * 100}%`;
  node.style.height = `${rect.h * 100}%`;
}
