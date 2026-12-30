/** M-5864: the Hub's side of the audit recorder, put together. */
import type Database from "better-sqlite3";
import { onHubAuditSignal } from "../signal.js";
import { HubAuditAddresses, sweepAuditAddresses, type AuditAddressLookup, type HubAuditAddressesView } from "../addresses.js";
import { HubDenials, type HubDenied } from "../denials.js";
import { HubAuditHandover } from "./handover.js";
import { HubAuditNotices } from "./notices.js";
import { HubAuditPeople } from "./people.js";
import { auditCodeOf } from "./projection.js";
import type { HubAuditRecord } from "../../types.js";
import { RECORDER_KEEP_DAYS, type AuditSource } from "./protocol.js";
import { HubAuditSupervisor, type HubAuditRecorderStatus, type HubAuditSupervisorOptions } from "./supervisor.js";

export interface HubAuditRecorder {
  /** Up to which number a source is recorded. 0 when the recorder has not said so yet: then nothing counts as recorded. */
  recordedTo(source: AuditSource): number;
  /** Note a refused attempt by a stranger. */
  readonly denied: HubDenied;
  /** What every administrator has to be told about how long events stay (for the audit page, M-5866). */
  readonly notices: Pick<HubAuditNotices, "open" | "seen">;
  status(): HubAuditRecorderStatus;
  /** M-5866: somebody signed in, from where. Kept in memory until the event of this request is recorded; dropped while addresses aren't kept. */
  signedIn(request: string, from: AuditAddressLookup): void;
  /** The switch for full addresses. Whoever turns it has checked that it is the Hub host's owner. */
  readonly addresses: {
    read(): HubAuditAddressesView;
    /**
     * `actor`: who, as the audit writes it. Off: no new ones and none shown from this moment; answers once the file is deleted,
     * or with `deleting` when it couldn't be yet. Throws `conflict` when it was changed in between.
     */
    turn(on: boolean, revision: number, actor: HubAuditRecord["actor"]): Promise<HubAuditAddressesView>;
  };
  /** A page of the record (M-5866). Whoever asks has checked who may, also for the addresses. */
  find: HubAuditSupervisor["find"];
  /** Who a code is, and which code somebody has. */
  readonly people: Pick<HubAuditPeople, "personOf" | "codeOf">;
  close(): Promise<void>;
}
const DAY_MS = 86_400_000, ROUND_MS = 600_000;
/** Starts beside the Hub. Null when it can't: the Hub runs without a recorder, and says so in its log. */
export function startHubAuditRecorder(options: Pick<HubAuditSupervisorOptions, "home" | "log" | "start" | "timing" | "days"> & { db: Database.Database; contentKey: Buffer; now?: () => number;
  /** Writes to the Hub's audit that full addresses were turned on or off, or throws. Without it they can't be. */
  noteAddresses?(on: boolean, actor: HubAuditRecord["actor"], at: number): void }): HubAuditRecorder | null {
  let people: HubAuditPeople | null = null;
  try {
    const opened = people = HubAuditPeople.open(options.home, options.now);
    const now = options.now ?? Date.now, addresses = new HubAuditAddresses(opened.db, now);
    let deleting = !sweepAuditAddresses(options.home, addresses.epoch);
    const denials = new HubDenials(() => supervisor.wake(), options.now);
    denials.keepAddresses(addresses.epoch !== null);
    const handover = new HubAuditHandover(options.db, opened, auditCodeOf(options.contentKey), options.now, denials, addresses);
    const notices = new HubAuditNotices(opened.db, options.now), days = options.days;
    let keep: number = RECORDER_KEEP_DAYS.least;
    const supervisor = new HubAuditSupervisor({ ...options, handover, addresses: () => addresses.epoch, ...(days ? { days: () => keep = notices.setting(days()) } : {}), unused: day => { opened.forget(day); notices.prune(); } });
    const quiet = onHubAuditSignal(options.db, () => supervisor.wake());
    const note = (): void => {
      const late = addresses.unnoted();
      if (!late) return;
      try { options.noteAddresses?.(false, JSON.parse(late.actor) as HubAuditRecord["actor"], late.at); addresses.noted(); }
      catch { options.log("warn", "The Hub's audit doesn't have it yet that full addresses were turned off; trying again"); }
    };
    /** Delete what no switch keeps any more. The recorder lets go of its file first, or is ended. */
    const clear = async (): Promise<void> => {
      deleting = true;
      try { await supervisor.settled(); deleting = !sweepAuditAddresses(options.home, addresses.epoch); } catch { /* the next round */ }
    };
    // Turning needs its turn: the second waits until the first has deleted what it had to.
    let turning: Promise<unknown> = Promise.resolve();
    const round = setInterval(() => {
      // A recorder that has been down for a day cleans nothing up: when an address may have become too old, all of them go.
      const since = addresses.since;
      if (since !== null && supervisor.uncleanedMs() > DAY_MS && now() - since > keep * DAY_MS) { addresses.renew(); denials.keepAddresses(true); deleting = true; }
      note();
      if (deleting) turning = turning.then(clear);
    }, ROUND_MS);
    round.unref?.();
    note();
    supervisor.start();
    const view = (): HubAuditAddressesView => ({ ...addresses.view(), deleting });
    return {
      signedIn: (request, from) => addresses.signedIn(request, from),
      addresses: { read: view, turn: (on, revision, actor) => {
        const done = turning.then(async () => {
          const before = addresses.view();
          if (!options.noteAddresses) throw new Error("unavailable");
          if (before.revision !== revision) throw new Error("conflict");
          if (before.on === on) return view();
          if (on) options.noteAddresses(true, actor, now());
          addresses.set(on, on ? null : JSON.stringify(actor));
          denials.keepAddresses(on);
          note();
          await clear();
          return view();
        });
        turning = done.catch(() => undefined);
        return done;
      } },
      recordedTo: source => handover.recordedTo(source) ?? 0,
      denied: denials.note, notices,
      status: () => supervisor.status(),
      find: async (filter, high, after, places) => {
        const epoch = addresses.epoch, found = await supervisor.find(filter, high, after, places === true && epoch !== null);
        return epoch !== null && addresses.epoch === epoch ? found : { ...found, addresses: null };
      },
      people: opened,
      close: async () => { clearInterval(round); quiet(); denials.close(); try { await supervisor.close(); } finally { opened.close(); } },
    };
  } catch (error) {
    people?.close();
    options.log("warn", "The Hub's audit recorder could not start", { reason: (error as { code?: string }).code ?? "error" });
    return null;
  }
}
