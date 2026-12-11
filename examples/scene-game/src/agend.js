// Game scene runtime: agend.
function createAgend(bridge) {
  const last = /* @__PURE__ */ new Map();
  let characterContext = false;
  let characterFields = false;
  function send(type, fields) {
    const { characterId, ...message } = fields;
    if (characterId && characterFields) message.characterId = characterId;
    if (characterId && characterContext && type === "scene.event" && message.event !== "character_context") {
      bridge.send(type, { id: message.id, event: "character_context", period: message.period, value: characterId });
    }
    bridge.send(type, message);
  }
  return {
    on(type, callback) {
      bridge.on(type, callback);
    },
    send,
    configure(init) {
      characterFields = init.caps?.includes("character.context") === true;
      characterContext = init.manifest?.events?.some((event) => event.id === "character_context") === true;
    },
    open(type, person, fields = {}) {
      if (!person?.memberId || mutedStates.has(person.state) && fields.dock?.mode !== "phone") return false;
      const now = performance.now();
      if (now - (last.get(type) ?? -Infinity) < 1e3) return false;
      last.set(type, now);
      send(type, { ...fields, id: person.memberId, characterId: person.id });
      return true;
    }
  };
}
