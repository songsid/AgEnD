/**
 * Start, Stop and letting go, for the fleet the person chose to use.
 *
 * The app looks at a fleet only while that fleet is the active choice (on Windows: "Windows" on the first page). The
 * choice can change at any moment, also while a Start or a Stop is under way or while the person is still reading the
 * question before a Stop. So every action asks which choice is active when it begins, and once more after every wait
 * in which it could have changed; and leaving a choice lets go of everything that belongs to it. What the fleet's own
 * commands do with a choice that changed while they were under way is the controller's and the runtime's part
 * (`controller.ts`: a result that comes late is dropped; `local-runtime.ts`: nothing is run that is no longer wanted).
 *
 * Kept apart from the window's code so that it can be tried without a window.
 */
import type { Snapshot } from "./controller.js";

export interface FleetActionsDeps {
  controller: { readonly snapshot: Snapshot; start(): Promise<Snapshot>; stop(): Promise<Snapshot>; end(): void };
  /** Whether this fleet is the one the person chose to use, right now. */
  chosen: () => boolean;
  /** The question before a Stop. Asked only when Stop would do something. */
  confirmStop: () => Promise<boolean>;
  /** The agents' browsers of this shell: which there are, and Off for one. */
  browsers: { known(): ReadonlyArray<{ agent: string }>; turnOff(agent: string): void };
}

export interface FleetActions {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** The person chose something else: stop looking, forget what was known, and turn every browser off. The fleet itself is not touched. */
  leave(): void;
}

export function fleetActions(deps: FleetActionsDeps): FleetActions {
  return {
    async start() {
      // Only for the fleet the person chose; the controller then decides on a fresh look.
      if (deps.chosen()) await deps.controller.start();
    },
    async stop() {
      // The person is asked only when Stop would do something.
      if (!deps.chosen() || !deps.controller.snapshot.canStop) return;
      if (!await deps.confirmStop()) return;
      // The question may have been open for a while: the choice is asked again before anything is sent.
      if (!deps.chosen()) return;
      await deps.controller.stop();
    },
    leave() {
      deps.controller.end();
      // Nothing would notice any more if that fleet stopped or an agent left it.
      for (const status of deps.browsers.known()) deps.browsers.turnOff(status.agent);
    },
  };
}
