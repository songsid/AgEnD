/** Local opt-in for an installed, nonroot Linux profile. Only the selected
 * HTTPS origin receives the one-use code. The target policy never leaves. */
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RUNTIME_CLAIM_PATH, RUNTIME_PAIR_PATH, runtimeClaimFingerprint } from "./runtime-protocol.js";
import { linuxAdapters, linuxMachineId } from "./linux-runtime-identity.js";
import { validInventory } from "./linux-runtime-inventory.js";
import { enrollLinuxAccount, type LinuxPolicy } from "./linux-runtime-readiness.js";
import { profileIssue } from "./linux-runtime-profile.js";
import { diagnoseLinux } from "./linux-runtime-host.js";
import { serviceCommand, type LinuxServiceEnv } from "./linux-runtime-service.js";

const refused = (): never => { throw Error("enrollment-failed"); };
const filename = "linux-enrollment.json";
const secret = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const path = (v: unknown): v is string => typeof v === "string" && isAbsolute(v) &&
  v !== "/" && v.length <= 4096 && !/[\x00-\x1f\x7f]/.test(v);
function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));
}

function origin(input: unknown) {
  if (typeof input !== "string" || input.length > 2048) return refused();
  const url = new URL(input);
  if (url.protocol !== "https:" || (url.origin !== input && url.origin + "/" !== input)) return refused();
  return url.origin;
}

interface Enrollment { folder: string; origin: string; credential: string; policy: LinuxPolicy }

function validatePolicy(policy: Omit<LinuxPolicy,"machineId">) {
  if (!Array.isArray(policy.accounts) || !policy.accounts.length ||
      !Array.isArray(policy.roots) || !validInventory({
        accounts: policy.accounts.map(({ backend, name, writable }) => ({ backend, name, writable, status: "unknown" })),
        roots: policy.roots.map(({ id, writable }) => ({ id, writable })),
      })) return refused();
}

function targetPolicy(home: string, dir: string, accounts: unknown, roots: unknown) {
  if (!Array.isArray(accounts) || !accounts.length || accounts.length > 16 ||
      !Array.isArray(roots) || roots.length > 16) return refused();
  const projects = roots.map(item => {
    if (!exact(item, ["id", "path", "writable"]) || typeof item.id !== "string" ||
        typeof item.writable !== "boolean" || !path(item.path) || realpathSync.native(item.path) !== item.path)
      return refused();
    const st = lstatSync(item.path);
    if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o022)) return refused();
    return { id: item.id, path: item.path, writable: item.writable };
  });
  const local = accounts.map(item => {
    if (!exact(item, ["backend", "name", "executable", "profile", "writable"])) return refused();
    const backend = linuxAdapters.find(id => id === item.backend);
    if (!backend || typeof item.name !== "string" || typeof item.writable !== "boolean" ||
        !path(item.executable) || !path(item.profile) || profileIssue(backend, item.profile, process.getuid!())) return refused();
    return enrollLinuxAccount({ backend, name: item.name, executable: item.executable,
      profile: item.profile, writable: item.writable }, dir);
  });
  return { home, accounts: local, roots: projects };
}

function privateFolder(dir: string) {
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid === 0 || st.uid !== process.getuid?.() ||
      (st.mode & 0o077) || realpathSync.native(dir) !== dir) return refused();
}

export const localEnrollment = {
  read(dir: string): Enrollment | undefined {
    const file = join(dir, filename);
    if (!lstatSync(file, { throwIfNoEntry: false })) return;
    privateFolder(dir);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 ||
          (st.mode & 0o077) || st.size > 256 * 1024) return refused();
      const data: Enrollment = JSON.parse(readFileSync(fd, "utf8"));
      if (!linuxMachineId(data.policy.machineId) || data.folder !== dir || !secret(data.credential) || origin(data.origin) !== data.origin ||
          !path(data.policy.home) || dir !== join(data.policy.home, ".agend-linux-runtime", dir.split("/").at(-1)!))
        return refused();
      validatePolicy(data.policy);
      return data;
    } finally { closeSync(fd); }
  },
  disconnect(dir: string) {
    const file = join(dir, filename);
    if (!lstatSync(file, { throwIfNoEntry: false })) return;
    privateFolder(dir);
    unlinkSync(file);
  },
};

