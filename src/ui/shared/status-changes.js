// M-5149: the page's half of a status sent as changes (src/web-status-changes.ts). It holds the last status the stream told
// and puts each frame of changes onto it, so every listener still gets a whole status. A row nothing touched keeps its
// object; one that moved is a new object, so no listener sees a status it already has change under it.
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const without = (o, gone) => { for (const k of Array.isArray(gone) ? gone : []) delete o[k]; return o; };

export function createStatusChanges() {
  let rev = "", held = null;
  return {
    /** The revision a new stream may start from ("" for none). */
    rev: () => rev,
    /** A whole status (a frame, or the page's first read) with its revision; one without a revision changes nothing here. */
    whole(status, at) {
      if (typeof at === "string" && at && status && Array.isArray(status.instances)) { rev = at; held = status; }
      return status;
    },
    /** The whole status after `d`; null when `d` does not start from the status held here (a new stream must send it whole). */
    apply(d) {
      if (!held || !d || d.base !== rev || typeof d.rev !== "string") { rev = ""; held = null; return null; }
      const rows = new Map(held.instances.map((i) => [i.name, i]));
      for (const [name, set, gone] of Array.isArray(d.rows) ? d.rows : []) rows.set(name, without({ ...rows.get(name), ...set }, gone));
      const names = Array.isArray(d.names) ? d.names : held.instances.map((i) => i.name);
      const next = without({ ...held, ...(has(d, "set") ? d.set : null) }, d.gone);
      next.instances = names.map((n) => rows.get(n)).filter(Boolean);
      rev = d.rev; held = next;
      return next;
    },
  };
}
