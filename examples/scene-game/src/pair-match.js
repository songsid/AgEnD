// Game scene runtime: pair match.
function createPairMatch(pack, host, clock, onResult) {
  const cards = pack.params.pairs.flatMap(({ left, right }, index) => [
    { image: left, pair: index },
    { image: right, pair: index }
  ]);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  const grid = element("div", "match-grid");
  const columns = Math.ceil(Math.sqrt(cards.length));
  grid.style.setProperty("--match-columns", columns);
  grid.style.setProperty("--match-rows", Math.ceil(cards.length / columns));
  const counters = element("p", "match-counters");
  const matched = /* @__PURE__ */ new Set();
  let flipped = [];
  let deadline = 0;
  let resetAt = null;
  let moves = 0;
  let score = 0;
  let frame = null;
  let ended = false;
  const nodes = cards.map((_, index) => {
    const node = button("", null, "match-card");
    node.dataset.index = index;
    grid.append(node);
    return { node, state: "", bitmap: null };
  });
  onSurfacePress(
    grid,
    (event) => event.target.closest(".match-card:not(:disabled)")?.dataset.index,
    (index) => flip(Number(index))
  );
  host.replaceChildren(counters, grid);
  function paint() {
    cards.forEach((card, i) => {
      const view = nodes[i];
      const faceUp = flipped.includes(i);
      const state = matched.has(i) ? "matched" : faceUp ? "open" : "closed";
      const image = state === "matched" ? null : assets.get(faceUp ? card.image : pack.theme.cardBack);
      view.node.disabled = ended || state !== "closed" || resetAt !== null;
      if (state === view.state && image === view.bitmap) return;
      Object.assign(view, { state, bitmap: image });
      view.node.dataset.state = state;
      const label = state === "matched" ? "已配對" : faceUp ? `配對牌面 ${card.pair + 1}` : `翻開第 ${i + 1} 張牌`;
      view.node.setAttribute("aria-label", label);
      const fallback = faceUp ? String(card.pair + 1).padStart(2, "0") : "▤";
      if (state === "matched") view.node.replaceChildren();
      else if (image) view.node.replaceChildren(photoCanvas(image, "match-card-art"));
      else view.node.replaceChildren(element("span", "match-card-fallback", fallback));
    });
  }
  function paintCounters() {
    const seconds = Math.max(0, Math.ceil((deadline - clock.time()) / 1e3));
    const label = `剩餘 ${seconds} 秒　配對 ${score}/${pack.params.pairs.length}　翻牌 ${moves} 回合`;
    if (counters.textContent !== label) counters.textContent = label;
  }
  function finish() {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    paintCounters();
    onResult({ score, moves, seconds: Math.max(0, Math.ceil((deadline - clock.time()) / 1e3)) });
  }
  function tick() {
    if (ended) return;
    const now = clock.time();
    if (now >= deadline) {
      finish();
      return;
    }
    if (resetAt !== null && now >= resetAt) {
      resetAt = null;
      flipped = [];
      paint();
    }
    paintCounters();
    frame = requestAnimationFrame(tick);
  }
  function flip(index) {
    if (ended || resetAt !== null || matched.has(index) || flipped.includes(index)) return;
    if (clock.time() >= deadline) {
      finish();
      return;
    }
    flipped.push(index);
    if (flipped.length === 2) {
      moves++;
      const [a, b] = flipped;
      if (cards[a].pair === cards[b].pair) {
        matched.add(a);
        matched.add(b);
        flipped = [];
        score++;
      } else resetAt = clock.time() + 650;
    }
    paint();
    paintCounters();
    if (score === pack.params.pairs.length) finish();
  }
  return {
    start() {
      deadline = clock.time() + pack.params.timeLimitSeconds * 1e3;
      paint();
      tick();
      nodes[0].node.focus();
    },
    paint,
    stop() {
      ended = true;
      cancelAnimationFrame(frame);
    }
  };
}
