import { Agent as HttpsAgent } from "node:https";
import { connect as tlsConnect } from "node:tls";
import { generateKeyPairSync, randomUUID, X509Certificate, createPublicKey, createPrivateKey } from "node:crypto";
import { execFile } from "../child-process.js";
import { promisify } from "node:util";
import { isIP } from "node:net";
import { existsSync, mkdirSync, openSync, writeFileSync, closeSync, fsyncSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ensurePrivateDirectory, privatePath, readPrivateFile } from "./private-files.js";
import { hash, uuid, validated, parseStrictJson } from "./validation.js";
import { issuerKeyId, sha256 } from "./identity.js";
export interface HubProvisionedIdentity { hubId: string; spkiSha256: string; issuerKeyId: string; issuerPublicKey: string }
const identityFields = { hubId: uuid, memberOrigin: z.string(), spkiSha256: hash, issuerKeyId: hash, issuerPublicKey: z.string().max(2048) };
const identitySchema = z.discriminatedUnion("v", [
  z.strictObject({ v: z.literal(1), ...identityFields }),
  z.strictObject({ v: z.literal(2), ...identityFields, certificateFile: z.string().regex(/^hub\/member-address\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/cert\.pem$/) }),
]);
export type HubIdentityMetadata = z.infer<typeof identitySchema>;
export function parseHubIdentityMetadata(raw: unknown): HubIdentityMetadata {
  const value = validated(identitySchema, raw);
  if (hubOrigin(value.memberOrigin) !== value.memberOrigin) throw Error("Hub identity differs");
  return value;
}
export function hubOrigin(input: string, protocol: "https:" | "wss:" = "https:"): string {
  const u = new URL(input);
  if (u.protocol !== protocol || u.username || u.password || u.pathname !== "/" || u.search || u.hash || u.origin === "null" || u.hostname.endsWith(".")) throw Error("Invalid Hub origin");
  return u.origin;
}
function host(origin: string): string { return new URL(hubOrigin(origin)).hostname.replace(/^\[|\]$/g, ""); }
function privateWrite(path: string, value: string): void {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, value, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
}
export function verifyHubCertificate(pem: string | Buffer, origin: string, pin: string | undefined, now = Date.now()): X509Certificate {
  const cert = new X509Certificate(pem);
  if (now < Date.parse(cert.validFrom) || now >= Date.parse(cert.validTo)) throw Error("Hub TLS identity differs");
  return verifyHubCertificateBinding(pem, origin, pin);
}
/** Persisted certificate evidence may expire; only its key/address binding is retained as the trust anchor. */
export function verifyHubCertificateBinding(pem: string | Buffer, origin: string, pin: string | undefined): X509Certificate {
  const cert = new X509Certificate(pem), name = host(origin), digest = sha256(cert.publicKey.export({ type: "spki", format: "der" }));
  if (!(isIP(name) ? cert.checkIP(name) : cert.checkHost(name, { subject: "never", wildcards: false }))
    || pin !== undefined && digest !== validated(hash, pin)) throw Error("Hub TLS identity differs");
  return cert;
}
/** Fixed executable and argv; no caller-selected command, shell, trust-store edit or overwrite. */
export async function provisionHubIdentity(input: { home: string; memberOrigin: string }): Promise<HubProvisionedIdentity> {
  const origin = hubOrigin(input.memberOrigin), name = host(origin);
  const ip = isIP(name);
  // Restrict the SAN value to characters that cannot change the req config or add another SAN.
  if (!ip && !/^[a-z0-9_.-]+$/i.test(name)) throw Error("Invalid Hub origin");
  ensurePrivateDirectory(input.home, "hub");
  const keys = join(input.home, "hub/keys");
  if (existsSync(keys)) throw Error("Hub identity already exists");
  mkdirSync(keys, { mode: 0o700 }); privatePath(input.home, "hub/keys", true);
  const tls = generateKeyPairSync("ec", { namedCurve: "prime256v1" }), issuer = generateKeyPairSync("ed25519");
  privateWrite(join(keys, "tls-key.pem"), tls.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  privateWrite(join(keys, "issuer-key.pem"), issuer.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  const issuerPublicKey = issuer.publicKey.export({ type: "spki", format: "pem" }).toString();
  privateWrite(join(keys, "issuer-public.pem"), issuerPublicKey);
  // openssl writes only inside our new private directory; no key bytes are command-line arguments or logs.
  const certFile = join(keys, "tls-cert.pem");
  privateWrite(certFile, "");
  // The system LibreSSL on macOS 11 accepts req config extensions but has no -addext flag.
  const configFile = join(keys, "openssl.cnf");
  writeFileSync(configFile, `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=server\n[dn]\nCN=AgEnD Hub\n[server]\nsubjectAltName=${ip ? "IP" : "DNS"}:${name}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n`, { flag: "wx", mode: 0o600 });
  try {
    await promisify(execFile)("/usr/bin/openssl", ["req", "-new", "-x509", "-sha256", "-days", "365", "-config", configFile,
      "-key", join(keys, "tls-key.pem"), "-out", certFile], { timeout: 10_000, maxBuffer: 16 * 1024, env: { PATH: "/usr/bin:/bin", LANG: "C" } });
  } catch {
    throw Error("Hub certificate provisioning failed");
  } finally {
    unlinkSync(configFile);
  }
  const cert = verifyHubCertificate(readPrivateFile(input.home, "hub/keys/tls-cert.pem"), origin, undefined);
  const metadata = { v: 1 as const, hubId: randomUUID(), memberOrigin: origin,
    spkiSha256: sha256(cert.publicKey.export({ type: "spki", format: "der" })), issuerKeyId: issuerKeyId(issuer.publicKey), issuerPublicKey };
  privateWrite(join(keys, "identity.json"), JSON.stringify(metadata));
  return readHubIdentity({ home: input.home, memberOrigin: origin });
}
/** Inspection may use the stored origin; all admission/mount callers pass their expected origin explicitly. */
export function readHubMemberTls(input: { home: string; memberOrigin?: string }) {
  const metadataText = readPrivateFile(input.home, "hub/keys/identity.json"), metadata = parseHubIdentityMetadata(parseStrictJson(metadataText));
  const origin = hubOrigin(input.memberOrigin ?? metadata.memberOrigin);
  const certificateFile = metadata.v === 1 ? "hub/keys/tls-cert.pem" : metadata.certificateFile;
  const certificatePem = readPrivateFile(input.home, certificateFile), keyPem = readPrivateFile(input.home, "hub/keys/tls-key.pem");
  const cert = verifyHubCertificate(certificatePem, origin, metadata.spkiSha256);
  const issuer = createPublicKey(readPrivateFile(input.home, "hub/keys/issuer-public.pem"));
  const privateIssuer = createPrivateKey(readPrivateFile(input.home, "hub/keys/issuer-key.pem"));
  const privateTls = createPrivateKey(keyPem);
  if (metadata.memberOrigin !== origin || issuer.asymmetricKeyType !== "ed25519" || privateIssuer.asymmetricKeyType !== "ed25519"
    || issuer.export({ type: "spki", format: "pem" }).toString() !== metadata.issuerPublicKey || issuerKeyId(issuer) !== metadata.issuerKeyId
    || issuerKeyId(privateIssuer) !== metadata.issuerKeyId || sha256(createPublicKey(privateTls).export({ type: "spki", format: "der" })) !== sha256(cert.publicKey.export({ type: "spki", format: "der" }))) throw Error("Hub identity files differ");
  const identity: HubProvisionedIdentity = { hubId: metadata.hubId, spkiSha256: metadata.spkiSha256, issuerKeyId: metadata.issuerKeyId, issuerPublicKey: metadata.issuerPublicKey };
  return { identity, metadata, metadataText, certificateFile, certificatePem, keyPem };
}
/** Every material consumer resolves the same validated certificate selection. */
export function readHubIdentity(input: { home: string; memberOrigin?: string }): HubProvisionedIdentity {
  return readHubMemberTls(input).identity;
}

/** Missing means wholly unprovisioned; a partial, untrusted or changed identity is an error, never a fresh start. */
export function readHubIdentityIfPresent(home: string): HubProvisionedIdentity | undefined {
  try { privatePath(home, "hub/keys", true); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  return readHubIdentity({ home });
}

/** SPKI is the trust anchor. Per-socket verification happens before HTTP can write any credential bytes. */
/**
 * M-4266: how far the agent's latest pinned connection got, for the join log only — never part of any decision: "connect"
 * (DNS + TCP), "tls" (TCP up, handshake running), "verified"; the address it reached, and why it failed (the socket's error
 * code, or "timeout"; a pin mismatch is HubTlsIdentityError itself).
 */
export interface PinnedConnectionTrace { phase: "connect" | "tls" | "verified"; address?: string; family?: string; code?: string }
const connectionTraces = new WeakMap<object, PinnedConnectionTrace>();
export function pinnedConnectionTrace(agent: object): PinnedConnectionTrace | undefined { return connectionTraces.get(agent); }
const traceWord = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : undefined;
export function pinnedHubAgent(binding: { memberOrigin: string; spkiSha256: string }, current: () => boolean = () => true): import("node:https").Agent {
  const origin = hubOrigin(binding.memberOrigin), hostname = host(origin), pin = validated(hash, binding.spkiSha256);
  const agent = new HttpsAgent({ keepAlive: false });
  agent.createConnection = (options, callback) => {
    let finished = false;
    const trace: PinnedConnectionTrace = { phase: "connect" }; connectionTraces.set(agent, trace);
    const finish = (error: Error | null, socket: import("node:tls").TLSSocket) => {
      if (finished) return; finished = true; if (error) socket?.destroy(); else socket?.setTimeout(0); callback?.(error, socket);
    };
    // Deliberately no process/global TLS change: only this owned socket uses manual pinned-key authentication.
    const socket = tlsConnect({ host: hostname, port: Number(new URL(origin).port || 443),
      servername: isIP(hostname) ? undefined : hostname, rejectUnauthorized: false, minVersion: "TLSv1.2" }, () => {
      try { if (!current()) throw Error(); verifyHubCertificate(socket.getPeerCertificate().raw, origin, pin); trace.phase = "verified"; finish(null, socket); }
      catch { finish(new HubTlsIdentityError(), socket); }
    });
    try {
      socket.once("lookup", (_error: unknown, address: unknown, family: unknown) => { trace.address = traceWord(address); trace.family = traceWord(String(family ?? "")); });
      socket.once("connect", () => { trace.phase = "tls"; trace.address ??= traceWord(socket.remoteAddress); trace.family ??= traceWord(socket.remoteFamily); });
    } catch { /* diagnostics only */ }
    socket.setTimeout(5_000, () => { trace.code ??= "timeout"; finish(Error("Hub TLS connection unavailable"), socket); });
    socket.once("error", error => { trace.code ??= traceWord((error as NodeJS.ErrnoException).code) ?? "error"; finish(Error("Hub TLS connection unavailable"), socket); });
    return undefined as unknown as import("node:stream").Duplex; // Agent receives the socket only through the verified callback.
  };
  return agent;
}
export class HubTlsIdentityError extends Error { constructor() { super("Hub TLS identity differs"); } }
