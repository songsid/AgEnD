// Game scene runtime: location placement.
export const positionPriority = Object.freeze({ forced: 0, movement: 1, schedule: 2, routine: 3, visit: 4, home: 5 });
function seededOrder(day, period, id) {
  let rank = 2166136261;
  for (const char of `${day}/${period}/${id}`) rank = Math.imul(rank ^ char.codePointAt(0), 16777619);
  rank = Math.imul(rank ^ rank >>> 16, 2146121005);
  rank = Math.imul(rank ^ rank >>> 15, 2221713035);
  return (rank ^ rank >>> 16) >>> 0;
}
export function weightedRoutineLocations(routine, characterId, day, period) {
  const choices = routine?.periods[period] ?? [];
  const together = routine?.group && seededOrder(day, period, `routine/member/${characterId}`) / 4294967296 < 0.75;
  const seed = together ? `routine/group/${routine.group}` : `routine/character/${characterId}`;
  return choices.map(({ locationId, weight }) => ({
    locationId,
    score: -Math.log((seededOrder(day, period, `${seed}/${locationId}`) + 1) / 4294967297) / weight
  })).sort((a, b) => a.score - b.score || a.locationId.localeCompare(b.locationId)).map(({ locationId }) => locationId);
}
export function scheduledVisit(ruleId, rule, characterId, school, day, period) {
  const preferred = rule.destinations.filter((site) => site.school && site.school === school);
  const preferredChance = preferred.length ? rule.preferredChancePercent / 100 : 0;
  const seed = `${characterId}/${ruleId}`;
  const roll = seededOrder(day, period, `${seed}/attendance`) / 4294967296;
  if (roll >= preferredChance + rule.openChancePercent / 100) return null;
  const destinations = roll < preferredChance ? preferred : rule.destinations.filter((site) => !site.school);
  if (!destinations.length) return null;
  const choice = seededOrder(day, period, `${seed}/destination`) % destinations.length;
  return destinations[choice].locationId;
}
export function allocateLocationPlaces(rows, capacity, day, period, reserved = /* @__PURE__ */ new Map()) {
  const placed = /* @__PURE__ */ new Map();
  const attendance = /* @__PURE__ */ new Map();
  const kept = /* @__PURE__ */ new Map();
  const requests = rows.flatMap(({ id, choices }) => {
    const seen = /* @__PURE__ */ new Set();
    const rank = seededOrder(day, period, id);
    return choices.flatMap(({ where, priority }) => {
      if (!capacity.has(where) || seen.has(where)) return [];
      seen.add(where);
      return [{ id, where, priority, rank, index: seen.size }];
    });
  });
  requests.sort((a, b) => a.priority - b.priority || a.rank - b.rank || a.id.localeCompare(b.id) || a.index - b.index);
  for (const { id, where } of requests) {
    if (placed.has(id)) continue;
    const people = attendance.get(where) ?? [];
    if (people.length >= capacity.get(where)) continue;
    const spots = reserved.get(where) ?? [];
    const taken = kept.get(where) ?? /* @__PURE__ */ new Set();
    const own = spots.findIndex((allowed, index) => !taken.has(index) && allowed.includes(id));
    if (own >= 0) {
      taken.add(own);
      kept.set(where, taken);
    } else if (people.length - taken.size >= capacity.get(where) - spots.length) continue;
    people.push(id);
    attendance.set(where, people);
    placed.set(id, where);
  }
  return { placed, attendance };
}
export function canReserveLocation(holds, people, locationId, capacity) {
  for (const id of people) {
    if (holds.has(id) && holds.get(id) !== locationId) return false;
  }
  const atLocation = [...holds].filter(([, where]) => where === locationId).map(([id]) => id);
  return (/* @__PURE__ */ new Set([...atLocation, ...people])).size <= capacity;
}
