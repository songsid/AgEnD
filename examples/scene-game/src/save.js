// Game scene runtime: save.
const saveLimit = 256 * 1024;
const saveInterval = 15e3;
const savedSize = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const isRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const manualSlotCount = 6;
const slotTime = (value) => Number.isSafeInteger(value) && value > 0 ? value : null;
const validRoom = (room) => isRecord(room) && room.version === 1 && isRecord(room.characters);
const played = (room) => validRoom(room) && Boolean(room.locationId || room.regionId || room.welcomeSeen === true || Object.values(room.characters).some((row) => isRecord(row) && row.score > 0) || isRecord(room.quests) && Object.keys(room.quests).length || isRecord(room.stories) && Object.keys(room.stories).length);
function createSave(bridge, onStatus) {
  let document = {};
  let mode = "demo";
  let blocked = false;
  let dirty = false;
  let failure = "";
  let inflight = null;
  let timer;
  let seq = 0;
  let nextSend = 0;
  let retryAfter = 0;
  let requestFlush = false;
  const sent = [];
  function status() {
    if (blocked) return { label: "存檔受保護", error: failure };
    if (mode !== "live") return { label: "示範模式", error: "" };
    if (failure) return { label: failure, error: failure };
    if (dirty || inflight) return { label: "正在存檔", error: "" };
    return { label: "已存檔", error: "" };
  }
  function publish() {
    onStatus(status(), mode === "live" && !blocked && dirty && !inflight);
  }
  function load(raw, nextMode) {
    mode = nextMode;
    nextSend = performance.now() + saveInterval;
    if (mode === "live" && raw !== null && raw !== void 0) {
      if (!isRecord(raw) || savedSize(raw) > saveLimit || Object.hasOwn(raw, "roomB") && (!isRecord(raw.roomB) || raw.roomB.version !== 1 || !isRecord(raw.roomB.characters)) || !Object.hasOwn(raw, "roomB") && isRecord(raw.affection) && raw.affection.version !== void 0 && raw.affection.version !== 1) {
        blocked = true;
        failure = "存檔格式或版本無法讀取，已保留原存檔";
      } else {
        document = raw;
      }
    }
    publish();
  }
  function schedule() {
    clearTimeout(timer);
    publish();
    if (mode !== "live" || blocked || inflight || !dirty) return;
    const now = performance.now();
    while (sent.length && now - sent[0] >= 60020) sent.shift();
    const rate = sent.length >= 6 ? sent[0] + 60020 : 0;
    const due = Math.max(retryAfter, rate, requestFlush ? 0 : nextSend);
    if (due > now) {
      timer = setTimeout(schedule, due - now);
      return;
    }
    const req = `save-${++seq}`;
    sent.push(now);
    nextSend = now + saveInterval;
    requestFlush = false;
    dirty = false;
    inflight = { req, timer: setTimeout(() => receive({ req, ok: false }), 2e4) };
    publish();
    try {
      bridge.send("save", { req, data: document });
    } catch {
      receive({ req, ok: false });
    }
  }
  function receive({ req, ok }) {
    if (inflight?.req !== req) return;
    clearTimeout(inflight.timer);
    inflight = null;
    if (ok === true) {
      failure = "";
      retryAfter = 0;
    } else {
      failure = "存檔失敗，重試中";
      dirty = true;
      retryAfter = performance.now() + saveInterval;
    }
    schedule();
  }
  function replace(next) {
    if (blocked) return false;
    if (savedSize(next) > saveLimit) {
      failure = "存檔空間已滿";
      publish();
      return false;
    }
    if (failure === "存檔空間已滿") failure = "";
    document = next;
    if (mode === "live") {
      dirty = true;
      requestFlush = true;
      schedule();
    } else publish();
    return true;
  }
  function slots() {
    const manual = isRecord(document.roomBSlots) ? document.roomBSlots : {};
    return {
      auto: played(document.roomB) ? { room: document.roomB, savedAt: slotTime(document.roomBSavedAt) } : null,
      manual: Array.from({ length: manualSlotCount }, (_, index) => {
        const slot = manual[String(index + 1)];
        return isRecord(slot) && validRoom(slot.room) ? { room: slot.room, savedAt: slotTime(slot.savedAt) } : null;
      })
    };
  }
  function change(nextRoom) {
    if (blocked) return false;
    const next = { ...document, roomB: nextRoom, roomBSavedAt: Date.now() };
    if (savedSize(next) > saveLimit) {
      failure = "存檔空間已滿";
      publish();
      return false;
    }
    if (JSON.stringify(document.roomB) === JSON.stringify(nextRoom)) return true;
    if (failure === "存檔空間已滿") failure = "";
    document = next;
    if (mode === "live") {
      dirty = true;
      schedule();
    }
    return true;
  }
  return {
    load,
    change,
    receive,
    status,
    slots,
    get current() {
      return document;
    },
    // Save the game in play into manual slot n (1–6).
    saveSlot(n, savedAt = Date.now()) {
      if (!validRoom(document.roomB) || !(n >= 1 && n <= manualSlotCount)) return false;
      const manual = isRecord(document.roomBSlots) ? document.roomBSlots : {};
      return replace({ ...document, roomBSlots: { ...manual, [String(n)]: { room: document.roomB, savedAt } } });
    },
    // Put manual slot n into play (the automatic slot takes it; the manual slot stays as it was).
    loadSlot(n) {
      const slot = slots().manual[n - 1];
      return Boolean(slot) && replace({ ...document, roomB: slot.room, roomBSavedAt: Date.now() });
    },
    // A new game: the automatic slot starts over from `room` (settings carried over); manual slots stay; the save from
    // before rooms (affection) goes too, so it is not read back into the new game.
    startNew(room) {
      const { roomB, roomBSavedAt, affection, ...rest } = document;
      return replace({ ...rest, roomB: room, roomBSavedAt: Date.now() });
    },
    // A record kept beside the rooms (a new game, a loaded or saved slot all keep it).
    keep(key, value) {
      if (JSON.stringify(document[key]) === JSON.stringify(value)) return true;
      return replace({ ...document, [key]: value });
    },
    get blocked() {
      return blocked;
    },
    flush() {
      if (dirty && !blocked) {
        requestFlush = true;
        schedule();
      }
    }
  };
}
