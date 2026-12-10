// Game scene runtime: messenger.
function createMessenger(host, { content, world, progress, quests, dailyRequests, close, refresh, openStory, goAppointment, completedStory, askPassTime, canPhoneTalk, collectReport, openBattle, battleAvailable, battleUnlocked }) {
  const invites = Object.values(content.invitations);
  const kinds = { task: "委託", invitation: "約定" };
  const kindIcons = { task: "📋", invitation: "🤝" };
  const hours = { morning: "早上", noon: "中午", evening: "傍晚", night: "夜間" };
  const replyLimit = 12;
  const replyLength = 160;
  let selected = null;
  let note = "";
  let atEnd = false;
  let previous = "";
  host.addEventListener("keydown", (event) => {
    const panel = host.firstElementChild;
    if (!panel?.classList.contains("messenger")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    if (event.key !== "Tab") return;
    const controls = [...panel.querySelectorAll('button:enabled, input:enabled, [tabindex="0"]')];
    const first = controls[0];
    const last = controls.at(-1);
    const focused = document.activeElement;
    if (event.shiftKey ? focused === first || focused.tabIndex < 0 : focused === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  });
  function saved(id) {
    const row = progress.data.invitations?.[id];
    return {
      read: row?.read === true,
      accepted: row?.accepted === true,
      met: row?.met === true,
      deferredDay: readDay(row?.deferredDay),
      replies: Array.isArray(row?.replies) ? row.replies.filter((text) => typeof text === "string").slice(0, replyLimit).map((text) => text.slice(0, replyLength)) : [],
      acceptedAfter: bounded(row?.acceptedAfter, replyLimit)
    };
  }
  function contacts() {
    if (openingLocked() && !openingAllows("agent")) return [];
    const invited = invites.flatMap((invite) => {
      const character = world.character(invite.characterId);
      if (!canMeet(character)) return [];
      const record = saved(invite.id);
      const remote = !world.place.locationId || world.locationFor(character) !== world.place.locationId;
      return remote || record.accepted && invite.storyId ? [{ id: invite.id, invite, character, record, remote }] : [];
    });
    const requests = dailyRequests.entries().flatMap((request) => {
      const character = world.character(request.id);
      if (!canMeet(character)) return [];
      const remote = !world.place.locationId || world.locationFor(character) !== world.place.locationId;
      return [{ id: `daily-${request.id}`, request, character, remote }];
    });
    const listed = new Set([...invited, ...requests].map(({ character }) => character.id));
    const messages = world.characters.flatMap(({ id }) => {
      const character = world.character(id);
      const remote = !world.place.locationId || world.locationFor(character) !== world.place.locationId;
      return !listed.has(id) && (progress.report(id) || canPhoneTalk(character) && remote) ? [{ id, character, remote }] : [];
    });
    const reports = /* @__PURE__ */ new Set();
    return [...requests, ...invited, ...messages].map((entry) => {
      const id = entry.character.id;
      const report = reports.has(id) ? null : progress.report(id);
      reports.add(id);
      return { ...entry, report };
    }).sort((a, b) => Number(Boolean(b.report?.unread)) - Number(Boolean(a.report?.unread)));
  }
  const unread = ({ report, record, request, remote }) => report?.unread || request && !request.read || record && !record.read && remote;
  function update(id, modify) {
    return progress.edit((next) => {
      const row = saved(id);
      if (modify(row, next) === false) return false;
      next.invitations = { ...next.invitations, [id]: row };
    });
  }
  function reset() {
    selected = null;
    note = "";
    atEnd = false;
    previous = "";
  }
  function focusList() {
    host.querySelector(".messenger-inbox button")?.focus({ preventScroll: true });
  }
  function openThread(id) {
    const contact = contacts().find((entry) => entry.id === id);
    if (!contact) return;
    selected = id;
    note = "";
    atEnd = true;
    if (contact.record && !contact.record.read && !update(id, (row) => {
      row.read = true;
    })) note = "無法儲存已讀狀態。";
    if (contact.request) dailyRequests.read(contact.character.id);
    if (contact.report?.unread) progress.readReport(contact.character.id);
    refresh();
    host.querySelector(".messenger-title")?.focus({ preventScroll: true });
  }
  function appointment({ timeSlots, locationId }) {
    const periods = timeSlots.map((slot) => hours[slot]).join("或");
    return `約定：${periods}・${content.locations[locationId].name}`;
  }
  function answerInvite(id, answer) {
    const contact = contacts().find((entry) => entry.id === id && entry.invite && entry.remote);
    if (!contact) return;
    const { invite } = contact;
    const person = contact.character;
    const requirement = content.stories[invite.storyId]?.when ?? content.quests[invite.questId]?.target;
    const available = requirement?.holdCharacter ? world.canHold(requirement.presentCharacters, invite.locationId) : invite.timeSlots.some((slot) => world.locationFor(person, slot) === invite.locationId);
    if (answer !== "later" && !available) {
      note = "約定地點目前無法碰面。";
      refresh();
      return;
    }
    const updated = update(id, (row, next) => {
      if (row.accepted || row.deferredDay === next.day) return false;
      if (answer === "later") row.deferredDay = next.day;
      else {
        if (invite.questId && !quests.acceptInto(next, invite.questId, true)) return false;
        row.accepted = true;
      }
      row.read = true;
    });
    note = updated ? "" : "目前無法儲存回覆。";
    atEnd = true;
    refresh();
  }
  function launchBond({ invite, record }) {
    if (!record?.accepted || !invite?.storyId || completedStory(invite.storyId)) return;
    const region = content.regions[content.locations[invite.locationId]?.regionId];
    if (world.locationOpen(invite.locationId) && goAppointment(invite)) return;
    note = !world.locationOpen(invite.locationId) ? region?.unlockHint ?? "赴約地點尚未開放。" : "目前無法前往約定地點。";
    atEnd = true;
    refresh();
  }
  function answerRequest(contact, decision) {
    const ok = dailyRequests.answer(contact.character.id, decision, (next, id) => quests.acceptInto(next, id, true));
    note = ok ? "" : "目前無法接取這項任務。";
    atEnd = true;
    refresh();
  }
  function systemCard({ id, invite, record, request, remote }) {
    if (request) {
      const title = content.quests[request.questId].name;
      return {
        key: id,
        kind: "task",
        title,
        lines: request.messages,
        appointment: `委託：${title}`,
        accept: !request.decision,
        reply: request.decision === "accept" ? "答應" : request.decision === "later" ? "改天" : "",
        bond: "",
        finished: false,
        notice: note
      };
    }
    if (!invite) return null;
    const deferredToday = record.deferredDay === progress.data.day;
    return {
      key: invite.id,
      kind: invite.kind,
      title: invite.name,
      lines: invite.messages,
      appointment: record.met ? "已赴約" : appointment(invite),
      accept: remote && !record.accepted && !deferredToday,
      reply: record.accepted ? "答應" : deferredToday ? "改天" : "",
      bond: record.accepted && invite.storyId ? content.stories[invite.storyId].name : "",
      finished: Boolean(invite.storyId && completedStory(invite.storyId)),
      notice: note
    };
  }
  function hostSession() {
    const slot = host.querySelector(".messenger-host-slot");
    if (!slot) return null;
    const contact = contacts().find((entry) => entry.id === selected);
    if (!contact || !canPhoneTalk(contact.character)) return null;
    return {
      contact,
      slot,
      card: systemCard(contact),
      report: contact.report,
      canWrite: contact.remote && progress.canAct && !mutedStates.has(contact.character.state)
    };
  }
  function hostAction(id, action, key) {
    const session = hostSession();
    if (!session || session.contact.character.memberId !== id) return;
    const { contact } = session;
    if (action === "collect-report" && session.report?.key === key && session.report.pending) {
      collectReport(contact.character.id);
      return;
    }
    if (session.card?.key !== key) return;
    if ((action === "accept" || action === "later") && session.card?.accept) {
      if (contact.request) answerRequest(contact, action);
      else answerInvite(contact.id, action);
    }
    if (action === "story" && session.card?.bond && !session.card.finished) launchBond(contact);
  }
  function inbox(body, entries) {
    body.classList.add("messenger-inbox");
    if (!entries.length) {
      const empty = openingLocked() && content.pack?.openings[currentOpening()]?.emptyInbox;
      body.append(element("p", "messenger-empty", empty || "目前沒有新的委託、約定或傳訊。"));
      return;
    }
    for (const contact of entries) {
      const { id, invite, request, character, report } = contact;
      const row = button("", () => openThread(id), "messenger-contact");
      const info = element("span", "messenger-contact-info");
      const detail = element("span", "messenger-contact-detail");
      if (request) detail.append(element("span", "messenger-kind-icon is-task", kindIcons.task), element("span", "", `任務 · ${content.quests[request.questId].name}`));
      else if (invite) {
        const icon = element("span", `messenger-kind-icon is-${invite.kind}`, kindIcons[invite.kind]);
        icon.setAttribute("aria-hidden", "true");
        detail.append(icon, element("span", "", `${kinds[invite.kind]} · ${invite.name}`));
      } else detail.append(element("span", "", report?.pending ? "工作回報" : "聊天"));
      if (invite && report?.pending) detail.append(element("span", "", "・工作回報"));
      info.append(element("strong", "", character.name), detail);
      row.append(avatar(character), info);
      const isUnread = unread(contact);
      if (isUnread) row.append(element("span", "messenger-unread", "未讀"));
      row.setAttribute("aria-label", `${character.name}：${request ? content.quests[request.questId].name : invite?.name ?? (report?.pending ? "工作回報" : "聊天")}${isUnread ? "（未讀）" : ""}`);
      body.append(row);
    }
  }
  function characterMessage(character, lines) {
    const group = element("div", "messenger-character");
    const messages = element("div", "messenger-bubbles");
    messages.append(element("strong", "", character.name));
    for (const line of lines) messages.append(element("p", "messenger-bubble from-character", line));
    group.append(avatar(character), messages);
    return group;
  }
  function conversation(body, contact) {
    const { character, report } = contact;
    const card = systemCard(contact);
    body.classList.add("messenger-thread");
    body.setAttribute("aria-label", `與${character.name}的星語訊息`);
    if (card) renderInvitation(body, contact, card);
    if (report) {
      const claim = report.pending ? button("收下回報", () => collectReport(character.id), "messenger-report") : element("p", "messenger-system-note", "已收下回報");
      body.append(characterMessage(character, ["交代的事辦好了。"]), claim);
    }
  }
  function renderInvitation(body, contact, card) {
    const { character, id } = contact;
    body.append(characterMessage(character, card.lines), element("p", "messenger-system-note", card.appointment));
    if (card.accept) {
      const replies = element("div", "messenger-replies");
      const reply = (decision) => contact.request ? answerRequest(contact, decision) : answerInvite(id, decision);
      replies.append(
        button("答應", () => reply("accept"), "messenger-accept"),
        button("改天吧", () => reply("later"), "messenger-accept")
      );
      body.append(replies);
    }
    if (card.reply) body.append(element("p", "messenger-bubble from-player", card.reply));
    if (card.bond) {
      const bond = element("section", "messenger-bond");
      const go = button(card.finished ? "已看完 · 可在回想重播" : "循星而去", () => launchBond(contact));
      go.disabled = card.finished;
      bond.append(element("h3", "", "羈絆劇情"), element("p", "", card.bond), go);
      body.append(bond);
    }
    if (card.notice) {
      const status = element("p", "messenger-system-note", card.notice);
      status.setAttribute("role", "status");
      body.append(status);
    }
  }
  function render() {
    const entries = contacts();
    const contact = entries.find(({ id }) => id === selected);
    if (selected && !contact) reset();
    const battleApps = battleAvailable?.();
    const battleReady = battleApps && battleUnlocked();
    const battleIcons = battleApps && Object.values(content.battleBalance.entrance.icons?.app ?? {}).map((name) => Boolean(assets.get(name)));
    const key = JSON.stringify([
      battleApps,
      battleReady,
      battleIcons,
      selected,
      note,
      progress.data.day,
      entries.map(({ id, character, record, request, remote, report }) => [id, character.memberId, record, request, remote, report]),
      contact?.invite?.storyId ? completedStory(contact.invite.storyId) : false,
      contact ? progress.characterHistory(contact.character.id) : [],
      Boolean(assets.get(content.artwork.atlas))
    ]);
    if (previous === key && host.firstElementChild?.classList.contains("messenger")) return;
    previous = key;
    const oldBody = host.querySelector(".messenger-body");
    const sameView = oldBody?.classList.contains(contact ? "messenger-thread" : "messenger-inbox");
    const oldScroll = sameView ? oldBody.scrollTop : 0;
    const stickToLatest = atEnd || sameView && oldScroll >= oldBody.scrollHeight - oldBody.clientHeight - 2;
    const panel = element("section", "messenger");
    const title = element("h2", "messenger-title", contact?.character.name ?? "星語");
    title.id = "messenger-title";
    title.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", title.id);
    panel.setAttribute("aria-modal", "true");
    const header = element("header", "messenger-header");
    if (contact) header.append(button("返回", () => {
      reset();
      refresh();
      focusList();
    }, "messenger-back"));
    header.append(title, button("收起水晶", close, "messenger-close"));
    const body = element("div", "messenger-body");
    body.tabIndex = 0;
    const scroll = element("div", "messenger-scroll");
    const updateScrollState = () => scroll.classList.toggle("has-earlier", body.scrollTop > 2);
    body.addEventListener("scroll", updateScrollState);
    scroll.append(body);
    panel.append(header, scroll);
    if (contact) {
      if (canPhoneTalk(contact.character)) {
        scroll.classList.add("messenger-host-slot");
        body.replaceChildren(element("p", "messenger-empty", "正在開啟聊天…"));
      } else conversation(body, contact);
    } else {
      inbox(body, entries);
      const rest = button("盯著水晶發呆", () => askPassTime(rest), "messenger-pass-time");
      if (battleApps) {
        const app = button("作戰 App", () => openBattle(app), "battle-phone-app");
        app.prepend(battleEntranceIcon("app"));
        app.disabled = !battleReady;
        if (!battleReady) app.title = "完成「異常訊號」後開放";
        panel.append(app);
      }
      panel.append(rest);
    }
    const hadBattleFocus = document.activeElement?.matches(".battle-phone-app") && host.contains(document.activeElement);
    host.replaceChildren(panel);
    if (hadBattleFocus) host.querySelector(".battle-phone-app")?.focus({ preventScroll: true });
    body.scrollTop = stickToLatest && contact ? body.scrollHeight : oldScroll;
    updateScrollState();
    atEnd = false;
  }
  return {
    render,
    reset,
    hostSession,
    hostAction,
    readVisibleReport(id) {
      const current = contacts().find((entry) => entry.id === selected && entry.character.id === id);
      if (current?.report?.unread) progress.readReport(id);
    },
    unread: () => contacts().filter(unread).length
  };
}
