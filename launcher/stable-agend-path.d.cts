export function ensureStableAgendPath(
  home: string,
  packageDir: string,
  uid: number,
  platform: NodeJS.Platform,
): "skipped" | "obstructed" | "ready" | "created" | "updated";
