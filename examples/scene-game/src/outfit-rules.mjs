// Game scene runtime: outfit rules.
export function locationOutfitRule(content, locationId) {
  const locations = content.outfitRules?.locations;
  return locations && Object.hasOwn(locations, locationId) ? locations[locationId] : null;
}
export function resolveLocationOutfit(content, person, locationId, requested) {
  if (!person) return null;
  const rule = locationOutfitRule(content, locationId);
  const looks = person.locationLooks?.[locationId];
  const special = looks?.[person.state] ?? looks?.default;
  const look = special && (!special.unlessManual || !person.chosenOutfit) ? special : null;
  const select = (outfit2, idle, expression, kind = null) => {
    const normal = person.outfits?.[outfit2]?.expressions.normal ?? idle;
    const ownIdle = outfit2 ? `chars/${person.id}/${outfit2}/location-idle.webp` : null;
    return {
      outfit: outfit2,
      expression,
      kind,
      normal,
      idleImage: idle ?? (ownIdle && content.idleStage?.sprites?.[ownIdle] ? ownIdle : null) ?? person.idleImage ?? null
    };
  };
  for (const kind of rule ? [rule.kind, ...rule.fallbackKinds ?? []] : []) {
    const dress = person.locationOutfits?.[kind];
    if (dress && (person.outfits?.[dress.outfit] || dress.idleImage)) {
      return select(dress.outfit ?? null, dress.idleImage, void 0, kind);
    }
  }
  if (rule) return select(person.defaultOutfit);
  const outfit = look?.outfit ?? requested ?? person.chosenOutfit;
  return person.outfits?.[outfit] ? select(outfit, look?.idleImage, look?.expression) : select(person.defaultOutfit);
}
