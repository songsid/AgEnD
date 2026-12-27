// Imported in place of app-prefs.js, before any sidebar module initializes.
const values = globalThis.previewValues;
const listeners = new Set();
export const onPrefsChanged = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const prefsWritable = key => key.startsWith("nav.") || key === "names.primary";
export const prefInForce = key => ({ value: values[key] });
export const hostPref = key => values[key];
export function savePref(key, value) {
  if (!prefsWritable(key)) return;
  if (value === null) delete values[key]; else values[key] = value;
  globalThis.previewSave(key, value);
  for (const fn of listeners) fn(new Set([key]));
}
