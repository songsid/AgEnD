/**
 * Start, Stop, a browser's On and letting go, for the fleet the person chose to use.
 *
 * The app looks at a fleet only while that fleet is the active choice (on Windows: "Windows" on the first page). The
 * choice can change at any moment, also while a Start or a Stop is under way or while the person is still reading a
 * question. It can also change and change back, and the fleet that is found then may be another one. So:
 *   - every action notes, before anything else, how often the fleet was let go of, and gives up after every wait in
 *     which that changed. Asking "which choice is active now?" is not enough: it is the same answer again after a
 *     change and a change back, and a yes that was given before is not a yes for what is there now
 *   - letting go makes every open question worthless, and forgets every yes that was given
 * What the fleet's own commands do with a choice that changed while they were under way is the controller's and the
 * runtime's part (`controller.ts`: it notes the same before its own waits, and drops a result that comes late;
 * `local-runtime.ts`: nothing is run that is no longer wanted).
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
  /** The agents' browsers of this shell: which there are, and On and Off for one. */
  browsers: { known(): ReadonlyArray<{ agent: string }>; turnOff(agent: string): void; turnOn(agent: string): void };
  /** Whether a browser may be turned on now, and for which agents (`mayTurnOn`, and the fleet's agents while it is proven). */
  mayTurnOn: () => boolean;
  agents: () => string[];
  /** The question before an agent's first On in this stay with the fleet. */
  confirmBrowserOn: (agent: string) => Promise<boolean>;
}

export interface FleetActions {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** On for one agent's browser: asked for once per agent, and only for an agent of the proven, chosen fleet. */
  turnOn(agent: string): Promise<void>;
  /** The person chose something else: stop looking, forget what was known and what was agreed to, and turn every browser off. The fleet itself is not touched. */
  leave(): void;
}

export function fleetActions(deps: FleetActionsDeps): FleetActions {
  /** How often this fleet was let go of. */
  let leaves = 0;
  /** The agents the person has said yes for, since this fleet was last chosen. */
  const confirmed = new Set<string>();
  return {
    async start() {
      // Only for the fleet the person chose; the controller then decides on a fresh look.
      if (deps.chosen()) await deps.controller.start();
    },
    async stop() {
      const noted = leaves;
      // The person is asked only when Stop would do something.
      if (!deps.chosen() || !deps.controller.snapshot.canStop) return;
      if (!await deps.confirmStop()) return;
      // The question may have been open for a while. A yes counts only if the fleet was not let go of meanwhile:
      // chosen again, it may be another fleet, and nobody was asked about that one.
      if (noted !== leaves || !deps.chosen()) return;
      await deps.controller.stop();
    },
    async turnOn(agent) {
      const noted = leaves;
      if (!deps.mayTurnOn() || !deps.agents().includes(agent)) return;
      if (!confirmed.has(agent)) {
        if (!await deps.confirmBrowserOn(agent)) return;
        if (noted !== leaves) return;
        confirmed.add(agent);
      }
      // Looked at again: the question may have been open for a while.
      if (noted === leaves && deps.mayTurnOn() && deps.agents().includes(agent)) deps.browsers.turnOn(agent);
    },
    leave() {
      leaves += 1;
      confirmed.clear();
      deps.controller.end();
      // Nothing would notice any more if that fleet stopped or an agent left it.
      for (const status of deps.browsers.known()) deps.browsers.turnOff(status.agent);
    },
  };
}
