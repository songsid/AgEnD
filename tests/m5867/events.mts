/** M-5867 scratch: made-up events in the shape the recorder takes. */
import { createHash } from "node:crypto";
let seed = 5867; const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
export const hex = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32), uuid = (text: string) => { const h = hex(text); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`; };
export const people = Array.from({ length: 1_000 }, (_, i) => hex(`person ${i}`)), rooms = Array.from({ length: 200 }, (_, i) => uuid(`room ${i}`));
export const fleets = Array.from({ length: 50 }, (_, i) => uuid(`fleet ${i}`)), generation = uuid("generation");
let sequence = 0; export const reached = () => sequence;
export const event = (clock: number) => { const r = random(), who = people[Math.floor(random() ** 2 * people.length)]!, base = { sequence: ++sequence, at: clock - Math.floor(random() * 900), result: "completed", reason: null, actorKind: "person", actor: who, targetKind: null, target: null, room: null, fleet: null, operation: hex(`op ${sequence}`), flow: null, affected: 1, last: null, network: null };
  return r < 0.75 ? { ...base, class: "activity", action: "room.message", room: rooms[Math.floor(random() * rooms.length)], flow: hex(`flow ${sequence}`) } : r < 0.85 ? { ...base, class: "access", action: "session.signed-in" }
    : r < 0.95 ? { ...base, class: "admin", action: "grant.created", targetKind: "person", target: people[Math.floor(random() * people.length)], fleet: fleets[Math.floor(random() * fleets.length)] } : { ...base, class: "admin", action: "room.creators" }; };
export function batch(n: number, clock: number, whole: number | null = null, size = 128) { const from = sequence, events = Array.from({ length: size }, () => event(clock)); return { t: "batch", n, source: "chain", whole, generation, fresh: from === 0, from, to: sequence, mark: null, events, addresses: [], gaps: [] }; }
