// The Usage renderer's usageText as a tab opened before #4957 holds it (src/ui/shared/usage-meter.js at 24458bb63), the
// page's translator passed in: a reference it has no text for comes back as the raw key — its fallback only stands when
// there is no reference at all.
export function oldUsageText(t, fallback, ref) {
  if (!ref || typeof ref.key !== "string") return fallback == null ? "" : String(fallback);
  return (Array.isArray(ref.args) ? ref.args : []).reduce((text, value, i) => text.split(`{${i}}`).join(String(value)), t(`view.${ref.key}`));
}
