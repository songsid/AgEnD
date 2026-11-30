// M-3941: a link held "invalid" never said why (M-3940's 33-name welcome looked like any bad frame). The side that ends the
// link now logs the stage, the frame type, the error class and a protocol error's code, and never the frame's payload.
import { afterEach, expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import * as protocol from "../src/hub/protocol.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { hubLinkFailure } from "../src/hub/socket.js";

const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });

type Line = { level: string; message: string; meta?: Record<string, unknown> };
const sink = () => { const lines: Line[] = []; return { lines, log: (level: "info" | "warn", message: string, meta?: Record<string, unknown>) => { lines.push({ level, message, meta }); } }; };
const offer = [...protocol.HUB_OPTIONAL_CAPABILITIES];   // no fleet-update-v1: no legacy retry in these runs

it("the Hub logs why its welcome could not be sent (the M-3940 shape)", async () => {
  const original = protocol.encodeServerFrame;
  vi.spyOn(protocol, "encodeServerFrame").mockImplementation(value => { if (value.type === "welcome") throw new HubProtocolError("invalid"); return original(value); });
  const server = sink();
  const r = await hubRig({ serverLog: server.log, clientCapabilities: offer }); rigs.push(r); await r.pair();
  await r.client().value.start().catch(() => {});
  await vi.waitFor(() => expect(server.lines.some(l => l.message === "Hub member link frame refused")).toBe(true));
  const line = server.lines.find(l => l.message === "Hub member link frame refused")!;
  expect(line.level).toBe("warn");
  expect(line.meta).toEqual({ fleetId: expect.any(String), stage: "receive", frame: "hello", error: "HubProtocolError", code: "invalid" });
  expect(JSON.stringify(line.meta)).not.toMatch(/memberBootId|capabilities|supportedVersions|welcome-caps/);
  expect(r.holds.map(h => h.code)).toContain("invalid");
});

it("the Hub logs a frame that does not parse, without a frame type", async () => {
  vi.spyOn(protocol, "parseMemberFrame").mockImplementation(() => { throw new HubProtocolError("invalid"); });
  const server = sink();
  const r = await hubRig({ serverLog: server.log, clientCapabilities: offer }); rigs.push(r); await r.pair();
  await r.client().value.start().catch(() => {});
  await vi.waitFor(() => expect(server.lines.find(l => l.message === "Hub member link frame refused")?.meta).toEqual({ fleetId: expect.any(String), stage: "parse", error: "HubProtocolError", code: "invalid" }));
});

it("the member logs a Hub frame it refuses", async () => {
  vi.spyOn(protocol, "parseServerFrame").mockImplementation(() => { throw new HubProtocolError("invalid"); });
  const client = sink();
  const r = await hubRig({ clientLog: client.log, clientCapabilities: offer }); rigs.push(r); await r.pair();
  await r.client().value.start().catch(() => {});
  await vi.waitFor(() => expect(client.lines.find(l => l.message === "Hub link frame refused")?.meta).toEqual({ stage: "parse", error: "HubProtocolError", code: "invalid" }));
});

it("another error gives its class only, never its message; an odd frame type or class name is left out", () => {
  const SENTINEL = "SYNTHETIC-QUESTION-TEXT-7f3a";
  expect(hubLinkFailure("receive", { type: "question", payload: { text: SENTINEL } }, new TypeError(`bad\n  ${SENTINEL}`))).toEqual({ stage: "receive", frame: "question", error: "TypeError" });
  expect(JSON.stringify(hubLinkFailure("receive", { type: "question" }, new Error(`could not answer: ${SENTINEL}`)))).not.toContain(SENTINEL);
  const odd = new Error("x"); Object.defineProperty(odd, "constructor", { value: { name: `Odd ${SENTINEL}` } }); odd.name = SENTINEL;
  expect(hubLinkFailure("receive", { type: "Not A Type!" }, odd)).toEqual({ stage: "receive", error: "Error" });
  expect(hubLinkFailure("parse", undefined, "thrown string")).toEqual({ stage: "parse", error: "string" });
});

// Prism (#4649): a handler's ordinary Error can quote the request it was handling. Neither side's log line may carry it.
const LEAK = "SYNTHETIC-QUESTION-TEXT-9c21";
it("an ordinary Error quoting request text does not reach the Hub's log", async () => {
  vi.spyOn(protocol, "parseMemberFrame").mockImplementation(() => { throw new Error(`question was: ${LEAK}`); });
  const server = sink(), client = sink();
  const r = await hubRig({ serverLog: server.log, clientLog: client.log, clientCapabilities: offer }); rigs.push(r); await r.pair();
  await r.client().value.start().catch(() => {});
  await vi.waitFor(() => expect(server.lines.find(l => l.message === "Hub member link frame refused")?.meta).toEqual({ fleetId: expect.any(String), stage: "parse", error: "Error" }));
  expect(JSON.stringify([...server.lines, ...client.lines])).not.toContain(LEAK);
});

it("an ordinary Error quoting request text does not reach the member's log", async () => {
  vi.spyOn(protocol, "parseServerFrame").mockImplementation(() => { throw new Error(`answer was: ${LEAK}`); });
  const server = sink(), client = sink();
  const r = await hubRig({ serverLog: server.log, clientLog: client.log, clientCapabilities: offer }); rigs.push(r); await r.pair();
  await r.client().value.start().catch(() => {});
  await vi.waitFor(() => expect(client.lines.find(l => l.message === "Hub link frame refused")?.meta).toEqual({ stage: "parse", error: "Error" }));
  expect(JSON.stringify([...server.lines, ...client.lines])).not.toContain(LEAK);
});
