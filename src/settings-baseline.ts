import {hostAlertSettingsPath,parseHostAlertSettingsBytes} from './host-monitoring-alert-settings.js';
import {hostMonitoringSettingsPath,parseHostMonitoringDrive} from './host-monitoring-settings-store.js';
import { constants, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import yaml from "js-yaml";
import type { FleetConfig } from "./types.js";
import type { SettingsBaseline } from "./settings-http-confirmation.js";
import type { SettingsEffectContext } from "./settings-effect.js";
import { SettingsConfirmationError } from "./settings-confirmation.js";
import { performance } from "node:perf_hooks";
import { withinBudget } from "./monotonic-budget.js";
import { settingsFingerprint, settingsRevision } from "./settings-transaction.js";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";

export const SETTINGS_BASELINE_MAX_FILE_BYTES = 512 * 1024;
const MAX_FILE_BYTES = SETTINGS_BASELINE_MAX_FILE_BYTES;
async function read(path: string | null): Promise<Buffer | null> {
  if (!path) return null;
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; throw err; }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new SettingsConfirmationError(413, "settings_baseline_too_large");
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let bytes = 0;
    while (bytes <= MAX_FILE_BYTES) {
      const part = await file.read(buffer, bytes, buffer.length - bytes, null);
      if (!part.bytesRead) return buffer.subarray(0, bytes);
      bytes += part.bytesRead;
    }
    throw new SettingsConfirmationError(413, "settings_baseline_too_large");
  } finally { await file.close(); }
}

/** Bounded no-follow commit/Setup compensation reads; polling stays async. */
export function readSettingsCommittedFile(path: string | null): Buffer | null {
  if (!path) return null;
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; throw err; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new SettingsConfirmationError(413, "settings_baseline_too_large");
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1); let bytes = 0, part: number;
    while (bytes <= MAX_FILE_BYTES && (part = readSync(fd, buffer, bytes, buffer.length - bytes, null))) bytes += part;
    if (bytes > MAX_FILE_BYTES) throw new SettingsConfirmationError(413, "settings_baseline_too_large");
    return buffer.subarray(0, bytes);
  } finally { closeSync(fd); }
}

/** The private hash includes disk and runtime state. Neither bytes nor hashes are logged. */
export class SettingsBaselines {
  constructor(private readonly options: {
    dataDir: string; configPath(): string | null; config(): FleetConfig | null;
    requestContextControl?: SettingsEffectContext["requestContextControl"];
    current(): unknown; proof?: SettingsEffectContext["proof"];
    generalLocation?: SettingsEffectContext["generalLocation"];
    hubBrowserCertificate?: SettingsEffectContext["hubBrowserCertificate"];
    hubMembership?(raw: unknown): { enabled: boolean };
    hubRoomHistory?(raw: unknown): { enabled: boolean };
    hubAccountRecognition?: SettingsEffectContext["hubAccountRecognition"];
    hostMonitoringAvailable?(): boolean;
    hubPilotTrust?(raw: unknown): { enabled: boolean };
    hubExposure?: SettingsEffectContext["hubExposure"];
    connectorChange?: SettingsEffectContext["connectorChange"];
    hubOwnerChanges?: SettingsEffectContext["hubOwnerChanges"];
    hubPairing?: SettingsEffectContext["hubPairing"];
    guestDerivedScopes?: SettingsEffectContext["guestDerivedScopes"];
  }) {}
  snapshot(): unknown {
    const files = [this.options.configPath(), join(this.options.dataDir, "classicBot.yaml"), join(this.options.dataDir, ".env"),hostMonitoringSettingsPath(this.options.dataDir),hostAlertSettingsPath(this.options.dataDir)];
    return { runtime: this.options.config(), owner: this.options.current(),
      revisions: files.map(path => path ? settingsRevision(path) : null) };
  }
  captureCommitted(): string {
    const before = settingsFingerprint(this.snapshot());
    const files = [this.options.configPath(), join(this.options.dataDir, "classicBot.yaml"), join(this.options.dataDir, ".env"),hostMonitoringSettingsPath(this.options.dataDir),hostAlertSettingsPath(this.options.dataDir)];
    const bytes = files.map(readSettingsCommittedFile);
    return settingsFingerprint([before, ...(this.options.requestContextControl ? [this.options.requestContextControl()] : []), ...bytes.map(item => item === null ? null : settingsFingerprint(item.toString("utf8")))]);
  }
  async read(): Promise<SettingsBaseline> {
    const before = settingsFingerprint(this.snapshot());
    const control = this.options.requestContextControl?.();
    const files = [this.options.configPath(), join(this.options.dataDir, "classicBot.yaml"), join(this.options.dataDir, ".env"),hostMonitoringSettingsPath(this.options.dataDir),hostAlertSettingsPath(this.options.dataDir)];
    const bytes = await withinBudget(Promise.all(files.map(read)), performance.now() + 5000);
    if (settingsFingerprint(this.snapshot()) !== before || settingsFingerprint(this.options.requestContextControl?.()) !== settingsFingerprint(control)) throw new SettingsConfirmationError(409, "settings_changed");
    let classic: Record<string, any> = {};
    if (bytes[1]) {
      const parsed = yaml.load(bytes[1].toString("utf8"));
      if (parsed && (typeof parsed !== "object" || Array.isArray(parsed))) throw new SettingsConfirmationError(409, "invalid_classic_baseline");
      classic = (parsed ?? {}) as Record<string, any>;
    }
    // Classify the raw switch from the same bounded file snapshot as the confirmation fingerprint, not cached runtime config.
    const membership = this.options.hubMembership, pilotTrust = this.options.hubPilotTrust, roomHistory = this.options.hubRoomHistory;
    return { requestContextControl: () => control ?? null, hostAlertSettings:()=>parseHostAlertSettingsBytes(bytes[4]), hostMonitoringDrive:()=>parseHostMonitoringDrive(bytes[3]), hostMonitoringAvailable: this.options.hostMonitoringAvailable, config: structuredClone(this.options.config()), classic, proof: this.options.proof, generalLocation: this.options.generalLocation, hubBrowserCertificate: this.options.hubBrowserCertificate, hubMembership: membership ? () => membership(bytes[0] ? loadYamlKeepingIds(bytes[0].toString("utf8")) ?? {} : {}) : undefined, hubRoomHistory: roomHistory ? () => roomHistory(bytes[0] ? loadYamlKeepingIds(bytes[0].toString("utf8")) ?? {} : {}) : undefined, hubAccountRecognition: this.options.hubAccountRecognition, hubPilotTrust: pilotTrust ? () => pilotTrust(bytes[0] ? loadYamlKeepingIds(bytes[0].toString("utf8")) ?? {} : {}) : undefined, hubExposure: this.options.hubExposure, connectorChange: this.options.connectorChange, hubOwnerChanges: this.options.hubOwnerChanges, hubPairing: this.options.hubPairing, guestDerivedScopes: this.options.guestDerivedScopes,
      fingerprint: settingsFingerprint([before, ...(this.options.requestContextControl ? [control] : []), ...bytes.map(item => item === null ? null : settingsFingerprint(item.toString("utf8")))]) };
  }
}
