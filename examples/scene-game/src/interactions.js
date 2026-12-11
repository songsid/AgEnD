// Game scene runtime: interactions.
function createInteractions(content, world, progress, quests) {
  const packs = Object.values(content.interactions).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  const itemCount = (data, id) => bounded(data.items[id]);
  const hasResponse = (pack, person) => Boolean(canMeet(person) && !mutedStates.has(person.state) && Object.hasOwn(pack.byState, person.state));
  function cost(pack, itemId) {
    if (!itemId) return pack.consumeItem;
    const item = Object.hasOwn(content.world.gifts ?? {}, itemId) && content.world.gifts[itemId];
    if (!item || item.kind !== pack.id) return null;
    return pack.consumeItem && { id: itemId, count: pack.consumeItem.count };
  }
  function status(id, person, itemId) {
    const pack = content.interactions[id];
    if (!pack || !Object.hasOwn(content.interactions, id) || !hasResponse(pack, person)) return "目前無法互動";
    if (progress.broken(person.id)) return "好感存檔待修復";
    if (!progress.canAct) return "本時段行動已用完";
    if (!requirementsMet(pack.when, progress.data, world.place)) return "尚未達到條件";
    const { remainingMs, uses, slotsUsed } = progress.activityState(person.id, pack.id);
    if (pack.oncePerTimeSlot && slotsUsed?.includes(world.place.timeSlot)) return "這個時段摸過了";
    if (pack.dailyLimit !== void 0 && uses >= pack.dailyLimit) return "今日已達上限";
    if (remainingMs > 0) return `${Math.ceil(remainingMs / 1e3)} 秒`;
    const consume = cost(pack, itemId);
    if (consume === null) return "無法贈送這份禮物";
    if (consume && itemCount(progress.data, consume.id) < consume.count) return `缺少${quests.itemLabel(consume.id)}`;
    return "";
  }
  function run(id, person, itemId) {
    if (status(id, person, itemId)) return null;
    const pack = content.interactions[id];
    const response = pack.byState[person.state];
    const changed = progress.spendAction((next) => {
      const consume = cost(pack, itemId);
      if (consume) {
        const count = itemCount(next, consume.id);
        if (count < consume.count) return false;
        next.items = { ...next.items, [consume.id]: count - consume.count };
      }
      if (!progress.award(next, person.id, response.affection)) return false;
      progress.recordActivity(next, person.id, pack);
      quests.record(next, { event: "interaction", interactionId: id, characters: [person.id] });
    });
    return changed ? response : null;
  }
  return { status, run, available(person) {
    return packs.filter((pack) => hasResponse(pack, person));
  } };
}
