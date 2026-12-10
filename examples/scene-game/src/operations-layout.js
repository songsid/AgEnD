// Game scene runtime: operations layout.
const operationsSketches = /* @__PURE__ */ new Set(["operations", "chapters", "stages", "team", "replace", "quick", "result", "growth", "character", "exchange", "purchase", "commissions", "activities"]);
const operationLabels = {
  operations: ["作戰中樞", "OPERATION"],
  chapters: ["主線任務", "MAIN STORY"],
  stages: ["主線任務", "MAIN STORY"],
  team: ["編隊", "FORMATION"],
  tower: ["爬塔編隊", "TOWER"],
  replace: ["更換角色", "SELECT"],
  quick: ["快速編隊", "QUICK"],
  growth: ["養成", "CHARACTERS"],
  character: ["角色詳情", "CHARACTER"],
  exchange: ["交換所", "EXCHANGE"],
  purchase: ["交換所", "EXCHANGE"],
  commissions: ["委託", "COMMISSION"],
  activities: ["活動", "EVENT"],
  victory: ["結算", "RESULT"],
  defeat: ["結算", "RESULT"]
};
const operationSize = { width: 1600, height: 900 };
const operationsCreditsBox = [1370, 14, 210, 38];
function applyOperationsLayout(frame, page, host) {
  const body = frame.querySelector(".op-page");
  const tower = body.classList.contains("is-tower");
  const defeat = body.classList.contains("is-defeat");
  const design = tower ? "tower" : page === "result" ? defeat ? "defeat" : "victory" : page;
  frame.dataset.opsDesign = design;
  const q = (selector) => body.querySelector(selector);
  const all = (selector) => [...body.querySelectorAll(selector)];
  const mark = (node, x, y, w, h) => {
    if (!node) return;
    node.classList.add("op-coordinate");
    Object.assign(node.style, { left: x + "px", top: y + "px", width: w == null ? "" : w + "px", height: h == null ? "" : h + "px" });
  };
  const place = (selector, ...box) => mark(q(selector), ...box);
  const by = (name, ...box) => place(`[data-battle-control="${name}"]`, ...box);
  const series = (selector, box) => all(selector).forEach((node, index) => mark(node, ...box(index)));
  const docs = {
    operations() {
      const cards = [
        ["main-story", [40, 100, 720, 700], [75, 605, 600, 170], 60],
        ["commissions", [790, 100, 370, 430], [805, 370, 330, 138], 50],
        ["activities", [1180, 100, 370, 430], [1195, 370, 330, 138], 50],
        ["growth", [790, 570, 370, 210], [805, 675, 320, 95], 40],
        ["exchange", [1180, 570, 370, 210], [1195, 675, 320, 95], 40]
      ];
      for (const [id, box, [x, y, w, h], slant] of cards) {
        const button = q(`[data-battle-control="${id}"]`);
        mark(button, ...box);
        mark(button.querySelector(".op-hub-copy"), x - box[0], y - box[1], w, h);
        button.style.setProperty("--op-image-slant", slant + "px");
      }
    },
    chapters() {
      const boxes = [[60, 200, 300, 500], [420, 150, 440, 610], [900, 200, 300, 500], [1240, 200, 300, 500]];
      series(".op-chapters .op-tile", (i) => boxes[i]);
      by("chapter-arrow-prev", 338, 426, 44, 48);
      by("chapter-arrow-next", 1560, 426, 40, 48);
      series(".op-page-dots button", (i) => [722 + i * 36, 772, 36, 36]);
    },
    stages() {
      const centers = [[540, 560], [660, 430], [780, 560], [900, 430], [1020, 560]];
      series(".op-stage-panel .op-tabs button", (i) => [500 + i * 170, 82, 150, 40]);
      place(".op-chapter-no", 60, 95, 330, 240);
      place(".op-stage-heading h3", 55, 355, 350, 80);
      place(".op-stage-heading .op-cut-stars", 90, 470, 80, 22);
      place(".op-chapter-links", 70, 520, 275, 48);
      all(".op-node").forEach((node, index) => {
        const [x, y] = centers[index] ?? [1020, 663];
        if (node.classList.contains("is-boss")) {
          mark(node, x - 43, y - 43, 86, 104);
          return;
        }
        const width = node.getAttribute("aria-pressed") === "true" ? 92 : 76;
        const height = width * 0.875;
        mark(node, x - width / 2, y - height / 2, width, height);
      });
      place(".op-stage-route", 0, 0, 1600, 900);
      all(".op-stage-connector").forEach((node, index) => {
        const [x, y] = centers[index], [endX, endY] = centers[index + 1];
        mark(node, x, y - 1, Math.hypot(endX - x, endY - y), 2);
        node.style.rotate = Math.atan2(endY - y, endX - x) + "rad";
      });
      place(".op-stage-summary", 1110, 80, 490, 800);
      place(".op-stage-summary h3", 65, 37, 395, 42);
      place(".op-stage-objective", 67, 81, 385, 31);
      place(".op-stage-enemy-label", 63, 112, 385, 34);
      const foes = all(".op-stage-enemies>div").length;
      place(".op-stage-enemies", 70, 151, 375, foes > 2 ? 115 : 126);
      place(".op-stage-conditions", 63, 292, 385, 144);
      place(".op-stage-reward-label", 63, 440, 385, 31);
      place(".op-stage-rewards", 70, 485, 385, 96);
      by("formation", 80, 680, 380, 80);
    },
    team() {
      series(".op-formation>.op-tabs button", (i) => [500 + i * 110, 82, 100, 40]);
      series(".op-team-row h4", (i) => [i === 0 ? 60 : 1040, 143, i === 0 ? 230 : 235, 36]);
      series("[data-lineup-index]", (i) => i < 4 ? [60 + i * 230, 190, 215, 490] : [1040 + (i - 4) * 200, 190, 215, 490]);
      place(".op-team-divider", 1010, 170, 530, 2);
      q(".op-team-divider").style.rotate = "92.16deg";
      place(".op-team-drag", 135, 704, 550, 40);
      place(".op-team-cross", 1040, 704, 380, 40);
      by("enemy-info", 60, 760, 270, 60);
      by("quick", 350, 760, 270, 60);
      by("launch", 1260, 790, 310, 70);
      place(".op-formation>.op-notice", 60, 806, 800, 34);
    },
    tower() {
      place(".op-tower-info", 30, 80, 390, 450);
      place(".op-tower-info h3", 18, 23, 340, 65);
      place(".op-floor-progress-label", 30, 136, 280, 35);
      place(".op-floor-track", 30, 173, 295, 54);
      place(".op-floor-reward-label", 30, 268, 280, 35);
      place(".op-floor-rewards", 30, 306, 320, 80);
      place(".op-tower-introduction", 30, 550, 390, 235);
      place(".op-tower-introduction h3", 18, 18, 340, 40);
      place(".op-tower-introduction p", 30, 67, 324, 151);
      series(".op-team-row h4", (i) => [450, 111 + i * 235, 220, 30]);
      all(".op-team-row").forEach((row, index) => {
        const y = 100 + index * 235;
        [...row.querySelectorAll("[data-lineup-index]")].forEach((node, j) => mark(node, 450 + j * 187, y + 50, 170, 165));
      });
      by("launch", 1250, 800, 310, 60);
    },
    commissions() {
      special();
    },
    activities() {
      special();
    },
    replace() {
      picker(false);
    },
    quick() {
      picker(true);
    },
    growth() {
      place(".op-list-header h3", 40, 90, 465, 40);
      series(".op-list-header>.op-tabs>*", (i) => [1e3 + i * 190, 82, 180, 40]);
      place(".op-f-grid", 40, 150, 1520, 630);
    },
    character() {
      place(".op-detail-portrait", 30, 80, 540, 800);
      alignLeftPortrait(
        q("canvas.op-detail-art"),
        q(".op-detail-backing"),
        [0, 125, 540, 675],
        q('[data-battle-control="preview-expression"]')
      );
      place(".op-detail", 570, 80, 860, 800);
      series(".op-detail>.op-tabs button", (i) => [60, 30 + i * 90, 150, 70]);
      place(".op-detail-content", 250, 0, 580, 800);
      const panel = q(".op-detail-content");
      const tab = panel?.dataset.growthTab;
      const notice = q(".op-detail-content>.op-notice");
      if (notice) mark(notice, 0, 682, 580, 35);
      if (tab === "levels") {
        place(".op-level-summary", 0, 20, 580, 190);
        place(".op-level-stats", 210, 130, 365, 125);
        place(".op-level-role", 0, 279, 580, 38);
        place(".op-level-preview", 0, 320, 580, 32);
        series(".op-materials>.op-material", (i) => [4 + i * 135, 364, 112, 152]);
        by("auto-reports", 0, 540, 130, 48);
        by("clear-reports", 150, 540, 130, 48);
        by("confirm-training", 340, 700, 240, 70);
      } else if (tab === "stars") {
        place(".op-star-comparison", 0, 0, 580, 135);
        place(".op-star-current-label", 0, 30, 240, 32);
        place(".op-star-current", 20, 62, 200, 44);
        place(".op-star-arrow", 240, 45, 48, 48);
        place(".op-star-next", 310, 62, 200, 44);
        place(".op-star-bonuses", 0, 150, 575, 155);
        place(".op-shard-label", 0, 320, 575, 32);
        place(".op-shard-sources-label", 0, 520, 575, 32);
        place(".op-shard-icon", 14, 365, 112, 112);
        place(".op-shard-count", 150, 390, 410, 47);
        place("progress[aria-label='碎片進度']", 150, 445, 400, 15);
        place(".op-star-credits", 150, 472, 410, 32);
        series(".op-star-sources>*", (i) => [i * 190, 560, 170, 50]);
        by("confirm-star", 340, 700, 240, 70);
      } else if (tab === "skills") {
        series(".op-skill", (i) => [0, 20 + i * 150, 570, 135]);
        place(".op-skill-preview", 0, 625, 570, 70);
        by("confirm-skill", 340, 730, 240, 56);
      } else if (tab === "outfits") {
        place(".op-outfits", 0, 70, 570, 580);
        by("apply-outfit", 340, 720, 240, 60);
      }
    },
    exchange() {
      exchange();
    },
    purchase() {
      exchange();
      place(".op-purchase-card", 380, 170, 840, 560);
      place(".op-purchase-card h3:first-child", 0, 0, 840, 90);
      place(".op-purchase-art", 90, 140, 180, 180);
      place(".op-purchase-item", 320, 150, 480, 48);
      place(".op-purchase-held", 320, 200, 490, 38);
      by("minus", 320, 250, 60, 60);
      by("plus", 520, 250, 60, 60);
      place(".op-quantity strong", 420, 250, 60, 60);
      place(".op-price-breakdown", 320, 350, 480, 38);
      place(".op-price-total", 320, 385, 480, 44);
      by("cancel-buy", 140, 460, 280, 70);
      by("confirm-buy", 450, 460, 280, 70);
    },
    victory() {
      place(".op-mvp", 0, 64, 700, 816);
      place(".op-mvp h3", 60, 36, 300, 78);
      const portrait = q(".op-mvp>canvas");
      if (portrait) {
        const { width, height } = portrait;
        const pixels = portrait.getContext("2d").getImageData(0, 0, width, height).data;
        const last = pixels.findLastIndex((alpha, i) => i % 4 === 3 && alpha > 16);
        const visibleHeight = last < 0 ? height : Math.floor(last / (4 * width)) + 1;
        const scale = Math.min(650 / width, 790 / visibleHeight);
        const displayWidth = width * scale;
        mark(portrait, (650 - displayWidth) / 2, 837 - visibleHeight * scale, displayWidth, height * scale);
      }
      place(".op-victory h3", 760, 90, 620, 85);
      place(".op-victory .rt-result-wordmark", 760, 90, 620, 85);
      place(".op-victory .op-result-english", 760, 180, 500, 40);
      place(".op-victory>.op-stars", 1300, 125, 270, 78);
      place(".op-result-conditions", 770, 235, 790, 120);
      place(".op-result-team-label", 760, 365, 720, 35);
      series(".op-result-team>div", (i) => [760 + i * 200, 405, 185, 115]);
      place(".op-result-rewards-label", 760, 560, 740, 38);
      series(".op-result-rewards>div", (i) => [768 + i * 200, 598, 124, 124]);
      series(".op-victory .op-actions button", (i) => i === 0 ? [980, 790, 270, 70] : [1280, 790, 290, 70]);
      place(".op-victory .battle-note", 760, 758, 220, 60);
    },
    defeat() {
      place(".op-defeat-banner", 0, 64, 1600, 296);
      place(".op-defeat h3", 0, 124, 1600, 100);
      place(".op-defeat .rt-result-wordmark", 0, 124, 1600, 100);
      place(".op-defeat .op-result-english", 0, 230, 1600, 42);
      series(".op-defeat-shortcuts .op-tile", (i) => [200 + i * 420, 420, 380, 220]);
      series(".op-defeat .op-actions button", (i) => [520 + i * 310, 720, 280, 80]);
      place(".op-defeat .op-outcome-note", 520, 820, 700, 44);
    }
  };
  function special() {
    place(".op-special-grid", 40, 100, 1520, 740);
  }
  function alignLeftPortrait(portrait, backing, [left, top, width, height], button = null) {
    if (!portrait?.width) return;
    const bottom = top + height;
    const sourceWidth = button ? Number(portrait.dataset.sourceWidth) : portrait.width;
    const sourceHeight = button ? Number(portrait.dataset.sourceHeight) : portrait.height;
    const inset = button ? 16 : 0;
    const scale = Math.min((width - inset) / sourceWidth, (height - inset) / sourceHeight);
    const w = portrait.width * scale, h = portrait.height * scale;
    mark(button ?? portrait, left + (width - w) / 2, bottom - h, w, h);
    mark(backing, left, top, width, height);
  }
  function picker(quick) {
    place(".op-intro", 30, 80, 490, 760);
    place(".op-intro h3", 20, 455, 390, 50);
    alignLeftPortrait(q(".op-intro-art"), q(".op-intro-backdrop"), [20, 20, 390, 420]);
    place(".op-intro-level", 33, 515, 395, 30);
    place(".op-intro-role", 34, 555, 390, 25);
    place(".op-intro-divider-top", 40, 588, 333, 2);
    place(".op-intro-stats", 34, 604, 385, 67);
    place(".op-intro-divider-bottom", 40, 682, 333, 2);
    place(".op-intro-ex", 34, 692, 395, 44);
    place(".op-position-label", 546, 86, 254, 32);
    series(".op-picker-filters>*", (i) => [1270 + i * 150, 86, 140, 32]);
    series(".op-quick .op-list-header .op-tabs button", (i) => [560 + i * 150, 86, 140, 32]);
    place(".op-picker-content .op-character-grid", 560, quick ? 135 : 140, 970, 620);
    if (quick) {
      series(".op-quick-slots>span", (i) => [561 + i * 70, 788, 54, 48]);
      by("clear-team", 1010, 790, 270, 66);
      by("confirm-team", 1300, 790, 270, 66);
    } else {
      by("remove-character", 560, 800, 180, 46);
      by("confirm-character", 1300, 790, 270, 66);
    }
  }
  function exchange() {
    series(".op-shop-categories button", (i) => [30, 100 + i * 90, 250, 70]);
    place(".op-shop-feature", 30, 400, 250, 420);
    place(".op-shop-grid", 320, 100, 1230, 700);
    place(".op-shop-notice", 320, 830, 1200, 50);
  }
  const header = frame.querySelector(".battle-header");
  const title = header.querySelector("h2");
  if (operationLabels[design]) {
    const [name, english] = operationLabels[design];
    title.textContent = name;
    const subtitle = element("span", "op-header-english", english);
    subtitle.style.left = 78 + name.length * (frame.classList.contains("op-approved-m944") ? 29 : 34) + "px";
    header.append(subtitle);
  } else title.classList.add("sr-only");
  mark(header, 0, 0, 470, 64);
  if (!["victory", "defeat"].includes(design)) {
    frame.append(
      element("span", "op-corner op-corner-tl"),
      element("span", "op-corner op-corner-tr"),
      element("span", "op-corner op-corner-bl"),
      element("span", "op-corner op-corner-br")
    );
  }
  const credits = body.querySelector(".op-credit-hud");
  if (credits) {
    frame.append(credits);
    mark(credits, ...operationsCreditsBox);
  }
  docs[design]?.();
  fitOperationsNames(frame);
  if (document.fonts.status !== "loaded") document.fonts.ready.then(() => {
    if (frame.isConnected) fitOperationsNames(frame);
  });
  scaleOperationsFrame(frame, host);
}
function scaleOperationsFrame(frame, host) {
  const scale = Math.min(host.clientWidth / operationSize.width, host.clientHeight / operationSize.height);
  frame.style.setProperty("--ops-scale", String(scale));
}
function fitOperationsNames(frame) {
  const context = document.createElement("canvas").getContext("2d");
  for (const name of frame.querySelectorAll(".op-fit-name")) {
    name.style.removeProperty("font-size");
    const width = name.clientWidth - 2;
    if (width <= 0) continue;
    const { fontSize, fontWeight, fontFamily } = getComputedStyle(name);
    context.font = `${fontWeight} ${fontSize} ${fontFamily}`;
    const textWidth = context.measureText(name.textContent).width;
    if (textWidth > width) name.style.fontSize = `${Math.floor(parseFloat(fontSize) * width / textWidth * 10) / 10}px`;
  }
}
