/** Fleet side of Linux manual pairing. Only completed pairings survive restart.
 * No Windows machine records, CLI requests or agent input pass through here. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { WebSocket } from "ws";
import { LinuxDispatch } from "./linux-runtime-dispatch.js";
import { LinuxToolChannel, type LinuxToolGrant, type LinuxToolScope } from "./linux-runtime-tools.js";
import { LinuxMachineStore, type StoredLinuxMachine } from "./linux-runtime-store.js";
import { validInventory, type LinuxInventory } from "./linux-runtime-inventory.js";
import { validLinuxHello, type LinuxMachine } from "./linux-runtime.js";
import { runtimeFingerprintFromHash, RUNTIME_PROTOCOL_VERSION } from "./runtime-protocol.js";

const ttl = 10 * 60_000;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const matches = (value: string, hash: string) => timingSafeEqual(Buffer.from(digest(value), "hex"), Buffer.from(hash, "hex"));
const token = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const refused = () => Error("Invalid Linux runtime operation");
function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
interface Request {
  machine: LinuxMachine;
  expiresAt: number;
  claimHash: string;
  approved: boolean;
}
interface Session {
  socket: WebSocket;
  alive: boolean;
  inventory?: LinuxInventory;
  tools?: LinuxToolChannel;
  turns?: ReturnType<LinuxDispatch["attach"]>;
  timer: NodeJS.Timeout;
}

export class LinuxPairings {
  private readonly store: LinuxMachineStore;
  private records: StoredLinuxMachine[];
  private readonly codes = new Map<string, { hash: string; expiresAt: number }>();
  private readonly pending = new Map<string, Request>();
  private readonly sessions = new Map<string, Session>();
  private readonly handshakes = new Map<string, Session>();
  private closed = false;

  readonly dispatch?: LinuxDispatch;

  constructor(home: string, private readonly now: () => number = Date.now, dispatch?: true, private readonly nonrootOnly = false) {
    this.store = new LinuxMachineStore(home);
    this.records = this.store.read();
    if (dispatch === true) this.dispatch = new LinuxDispatch(home);
  }

  private prune() {
    if (this.closed) throw refused();
    const now = this.now();
    for (const [id, row] of this.codes) if (row.expiresAt <= now) this.codes.delete(id);
    for (const [id, row] of this.pending) if (row.expiresAt <= now) this.pending.delete(id);
  }

  /** For a future authenticated dashboard call, never the public HTTP listener. */
  issue() {
    this.prune();
    if (this.codes.size >= 16) throw refused();
    const code = randomBytes(6).toString("hex").toUpperCase();
    const pairingId = randomUUID(), expiresAt = this.now() + ttl;
    this.codes.set(pairingId, { hash: digest(code), expiresAt });
    return { code: code.match(/.{4}/g)!.join("-"), pairingId, expiresAt };
  }

  list() {
    this.prune();
    return [
      ...this.records.map(({ credentialHash: _, ...machine }) => ({ ...machine, online: this.sessions.has(machine.id) })),
      ...Array.from(this.pending.values(), row => ({
        ...row.machine, online: false, fingerprint: runtimeFingerprintFromHash(row.claimHash), expiresAt: row.expiresAt,
        approved: row.approved,
      })),
    ];
  }

  private code(value: unknown) {
    if (typeof value !== "string" || value.length > 14) return;
    const clean = value.toUpperCase().replaceAll("-", "");
    return [...this.codes].find(([, row]) => matches(clean, row.hash));
  }

  pair(input: unknown) {
    this.prune();
    if (!fields(input, ["platform", "name", "environment", "code"]) || input.platform !== "linux" ||
        (input.environment !== "native" && input.environment !== "wsl2") ||
        typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 || /[\x00-\x1f\x7f]/.test(input.name)) throw refused();
    const code = this.code(input.code);
    if (!code || this.pending.size >= 16 || this.records.length + this.pending.size >= 256 ||
        this.records.filter(row => row.status !== "revoked").length + this.pending.size >= 64) throw refused();
    const machineId = randomUUID(), claimSecret = randomBytes(32).toString("hex");
    const expiresAt = code[1].expiresAt;
    this.codes.delete(code[0]);
    this.pending.set(machineId, {
      machine: { id: machineId, platform: "linux", name: input.name.trim(), environment: input.environment, generation: 0, status: "pending" },
      approved: false, claimHash: digest(claimSecret), expiresAt,
    });
    return { machineId, claimSecret, status: "pending", expiresAt };
  }

  approve(id: string, fingerprint: unknown) {
    this.prune();
    const row = this.pending.get(id);
    if (!row || row.approved || fingerprint !== runtimeFingerprintFromHash(row.claimHash)) throw refused();
    row.approved = true;
  }

  private request(id: unknown, claim: unknown) {
    const row = typeof id === "string" && this.pending.get(id);
    return row && row.expiresAt > this.now() && token(claim) && matches(claim, row.claimHash) ? row : undefined;
  }

  claim(input: unknown) {
    this.prune();
    if (!fields(input, ["platform", "machineId", "claimSecret"]) || input.platform !== "linux") throw refused();
    const row = this.request(input.machineId, input.claimSecret);
    if (!row) throw refused();
    if (!row.approved) return { status: "pending" as const };
    const credential = randomBytes(32).toString("hex");
    this.commit({ ...row.machine, generation: 1, status: "approved", credentialHash: digest(credential) });
    this.pending.delete(row.machine.id);
    return { machineId: row.machine.id, credential, status: "approved" as const };
  }

  private commit(next: StoredLinuxMachine) {
    const records = this.records.filter(record => record.id !== next.id);
    records.push(next);
    this.store.write(records);
    this.records = records;
  }

  private owner(auth: unknown) {
    if (this.closed || typeof auth !== "string" || !/^Bearer linux\.[a-f0-9]{64}$/.test(auth)) return;
    return this.records.find(row => row.status === "approved" && row.credentialHash && matches(auth.slice("Bearer linux.".length), row.credentialHash));
  }

  /** Successful requests have independent buckets behind a shared proxy. */
  rateKey(action: "pair" | "claim" | "rotate", input: Record<string, unknown>, auth: unknown) {
    this.prune();
    const id = action === "pair" ? this.code(input.code)?.[0] : action === "claim"
      ? this.request(input.machineId, input.claimSecret)?.machine.id : this.owner(auth)?.id;
    return id && action + ":linux:" + id;
  }

  rotate(auth: unknown, input: unknown) {
    const row = this.owner(auth);
    if (!row) return;
    if (!fields(input, ["platform", "machineId", "credential"]) || input.platform !== "linux" ||
        input.machineId !== row.id || !token(input.credential)) throw refused();
    const credentialHash = digest(input.credential);
    if (credentialHash !== row.credentialHash) {
      if (this.records.some(other => other.credentialHash === credentialHash)) throw refused();
      this.commit({ ...row, generation: row.generation + 1, credentialHash });
      this.drop(row.id, 1012);
    }
    return { machineId: row.id, status: "rotated" };
  }

  revoke(id: string) {
    this.prune();
    if (this.pending.delete(id)) return;
    const row = this.records.find(record => record.id === id);
    if (!row) throw refused();
    if (row.status === "revoked") return;
    const { credentialHash: _, ...machine } = row;
    this.commit({ ...machine, status: "revoked", generation: machine.generation + 1 });
    this.drop(id, 1008);
  }

  private remove(map: Map<string, Session>, id: string, code: number) {
    const session = map.get(id);
    if (!session) return;
    map.delete(id);
    clearTimeout(session.timer);
    session.turns?.detach();
    session.tools?.close();
    session.socket.close(code);
  }

  private drop(id: string, code: number) {
    this.remove(this.handshakes, id, code);
    this.remove(this.sessions, id, code);
  }

  /** Bind the upgrade to this exact record. A rotation or revocation between
   * HTTP authentication and upgrade invalidates the callback. */
  accept(auth: unknown) {
    const row = this.owner(auth);
    if (!row) return;
    return (socket: WebSocket) => {
      socket.on("error", () => { /* close cleans up */ });
      if (this.closed || !this.records.includes(row)) { socket.close(1008); return; }
      const id = row.id;
      // A malformed or stalled replacement must not displace a working connection.
      this.remove(this.handshakes, id, 1008);
      const timer = setTimeout(() => {
        if (this.handshakes.get(id) === session) this.remove(this.handshakes, id, 1008);
      }, 10_000);
      timer.unref();
      const session: Session = { socket, timer, alive: true };
      this.handshakes.set(id, session);
      socket.on("close", () => {
        session.turns?.detach();
        session.tools?.close();
        clearTimeout(timer);
        if (this.handshakes.get(id) === session) this.handshakes.delete(id);
        if (this.sessions.get(id) === session) this.sessions.delete(id);
      });
      socket.on("pong", () => { session.alive = true; });
      socket.on("message", (data, binary) => {
        if (this.sessions.get(id) === session) {
          try {
            if (binary || !Buffer.isBuffer(data) || data.length > 8192) throw refused();
            const frame = JSON.parse(data.toString());
            if (session.turns && typeof frame?.type === "string" && frame.type.startsWith("turn.")) {
              session.turns.receive(frame);
              return;
            }
            if (session.tools && frame?.type === "tool.call") {
              void session.tools.receive(frame).catch(() => {
                if (this.sessions.get(id) === session) this.remove(this.sessions, id, 1011);
              });
              return;
            }
            if (fields(frame, ["v", "type", "inventory"]) && frame.v === RUNTIME_PROTOCOL_VERSION &&
                frame.type === "inventory" && validInventory(frame.inventory)) {
              session.inventory = frame.inventory;
              return;
            }
          } catch { /* malformed updates end this session */ }
          this.remove(this.sessions, id, 1008);
          return;
        }
        if (this.handshakes.get(id) !== session || socket.readyState !== socket.OPEN) return;
        try {
          if (binary || !Buffer.isBuffer(data) || data.length > 8192) throw refused();
          const frame = JSON.parse(data.toString());
          if (!validLinuxHello(frame) || (this.nonrootOnly && frame.root === true) || frame.environment !== row.environment || frame.machineId !== id) throw refused();
          const generation = row.generation + 1;
          // Last reported effective identity, never a source of permission.
          const { root: _previousRoot, ...machine } = row;
          this.commit({ ...machine, generation, ...(frame.root === true ? { root: true as const } : {}) });
          clearTimeout(timer);
          this.handshakes.delete(id);
          this.remove(this.sessions, id, 1008);
          this.sessions.set(id, session);
          const current = () => !this.closed && this.sessions.get(id) === session && socket.readyState === socket.OPEN;
          const send = (json: string) => {
            if (!current() || socket.bufferedAmount > 1024 * 1024) throw refused();
            socket.send(json);
          };
          if (frame.runtimeInfo.capabilities.includes("linux-tools"))
            session.tools = new LinuxToolChannel(id, generation, current, send);
          socket.send(JSON.stringify({ v: RUNTIME_PROTOCOL_VERSION, type: "welcome", machineId: id, generation }));
          if (this.dispatch && frame.runtimeInfo.capabilities.includes("linux-turns"))
            session.turns = this.dispatch.attach(id, { generation, current, send,
              terminal: frame.runtimeInfo.capabilities.includes("linux-terminal"),
              readiness: frame.runtimeInfo.capabilities.includes("linux-check"),
              inventory: () => session.inventory, tools: session.tools });
        } catch {
          if (this.handshakes.get(id) === session) this.remove(this.handshakes, id, 1008);
          if (this.sessions.get(id) === session) this.remove(this.sessions, id, 1008);
        }
      });
    };
  }

  /** Fleet-only grant. A peer cannot open a scope by sending a tool frame. */
  bindTools(scope: LinuxToolScope, grant: LinuxToolGrant) {
    const tools = this.sessions.get(scope.machineId)?.tools;
    if (!tools) throw refused();
    return tools.bind(scope, grant);
  }

  /** A disconnected machine never advertises cached readiness. */
  inventory(id: string) {
    const session = this.sessions.get(id);
    if (session?.inventory && session.socket.readyState === session.socket.OPEN)
      return structuredClone(session.inventory);
    return undefined;
  }

  heartbeat() {
    if (this.closed) return;
    this.prune();
    for (const session of this.sessions.values()) {
      if (!session.alive) session.socket.terminate();
      else { session.alive = false; session.socket.ping(); }
    }
  }

  close() {
    this.closed = true;
    this.dispatch?.close();
    for (const { timer, socket, tools } of [...this.handshakes.values(), ...this.sessions.values()]) {
      clearTimeout(timer);
      tools?.close();
      socket.terminate();
    }
    this.handshakes.clear();
    this.sessions.clear();
    this.codes.clear();
    this.pending.clear();
  }
}
