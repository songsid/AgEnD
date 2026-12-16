/**
 * #4657: which person's message the agent's current turn answers — the root a Test Room scene lease binds to.
 *
 * The daemon notes every input it puts into the agent's pane, whatever it is: a person's message (markTurnStarted), a
 * schedule, a task card, another agent, a Hub question, a steer, a btw, a raw paste. A turn counts as started by a
 * person's web message only while that message is the LAST input the pane received and the reply guard is still armed
 * on it. Anything delivered after it — a schedule the agent created in that very turn, a task card, a peer message, a
 * Hub question — replaces it, so the turn it starts never has the lease (review 7376353133 §3: no deferral).
 */
export interface SceneTurnInput {
  /** Bumped on every input; the same number never names two inputs. */
  serial: number;
  /** The web message id (`meta.message_id`) when this input was a person's web message; null for anything else. */
  webMessageId: string | null;
}
/** What the reply guard says now: its generation and the web message it is armed on (none: no person turn is open). */
export interface SceneGuardView { generation: number; messageId?: string; cancelledByUser?: boolean }
export interface ScenePersonTurn { messageId: string; generation: number; serial: number; testRoom?: true }

/** A person's own web message: source web, typed by a person (not another agent, a schedule, the fleet or a Hub question). */
export function isPersonWebInput(meta: Readonly<Record<string, string | undefined>>): boolean {
  return meta.source === "web" && !meta.from_instance && meta.user !== "scheduler" && !meta.web_guest
    && typeof meta.message_id === "string" && /^[A-Za-z0-9_:.-]{1,128}$/.test(meta.message_id);
}

export class SceneTurnTracker {
  private serial = 0;
  private testRoom = false;
  private last: SceneTurnInput = { serial: 0, webMessageId: null };
  private armed: { serial: number; generation: number } | null = null;

  /** Any input went into the pane. Only a person's web message can become a scene turn's root. */
  noteInput(meta: Readonly<Record<string, string | undefined>> | null): SceneTurnInput {
    this.testRoom = meta?.test_room === "1";
    this.serial += 1;
    this.armed = null;
    this.last = { serial: this.serial, webMessageId: meta && isPersonWebInput(meta) ? meta.message_id! : null };
    return { ...this.last };
  }
  /** The reply guard armed for the input just noted (markTurnStarted, after noteInput). */
  noteArmed(generation: number): void {
    if (this.last.webMessageId) this.armed = { serial: this.last.serial, generation };
  }
  /** The pane was reset (stop, a fresh launch): no earlier input is the current turn's any more. */
  reset(): void { this.serial += 1; this.last = { serial: this.serial, webMessageId: null }; this.armed = null; }

  /** The person's web message the current turn answers, or null (none, ended, cancelled, or another input since). */
  current(guard: SceneGuardView | null): ScenePersonTurn | null {
    const last = this.last, armed = this.armed;
    if (!guard || !last.webMessageId || !armed || armed.serial !== last.serial) return null;
    if (guard.generation !== armed.generation || guard.messageId !== last.webMessageId || guard.cancelledByUser) return null;
    return { messageId: last.webMessageId, generation: armed.generation, serial: last.serial, ...(this.testRoom ? { testRoom: true as const } : {}) };
  }
}
