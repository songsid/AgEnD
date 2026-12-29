/** M-5838 (#6110): one-time codes: single use, five tries, ten minutes, limits, and nothing that tells accounts apart. */
import { expect, it } from "vitest";
import { BoundedUses, DEVICE_CODE, DeviceCodes } from "../src/hub/device-gate/codes.js";

const A = "https://hub.example.org", B = "https://b.example.org", MIN = 60_000, HOUR = 60 * MIN;
const anna = { realm: "corp", objectId: "11111111-1111-4111-8111-111111111111" }, ben = { ...anna, objectId: "22222222-2222-4222-8222-222222222222" };
function world() {
  const clock = { now: 1_000_000 }, codes = new DeviceCodes(() => clock.now);
  let n = 0;
  const ask = (login = "anna", network = `n${n++}`, previous?: string) => codes.request({ origin: A, login, network, previous });
  const got = (...args: Parameters<typeof ask>) => { const r = ask(...args); if (!r.ok) throw Error("refused"); return r; };
  const other = (code: string) => code === "000000" ? "000001" : "000000";
  return { clock, codes, ask, got, other };
}

it("admits the right code once, only for the browser and address that asked", () => {
  const { codes, got } = world(), r = got();
  expect(r.code).toMatch(/^\d{6}$/);
  expect(codes.belongsTo(r.ticket, anna, "anna")).toEqual({ ok: true, last: false });
  expect(codes.check(r.ticket, B, r.code)).toEqual({ state: "ended" });
  expect(codes.check(null, A, r.code)).toEqual({ state: "ended" });
  expect(codes.check(got("ben").ticket, A, r.code)).toEqual({ state: "wrong" });
  expect(codes.check(r.ticket, A, ` ${r.code.slice(0, 3)} ${r.code.slice(3)} `)).toEqual({ state: "ok", person: anna, login: "anna" });
  expect(codes.check(r.ticket, A, r.code)).toEqual({ state: "ended" });
});
it("answers an unknown account the same through all five tries, and never admits its code", () => {
  const states = (known: boolean) => {
    const { codes, got, other } = world(), r = got();
    if (known) codes.belongsTo(r.ticket, anna, "anna");
    return Array.from({ length: 7 }, () => codes.check(r.ticket, A, other(r.code)).state);
  };
  expect(states(true)).toEqual(["wrong", "wrong", "wrong", "wrong", "ended", "ended", "ended"]);
  expect(states(false)).toEqual(states(true));
  const { codes, got } = world(), r = got("nobody");
  expect(codes.check(r.ticket, A, r.code)).toEqual({ state: "wrong" });
});
it("admits the right code on the fifth try, and nothing after five wrong ones", () => {
  for (const wrong of [4, 5]) {
    const { codes, got, other } = world(), r = got(); codes.belongsTo(r.ticket, anna, "anna");
    for (let i = 0; i < wrong; i++) codes.check(r.ticket, A, other(r.code));
    expect(codes.check(r.ticket, A, r.code).state).toBe(wrong === 4 ? "ok" : "ended");
  }
});
it("ends a code after ten minutes, and when the same browser asks again", () => {
  const { clock, codes, got } = world(), r = got(), late = got("ben"); codes.belongsTo(r.ticket, anna, "anna");
  clock.now += 10 * MIN - 1; expect(codes.check(late.ticket, A, "x").state).toBe("wrong");
  clock.now += 1; expect(codes.check(r.ticket, A, r.code).state).toBe("ended");
  const first = got(); codes.belongsTo(first.ticket, anna, "anna");
  const second = got("anna", "same", first.ticket);
  expect(codes.check(first.ticket, A, first.code).state).toBe("ended");
  expect(codes.belongsTo(first.ticket, anna, "anna").ok).toBe(false);
  expect(codes.check(second.ticket, A, "x").state).toBe("wrong");
});
it("limits codes by typed name, by network, and by the person behind several names", () => {
  const w = world();
  for (let i = 0; i < 5; i++) expect(w.ask("Anna ", "home").ok).toBe(true);
  expect(w.ask("anna", "home").ok).toBe(false);
  for (let i = 0; i < 15; i++) expect(w.ask("anna").ok).toBe(true);
  expect(w.ask("anna").ok).toBe(false);
  w.clock.now += 24 * HOUR; expect(w.ask("anna", "home").ok).toBe(true);
  const n = world();
  for (let i = 0; i < 20; i++) expect(n.ask(`p${i}`, "cafe").ok).toBe(true);
  expect(n.ask("p20", "cafe").ok).toBe(false);
  n.clock.now += HOUR; expect(n.ask("p20", "cafe").ok).toBe(true);
  const p = world(), names = ["anna", "anna@example.com"];
  for (let i = 0; i < 20; i++) expect(p.codes.belongsTo(p.got(names[i % 2]).ticket, anna, "anna")).toEqual({ ok: true, last: i === 19 });
  const over = p.got("ANNA@corp.example.com");
  expect(p.codes.belongsTo(over.ticket, anna, "anna").ok).toBe(false);
  expect(p.codes.check(over.ticket, A, over.code).state).toBe("wrong");
  expect(p.codes.belongsTo(p.got("ben").ticket, ben, "ben").ok).toBe(true);
});
it("keeps every table within its size, answers as for any limit, and recovers", () => {
  const w = world();
  for (let i = 0; i < DEVICE_CODE.pending; i++) w.got(`u${i}`);
  expect(w.ask("anna")).toEqual({ ok: false }); expect(w.codes.size).toBe(DEVICE_CODE.pending);
  w.clock.now += 10 * MIN; expect(w.ask("anna").ok).toBe(true); expect(w.codes.size).toBe(1);
  const uses = new BoundedUses(2, 100, 3);
  for (const key of ["a", "b", "c"]) { expect(uses.allows(key, 0)).toBe(true); uses.add(key, 0); }
  expect(uses.allows("a", 50)).toBe(true); uses.add("a", 50); expect(uses.allows("a", 60)).toBe(false);
  expect(uses.allows("d", 60)).toBe(true); uses.add("d", 60); expect(uses.size).toBe(3); expect(uses.allows("a", 60)).toBe(false);   // "b", used longest ago, made room
  uses.add("e", 100); expect(uses.size).toBe(3); uses.add("f", 160); expect(uses.size).toBe(2);
});
it("a flood of new names from new networks doesn't lock a new person out, and the administrator is told", () => {
  const w = world(); w.got("early", "home"); expect(w.codes.fullAt).toBeNull();
  for (let i = 0; i < DEVICE_CODE.keys; i++) { w.clock.now += 301; if (!w.ask(`flood${i}`).ok) throw Error(`refused at ${i}`); }
  expect(w.codes.fullAt).toBe(w.clock.now); expect(w.ask("newcomer").ok).toBe(true); expect(w.ask("early", "home").ok).toBe(true);
  // What one person gets by email is still limited by their own counter, whatever the typed-name counters forgot.
  for (let i = 0; i < 20; i++) { w.clock.now += 61_000; expect(w.codes.belongsTo(w.got("anna").ticket, anna, "anna").ok).toBe(true); w.clock.now += 1; }
  w.clock.now += 24 * HOUR; expect(w.codes.fullAt).toBeNull();
});
