// Game scene runtime: phone.
function createPhone(host, toggle, { content, world, progress, quests, dailyRequests, minigames, launchMinigame, cycleButton, collectReport, feedback, refresh, goQuestTarget, goAppointment, openStory, completedStory, askPassTime, canPhoneTalk, onClose, openBattle, battleAvailable, battleUnlocked }) {
  let active = "messages";
  let completedOpen = false;
  const show = () => {
    host.hidden = false;
    refresh();
  };
  const hide = () => {
    host.hidden = true;
    refresh();
  };
  const close = () => {
    hide();
    onClose();
    toggle.focus();
  };
  const momo = createMessenger(host, { content, world, progress, quests, dailyRequests, close, refresh, openStory, goAppointment, completedStory, askPassTime, canPhoneTalk, collectReport, openBattle, battleAvailable, battleUnlocked });
  toggle.addEventListener("click", () => {
    if (!host.hidden && active === "messages") {
      close();
      return;
    }
    active = "messages";
    momo.reset();
    show();
    host.querySelector(".messenger-title")?.focus();
  });
  function focusHeading(panel) {
    panel?.querySelector(".phone-close")?.focus();
  }
  function questList(panel) {
    const inventory = quests.inventory();
    if (inventory.length) panel.append(element("p", "phone-inventory", inventory.join("　")));
    const list = quests.list();
    for (const [label, states] of [
      ["可領獎", ["ready"]],
      ["進行中", ["active"]],
      ["可接", ["available", "locked"]],
      ["已完成", ["claimed"]]
    ]) {
      const entries = list.filter(({ status }) => states.includes(status));
      if (!entries.length) continue;
      const archive = label === "已完成";
      const group = element(archive ? "details" : "section", "quest-group");
      group.setAttribute("aria-label", label);
      group.append(element(archive ? "summary" : "h3", "quest-group-title", archive ? `已完成（${entries.length}）` : label));
      if (archive) {
        group.open = completedOpen;
        group.addEventListener("toggle", () => {
          if (group.isConnected) completedOpen = group.open;
        });
      }
      for (const entry of entries) group.append(questCard(entry));
      panel.append(group);
    }
  }
  function openQuest(id) {
    active = "quests";
    show();
    const card = host.querySelector(`#quest-${id}`);
    card?.scrollIntoView({ block: "nearest" });
    card?.focus({ preventScroll: true });
  }
  function questCard({ quest, status, counts }) {
    const card = element("section", "quest-card");
    card.setAttribute("aria-label", quest.name);
    card.id = `quest-${quest.id}`;
    card.tabIndex = -1;
    const heading = element("h4", "", quest.name);
    if (quest.daily) heading.append(element("span", "quest-daily", "每日"));
    card.append(heading, element("p", "phone-detail", quest.description));
    const target = quests.targetInfo(quest);
    if (target && ["active", "available", "locked"].includes(status)) {
      card.append(element("p", "quest-note", target.open ? `可進行 · ${target.text}` : target.text));
      const guide = button(`前往${target.location.name}`, () => goQuestTarget(quest), "quest-action");
      guide.disabled = !target.open;
      card.append(guide);
      if (status === "active" && quest.target.holdCharacter) {
        card.append(button("放棄任務", () => {
          if (quests.abandon(quest.id)) refresh();
        }, "quest-action"));
      }
    }
    if (status === "active" || status === "ready") {
      const list = element("ul", "quest-progress");
      quest.objectives.forEach((objective, index) => {
        list.append(element("li", "", `${quests.objectiveText(objective)} ${counts[index]}/${objective.count}`));
      });
      card.append(list);
      const gameIds = new Set(quest.objectives.filter((objective, index) => objective.event === "minigamePassed" && counts[index] < objective.count).map(({ minigameId }) => minigameId));
      for (const game of minigames.list()) {
        if (!gameIds.has(game.id) && !gameIds.has(game.countsAs)) continue;
        const start = button(`開始${minigames.label(game)}`, () => launchMinigame(game.id, true), "quest-action");
        start.disabled = !minigames.canStart(game.id, true);
        if (start.disabled) start.title = "小遊戲條件尚未達成";
        card.append(start);
      }
    }
    if (status === "available" || status === "ready") {
      const accept = status === "available";
      const action = button(accept ? "領取任務" : "領取獎勵", () => {
        const ok = accept ? quests.accept(quest.id) : quests.claim(quest.id);
        if (!ok) {
          feedback("這次變更未儲存，請確認任務條件及存檔狀態。");
          return;
        }
        if (!accept) feedback(quests.rewardSummary(quest.rewards) || `「${quest.name}」已完成。`);
        refresh();
      }, "quest-action");
      action.setAttribute("aria-label", `${accept ? "領取任務" : "領取獎勵"} ${quest.name}`);
      card.append(action);
    } else if (status === "locked" || status === "claimed") {
      card.append(element("p", "quest-note", status === "locked" ? "尚未達到領取條件" : "已完成，獎勵已領取"));
    }
    if (quest.rewards.length && status !== "claimed") card.append(element("p", "quest-note", quest.rewards.map(quests.rewardText).join("、")));
    return card;
  }
  function render() {
    const count = momo.unread();
    const label = count ? `傳訊水晶亮著，有 ${count} 則傳訊` : "傳訊水晶";
    if (toggle.getAttribute("aria-label") !== label) toggle.setAttribute("aria-label", label);
    const unread = toggle.querySelector(".messenger-phone-count");
    if (!count) unread?.remove();
    else if (unread) unread.textContent = String(count);
    else {
      const mark = element("span", "messenger-phone-count", String(count));
      mark.setAttribute("aria-hidden", "true");
      toggle.append(mark);
    }
    toggle.setAttribute("aria-expanded", String(!host.hidden && active === "messages"));
    styleMessenger(host, toggle, count > 0);
    if (host.hidden) {
      if (host.firstChild) host.replaceChildren();
      return;
    }
    host.classList.toggle("is-messenger", active === "messages");
    if (active === "messages") {
      host.classList.remove("has-phone-art");
      momo.render();
      return;
    }
    const previousScroll = host.querySelector(".phone-content")?.scrollTop ?? 0;
    const phone = content.artwork.layout.ui.phone;
    const bitmap = phone && assets.get(phone.name);
    const screen = element("div", "phone-screen");
    if (phone?.screen) normalizeLayer(screen, phone.screen);
    const shell = bitmap ? photoCanvas(bitmap, "phone-art") : null;
    const top = element("div", "phone-header");
    cycleButton.hidden = false;
    cycleButton.classList.add("phone-close");
    top.append(element("h2", "", "任務"), cycleButton, button("收起水晶", close, "phone-close"));
    const panel = element("div", "phone-content");
    panel.id = "phone-content";
    panel.setAttribute("aria-label", "任務清單");
    questList(panel);
    screen.append(top, panel);
    host.classList.toggle("has-phone-art", Boolean(shell));
    host.replaceChildren(...shell ? [shell, screen] : [screen]);
    panel.scrollTop = previousScroll;
  }
  return {
    render,
    close,
    openQuest,
    readVisibleReport(id) {
      if (!host.hidden && active === "messages") momo.readVisibleReport(id);
    },
    hostSession() {
      return !host.hidden && active === "messages" ? momo.hostSession() : null;
    },
    hostAction: momo.hostAction,
    get usesFrame() {
      return !host.hidden && active !== "messages";
    },
    openTab(tab) {
      active = tab;
      show();
      host.querySelector(".phone-content").scrollTop = 0;
      focusHeading(host);
    }
  };
}
