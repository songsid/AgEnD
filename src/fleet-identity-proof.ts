/**
 * The proof with which a running fleet shows who it is (M-5204, S-444).
 *
 * Who asks: a program on the same computer that can read the fleet's own folder, such as the desktop app. It wants to
 * know that what answers on the fleet's address is the process that holds this folder's lock, before it sends that
 * address a sign-in or asks AgEnD to stop "the fleet". A process id proves nothing (ids are reused), and a look at
 * who owns the listening socket works on Linux only.
 *
 * How: the asker sends a random challenge. The fleet answers with an HMAC, keyed with its web token, over a fixed
 * purpose, the port the request really arrived on, the challenge, and its own lock nonce and process id. The asker
 * reads the token, the nonce and the id from the folder's files, calculates the same, and compares.
 *
 * - Only a process that knows the web token can answer, and the token never travels.
 * - The answer fits one lock record and one process: a fleet started later has another nonce.
 * - It fits one port: an answer fetched from a fleet that listens elsewhere (a relay) does not verify.
 * - It fits one challenge: an old answer cannot be replayed.
 *
 * This file imports nothing of AgEnD, so that the asker can use the same calculation without the rest.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Where the fleet answers. Under /auth/: reachable before the fleet has finished starting, and without a session. */
export const FLEET_IDENTITY_PATH = "/auth/fleet-identity";

/** Part of every message that is signed: the web token is a key for other things too, and they must never be confused. */
export const FLEET_IDENTITY_PURPOSE = "AgEnD fleet identity proof v1";

/** What the proof binds together. */
export interface FleetIdentityFacts {
  /** The TCP port the challenge was answered on: the fleet's side of that connection, as the system reports it. */
  port: number;
  /** The asker's random challenge. */
  challenge: string;
  /** The nonce of the fleet's own `fleet.lock` record. */
  nonce: string;
  /** The process id in that record: the fleet's own. */
  pid: number;
}

/** A challenge is 32 to 128 lower-case hex digits, an even number of them: 128 to 512 random bits. */
export function isFleetIdentityChallenge(value: unknown): value is string {
  return typeof value === "string" && /^(?:[0-9a-f]{2}){16,64}$/.test(value);
}

/** A new challenge: 256 random bits. */
export function newFleetIdentityChallenge(): string {
  return randomBytes(32).toString("hex");
}

function factsAreSound(facts: FleetIdentityFacts): boolean {
  return Number.isInteger(facts.port) && facts.port >= 1 && facts.port <= 65535
    && isFleetIdentityChallenge(facts.challenge)
    && typeof facts.nonce === "string" && facts.nonce.length >= 1 && facts.nonce.length <= 256
    && Number.isSafeInteger(facts.pid) && facts.pid > 1;
}

/**
 * The signed message: each part with its length before it (four bytes, big-endian), so that no two different sets of
 * parts give the same bytes.
 */
function message(facts: FleetIdentityFacts): Buffer {
  const parts = [FLEET_IDENTITY_PURPOSE, String(facts.port), facts.challenge, facts.nonce, String(facts.pid)].map(part => Buffer.from(part, "utf8"));
  return Buffer.concat(parts.flatMap(part => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    return [length, part];
  }));
}

/** The proof, as 64 lower-case hex digits. Throws when a fact is not what it must be: nothing is signed for nonsense. */
export function fleetIdentityProof(webToken: string, facts: FleetIdentityFacts): string {
  if (typeof webToken !== "string" || webToken.length === 0) throw new TypeError("a fleet identity proof needs the web token");
  if (!factsAreSound(facts)) throw new TypeError("a fleet identity proof needs a port, a challenge, a lock nonce and a process id");
  return createHmac("sha256", webToken).update(message(facts)).digest("hex");
}

/**
 * Whether `proof` is the proof for these facts. Compared in constant time; anything that is not 64 hex digits, and
 * any fact or token that is not sound, is simply "no".
 */
export function verifyFleetIdentityProof(webToken: string, facts: FleetIdentityFacts, proof: unknown): boolean {
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) return false;
  let expected: string;
  try {
    expected = fleetIdentityProof(webToken, facts);
  } catch {
    return false;
  }
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(proof, "hex"));
}
