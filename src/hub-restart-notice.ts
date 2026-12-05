/**
 * M-3887 S3: a member Fleet's record of its Hub's "restarting for an update" notice (hub.restarting). No Hub import: the
 * fleet keeps it whether or not the Hub modules are loaded. The deadline is kept on this machine's monotonic clock; the
 * Hub's `expectedBy` (its wall clock) only sets how long from now, capped at `maxMs`. The notice belongs to the binding
 * that received it, and a link that comes up again (or a different binding) ends it.
 */
export interface HubRestartNoticeView { version: string; expectedBy: number }

export class HubRestartNotice {
  private notice: { version: string; binding: string | null; until: number } | null = null;
  constructor(private readonly maxMs: number, private readonly clock: { now(): number; mono(): number } = { now: () => Date.now(), mono: () => performance.now() }) {}

  /** The Hub's notice, on the link of `binding`. */
  received(notice: HubRestartNoticeView, binding: string | null): void {
    const left = Math.min(Math.max(0, notice.expectedBy - this.clock.now()), this.maxMs);
    this.notice = left > 0 ? { version: notice.version, binding, until: this.clock.mono() + left } : null;
  }

  /** The member link changed state: online, or a different binding, ends the notice. */
  linkChanged(state: string, binding: string | null, previous: string | null): void {
    if (state === "online" || binding !== previous) this.notice = null;
  }

  /** The notice for `binding` while its link is down and its time hasn't passed; `expectedBy` on this machine's clock. */
  view(binding: string | null | undefined, online: boolean): HubRestartNoticeView | null {
    const n = this.notice, left = n ? n.until - this.clock.mono() : 0;
    if (!n || online || left <= 0 || (binding ?? null) !== n.binding) return null;
    return { version: n.version, expectedBy: this.clock.now() + Math.round(left) };
  }
}
