/** M-5864: the Hub's side of the audit recorder, put together. */
import type Database from "better-sqlite3";
import { onHubAuditSignal } from "../signal.js";
import { hostAuditActor } from "../host-actor.js";
import { HubAuditAddresses, sweepAuditAddresses, type AuditAddressLookup, type HubAuditAddressesControl, type HubAuditAddressesView } from "../addresses.js";
import { keepAddressSwitch, sayAddressSwitch } from "../address-switch.js";
import { HubDenials, type HubDenied } from "../denials.js";
import { HubAuditHandover } from "./handover.js";
import { HubAuditNotices } from "./notices.js";
import { HubAuditPeople } from "./people.js";
import { auditCodeOf } from "./projection.js";
import type { HubAuditRecord } from "../../types.js";
import { RECORDER_CLEANING_ROWS, RECORDER_KEEP_DAYS, type AuditSource } from "./protocol.js";
import { HubAuditSupervisor, type HubAuditRecorderStatus, type HubAuditSupervisorOptions } from "./supervisor.js";

export interface HubAuditRecorder {
  /** Up to which number a source is recorded. 0 when the recorder has not said so yet: then nothing counts as recorded. */
  recordedTo(source: AuditSource): number;
  /** Note a refused attempt by a stranger. */
  readonly denied: HubDenied;
  /** What every administrator has to be told about how long events stay (for the audit page, M-5866). */
  readonly notices: Pick<HubAuditNotices, "open" | "seen" | "started">;
  status(): HubAuditRecorderStatus;
  /** M-5866: somebody signed in, from where. Kept in memory until the event of this request is recorded; dropped while addresses aren't kept. */
  signedIn(request: string, from: AuditAddressLookup): void;
  /** The switch for full addresses, for the Hub host's own Settings. */
  readonly addresses: HubAuditAddressesControl & {
    /** Called as soon as it was turned on or off, before that is answered. Gives back how to stop it. */
    whenTurned(listener: () => void): () => void };
  /** A page of the record (M-5866). Whoever asks has checked who may, also for the addresses. */
  find: HubAuditSupervisor["find"];
  /** Who a code is, and which code somebody has. */
  readonly people: Pick<HubAuditPeople, "personOf" | "codeOf">;
  close(): Promise<void>;
}
const DAY_MS = 86_400_000, ROUND_MS = 600_000, TIDY_MS = 1_000;
/** Starts beside the Hub. Null when it can't: the Hub runs without a recorder, and says so in its log. */
export function startHubAuditRecorder(options: Pick<HubAuditSupervisorOptions, "home" | "log" | "start" | "timing" | "days"> & { db: Database.Database; contentKey: Buffer; now?: () => number;
  /** The Hub was there before this start: its administrators are told when this is its first with a record. */
  updated?: boolean;
  /** Writes to the Hub's audit that full addresses were turned on or off, or throws. Without it they can't be. */
  noteAddresses?(on: boolean, actor: HubAuditRecord["actor"], at: number): void }): HubAuditRecorder | null {
  let people: HubAuditPeople | null = null;
  try {
    const opened = people = HubAuditPeople.open(options.home, options.now);
    const now = options.now ?? Date.now, addresses = new HubAuditAddresses(opened.db, now);
    const keepSwitch = (start = false): void => {
      if (!keepAddressSwitch(options.home, addresses, start, now)) options.log("warn", "Couldn't save that full IP addresses are off, for a later Go back; trying again in 10 minutes.");
    };
    keepSwitch(true);
    let deleting = !sweepAuditAddresses(options.home, addresses.epoch);
    const denials = new HubDenials(() => supervisor.wake(), options.now);
    denials.keepAddresses(addresses.epoch !== null);
    const handover = new HubAuditHandover(options.db, opened, auditCodeOf(options.contentKey), options.now, denials, addresses);
    const notices = new HubAuditNotices(opened.db, options.now, options.updated), days = options.days;
    let keep: number = RECORDER_KEEP_DAYS.least;
    // A step at a time, with a pause for the Hub's own work. The next round starts over with a newer day.
    let later: ReturnType<typeof setTimeout> | undefined;
    const tidy = (day: number): void => {
      clearTimeout(later);
      if (opened.forget(day) < RECORDER_CLEANING_ROWS && !notices.prune()) return;
      later = setTimeout(() => { try { tidy(day); } catch { /* the next round tries again */ } }, TIDY_MS);
      later.unref?.();
    };
    const supervisor = new HubAuditSupervisor({ ...options, handover, addresses: () => addresses.epoch, ...(days ? { days: () => keep = notices.setting(days()) } : {}), unused: day => tidy(day) });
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
    let turning: Promise<unknown> = Promise.resolve(), closed = false;
    const listeners = new Set<() => void>();
    const round = setInterval(() => {
      // Nothing cleaned up for a day, because the recorder was down or couldn't: when an address may have become too old, all of them go.
      const since = addresses.since;
      if (since !== null && supervisor.uncleanedMs() > DAY_MS && now() - since > keep * DAY_MS) {
        try { addresses.renew(); denials.keepAddresses(true); deleting = true; }
        catch { options.log("warn", "Full addresses that may be too old could not be deleted from the Hub's audit record; trying again"); }
      }
      keepSwitch();
      note();
      if (deleting) turning = turning.then(clear);
    }, ROUND_MS);
    round.unref?.();
    note();
    supervisor.start();
    const view = (): HubAuditAddressesView => ({ ...addresses.view(), deleting });
    return {
      signedIn: (request, from) => addresses.signedIn(request, from),
      addresses: { read: view, whenTurned: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, turn: (on, revision, by, apply = change => change()) => {
        const actor = hostAuditActor(by);
        const done = turning.then(async () => {
          let turned = false;
          note();
          apply(() => {
            const before = addresses.view();
            if (closed || !options.noteAddresses) throw new Error("unavailable");
            if (before.revision !== revision) throw new Error("conflict");
            if (before.on === on) return;
            // One note is kept, not two: who turned it off, and when, is written before it can be turned on again.
            if (on && addresses.unnoted()) throw new Error("unavailable");
            // The file first: an AgEnD that goes back right now finds what was decided here. On only counts when it could be written.
            const file = sayAddressSwitch(options.home, on, before.revision + 1, now(), JSON.stringify(actor));
            try {
              if (on && !file.said) throw new Error("unavailable");
              if (on) options.noteAddresses(true, actor, now());
              addresses.set(on, on ? null : JSON.stringify(actor)); turned = true;
            } catch (error) { file.undo(); throw error; }
          });
          if (!turned) return view();
          keepSwitch();
          denials.keepAddresses(on);
          for (const listener of listeners) try { listener(); } catch { /* what it ends looks at the switch by itself as well */ }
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
      close: async () => { closed = true; clearInterval(round); clearTimeout(later); quiet(); denials.close(); try { await supervisor.close(); } finally { opened.close(); } },
    };
  } catch (error) {
    people?.close();
    options.log("warn", "The Hub's audit recorder could not start", { reason: (error as { code?: string }).code ?? "error" });
    return null;
  }
}
