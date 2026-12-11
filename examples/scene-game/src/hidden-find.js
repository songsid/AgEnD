// Game scene runtime: hidden find.
function createHiddenFind(pack, host, clock, onResult) {
  const { points, findCount, randomize, timeLimitSeconds, missPenaltySeconds } = pack.params;
  const pool = [...points];
  if (randomize) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }
  const board = element("div", "hidden-board");
  const counter = element("p", "hidden-counter");
  const feedback = element("p", "hidden-feedback");
  feedback.setAttribute("role", "status");
  const footer = element("div", "hidden-footer");
  const list = element("ul", "hidden-checklist");
  list.setAttribute("aria-label", "本局目標");
  const progress = element("p", "hidden-progress", `已找 0/${findCount}`);
  footer.append(list, progress, feedback);
  const targets = [];
  const missPositions = [];
  let found = 0;
  let misses = 0;
  let deadline = 0;
  let frame = null;
  let zeroFrame = false;
  let ended = false;
  const secondsLeft = () => Math.max(0, Math.ceil((deadline - clock.time()) / 1e3));
  function updateCounter() {
    const text = `${secondsLeft()} 秒`;
    if (counter.textContent !== text) counter.textContent = text;
  }
  function finish() {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    onResult({ score: found, misses, seconds: secondsLeft() });
  }
  function tick() {
    if (ended) return;
    updateCounter();
    if (clock.time() >= deadline) {
      if (zeroFrame) {
        finish();
        return;
      }
      zeroFrame = true;
    }
    frame = requestAnimationFrame(tick);
  }
  function miss(x, y) {
    const now = clock.time();
    if (ended || now >= deadline) return;
    while (missPositions.length && now - missPositions[0].at >= 1e3) missPositions.shift();
    if (missPositions.some((miss2) => Math.hypot(miss2.x - x, miss2.y - y) <= 12)) return;
    missPositions.push({ x, y, at: now });
    misses++;
    deadline -= missPenaltySeconds * 1e3;
    feedback.textContent = `找錯了，扣 ${missPenaltySeconds} 秒`;
    updateCounter();
    if (now >= deadline) finish();
  }
  const blank = button("", null, "hidden-blank");
  blank.setAttribute("aria-label", "檢查空白處");
  board.append(blank);
  for (const [index, point] of pool.slice(0, findCount).entries()) {
    const position = point.positions[randomize ? Math.floor(Math.random() * point.positions.length) : 0];
    const target = button("", null, "hidden-target");
    target.style.left = `${position.x / 1280 * 100}%`;
    target.style.top = `${position.y / 720 * 100}%`;
    target.style.setProperty("--target-scale", String(position.scale));
    target.style.setProperty("--target-diameter", String(position.diameter / 1280));
    target.setAttribute("aria-label", `檢查可疑物 ${index + 1}`);
    const check = element("li", "hidden-check");
    check.setAttribute("aria-label", point.label);
    check.title = point.label;
    const icon = () => {
      const node = element("span", "hidden-fallback", point.label.slice(0, 1));
      node.setAttribute("aria-hidden", "true");
      return node;
    };
    target.append(icon());
    check.append(icon());
    targets.push({ target, check, point, found: false, shownTarget: null, shownIcon: null });
    board.append(target);
    list.append(check);
  }
  function mark(target) {
    const now = clock.time();
    const wins = found + 1 >= pack.passScore;
    if (target.found || ended || now >= deadline && (!wins || !zeroFrame && now - deadline > 1e3 / 60)) return;
    target.found = true;
    target.target.setAttribute("aria-disabled", "true");
    target.target.tabIndex = -1;
    const label = `已找到${target.point.label}`;
    for (const node of [target.target, target.check]) {
      node.classList.add("found");
      node.setAttribute("aria-label", label);
    }
    found++;
    progress.textContent = `已找 ${found}/${findCount}`;
    feedback.textContent = `找到${target.point.label}`;
    if (wins) finish();
  }
  onSurfacePress(board, () => true, (picked, event, touch) => {
    const { clientX: x, clientY: y } = event;
    if (!touch && event.detail === 0 && !event.pointerType) {
      const target = targets.find((entry) => entry.target.contains(event.target));
      if (target) mark(target);
      else if (blank.contains(event.target)) miss(x, y);
      return;
    }
    let nearest = null;
    let distance = Infinity;
    let overFound = false;
    for (const entry of targets) {
      const rect = entry.target.getBoundingClientRect();
      const fromCenter = Math.hypot(x - (rect.left + rect.width / 2), y - (rect.top + rect.height / 2));
      if (fromCenter > rect.width / 2) continue;
      if (entry.found) {
        overFound = true;
        continue;
      }
      if (fromCenter < distance || fromCenter === distance && entry.point.id < nearest.point.id) {
        nearest = entry;
        distance = fromCenter;
      }
    }
    if (nearest) mark(nearest);
    else if (!overFound) miss(x, y);
  });
  host.replaceChildren(board, counter, footer);
  return {
    start() {
      deadline = clock.time() + timeLimitSeconds * 1e3;
      tick();
    },
    stop() {
      ended = true;
      cancelAnimationFrame(frame);
    },
    pictures() {
      return targets.flatMap(({ point }) => [point.image, point.icon]);
    },
    paint() {
      for (const entry of targets) {
        const bitmap = assets.get(entry.point.image);
        if (bitmap && bitmap !== entry.shownTarget) {
          entry.shownTarget = bitmap;
          const art = photoCanvas(bitmap);
          art.style.setProperty("--sprite-width", String(bitmap.width / 1280));
          art.style.setProperty("--sprite-height", String(bitmap.height / 1280));
          entry.target.replaceChildren(art);
        }
        const icon = assets.get(entry.point.icon) ?? bitmap;
        if (icon && icon !== entry.shownIcon) {
          entry.shownIcon = icon;
          entry.check.replaceChildren(photoCanvas(icon));
        }
      }
    }
  };
}