async function post(url: URL, body: object) {
  const data = JSON.stringify(body);
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = request(url, { method: "POST", agent: false, rejectUnauthorized: true,
      signal: AbortSignal.timeout(10_000), headers: { "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data) } }, resolve);
    req.on("error", reject);
    req.end(data);
  });
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > 4096) return refused();
    chunks.push(chunk);
  }
  return { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
}

export async function enrollTarget(env: LinuxServiceEnv, profile: string, input: unknown,
  notify: (pending: { status: "pending"; fingerprint: string; expiresAt: number }) => void,
  send = post) {
  const check = diagnoseLinux(env.host, env.bundle.length);
  if (!check.ok || !env.host.uid || env.host.uid !== process.getuid?.() || !/^[a-f0-9]{32}$/.test(profile) ||
      !exact(input, ["origin","code","name","accounts","roots","acceptExecution"]) ||
      input.acceptExecution !== true || typeof input.name !== "string" || !input.name.trim() ||
      input.name.length > 100 || /[\x00-\x1f\x7f]/.test(input.name) ||
      typeof input.code !== "string" || !/^[a-f0-9]{4}(-[a-f0-9]{4}){2}$/i.test(input.code)) return refused();
  const base = origin(input.origin);
  const folder = join(env.home, ".agend-linux-runtime", profile);
  const inactive = async () => {
    const state = await serviceCommand(env, "status", profile);
    const unit = "agend-linux-" + profile + ".service";
    if (!("active" in state) || state.active !== false ||
        env.manage("show", "--property=ActiveState", "--value", unit) !== "inactive" ||
        env.manage("show", "--property=UnitFileState", "--value", unit) !== "disabled" ||
        lstatSync(join(folder, filename), { throwIfNoEntry:false }))
      return refused();
  };
  await inactive();
  privateFolder(folder);
  const lock = folder + ".lock";
  mkdirSync(lock, { mode: 0o700 });
  try {
    await inactive();
    const local = targetPolicy(env.home, folder, input.accounts, input.roots);
    validatePolicy(local);
    const pair = await send(new URL(RUNTIME_PAIR_PATH, base),
      { platform: "linux", environment: check.environment, code: input.code, name: input.name });
    if (pair.status !== 201 || !exact(pair.body, ["machineId","claimSecret","status","expiresAt"])) return refused();
    const { machineId, claimSecret, expiresAt, status } = pair.body;
    if (status !== "pending" || !linuxMachineId(machineId) || typeof claimSecret !== "string" || !secret(claimSecret) ||
        typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return refused();
    const policy = { ...local, machineId };
    notify({ status: "pending", fingerprint: runtimeClaimFingerprint(claimSecret), expiresAt });
    for (let attempt = 0; attempt < 300 && Date.now() < expiresAt; attempt++) {
      const result = await send(new URL(RUNTIME_CLAIM_PATH, base), { platform:"linux", machineId, claimSecret });
      if (result.status === 202 && exact(result.body, ["status"]) && result.body.status === "pending") {
        await delay(2000);
        continue;
      }
      if (result.status !== 200 || !exact(result.body, ["status","machineId","credential"]) ||
          result.body.status !== "approved" || result.body.machineId !== machineId || Date.now() >= expiresAt ||
          !secret(result.body.credential)) return refused();
      await inactive();
      const file = join(folder, filename);
      const fd = openSync(file, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ folder, origin:base, policy, credential:result.body.credential }));
        fsyncSync(fd);
      } catch (error) { unlinkSync(file); throw error; }
      finally { closeSync(fd); }
      return { ok:true, paired:true, enabled:false };
    }
    return refused();
  } finally { rmdirSync(lock); }
}
