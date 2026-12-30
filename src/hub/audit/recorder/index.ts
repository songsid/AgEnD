/** M-5864: the Hub's side of the audit recorder, put together. */
import type Database from "better-sqlite3";
import { onHubAuditSignal } from "../signal.js";
import { HubDenials, type HubDenied } from "../denials.js";
import { HubAuditHandover } from "./handover.js";
import { HubAuditNotices } from "./notices.js";
import { HubAuditPeople } from "./people.js";
import { auditCodeOf } from "./projection.js";
import { RECORDER_CLEANING_ROWS, type AuditSource } from "./protocol.js";
import { HubAuditSupervisor, type HubAuditRecorderStatus, type HubAuditSupervisorOptions } from "./supervisor.js";

export interface HubAuditRecorder {
  /** Up to which number a source is recorded. 0 when the recorder has not said so yet: then nothing counts as recorded. */
  recordedTo(source: AuditSource): number;
  /** Note a refused attempt by a stranger. */
  readonly denied: HubDenied;
  /** What every administrator has to be told about how long events stay (for the audit page, M-5866). */
  readonly notices: Pick<HubAuditNotices, "open" | "seen">;
  status(): HubAuditRecorderStatus;
  /** A page of the record (M-5866). Whoever asks has checked who may. */
  find: HubAuditSupervisor["find"];
  /** Who a code is, and which code somebody has. */
  readonly people: Pick<HubAuditPeople, "personOf" | "codeOf">;
  close(): Promise<void>;
}
const TIDY_MS = 1_000;
/** Starts beside the Hub. Null when it can't: the Hub runs without a recorder, and says so in its log. */
export function startHubAuditRecorder(options: Pick<HubAuditSupervisorOptions, "home" | "log" | "start" | "timing" | "days"> & { db: Database.Database; contentKey: Buffer; now?: () => number }): HubAuditRecorder | null {
  let people: HubAuditPeople | null = null;
  try {
    const opened = people = HubAuditPeople.open(options.home, options.now);
    const denials = new HubDenials(() => supervisor.wake(), options.now);
    const handover = new HubAuditHandover(options.db, opened, auditCodeOf(options.contentKey), options.now, denials);
    const notices = new HubAuditNotices(opened.db, options.now), days = options.days;
    // A step at a time, with a pause for the Hub's own work. The next round starts over with a newer day.
    let later: ReturnType<typeof setTimeout> | undefined;
    const tidy = (day: number): void => {
      clearTimeout(later);
      if (opened.forget(day) < RECORDER_CLEANING_ROWS && !notices.prune()) return;
      later = setTimeout(() => { try { tidy(day); } catch { /* the next round tries again */ } }, TIDY_MS);
      later.unref?.();
    };
    const supervisor = new HubAuditSupervisor({ ...options, handover, ...(days ? { days: () => notices.setting(days()) } : {}), unused: day => tidy(day) });
    const quiet = onHubAuditSignal(options.db, () => supervisor.wake());
    supervisor.start();
    return {
      recordedTo: source => handover.recordedTo(source) ?? 0,
      denied: denials.note, notices,
      status: () => supervisor.status(),
      find: (filter, high, after) => supervisor.find(filter, high, after),
      people: opened,
      close: async () => { clearTimeout(later); quiet(); denials.close(); try { await supervisor.close(); } finally { opened.close(); } },
    };
  } catch (error) {
    people?.close();
    options.log("warn", "The Hub's audit recorder could not start", { reason: (error as { code?: string }).code ?? "error" });
    return null;
  }
}
