/**
 * #2636: an Office share link's page and the static files it loads, as the share gateway serves them (office-share.ts).
 *
 * The page (`/o/<token>`) is a fixed document — no data in it but its look (#2715: the share's light or dark, set on
 * <html> so it paints in it at once; "auto" leaves the viewer's device to choose), no inline script — that loads the share page's module
 * (src/ui/office-share-page.js), which reads the share's own addresses. Its modules and stylesheets are served at the
 * dashboard's own paths (`/assets/<name>`, `/ui/js/<name>`) so the Office's imports work unchanged, without a token:
 * they are the app's static code (published with AgEnD), never data — and only the files named here, the page
 * module's import closure (a test checks the list against the imports), not the directory.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "ui");
const JS = "text/javascript; charset=utf-8";

/** `/assets/<name>` → src/ui/shared/<name>: the share page's closure there, its stylesheets, the font they name and the
 * pictures of the built-in Cozy (#2631), Guild and School (#2947) styles. */
export const SHARE_ASSETS: Readonly<Record<string, string>> = {
  ...Object.fromEntries([
    "model-observation.js", "app-ctx.js", "app-html.js", "app-i18n.js", "clock-text.js", "app-nav.js", "app-prefs.js", "app-route.js", "app-store.js", "app-themes.js", "first-look.js", "asset-url.js", "grapheme.js", "header-tools.js",
    "context-window.js", "effort-shown.js", "htm.module.js", "identity-color.js", "instance-nav.js", "list-row-strings.js", "machine-name.js", "owner-css.js", "preact-hooks.module.js", "preact.module.js", "read-stream.js", "reporting-tree.js",
    "side-panel.js", "side-rail.js", "strip-text.js", "text-size.js", "top-notice.js", "text-undo.js", "ui-confirm.js", "ui-dialog.js", "backdrop-press.js", "ui-menu.js", "ui-icons.js", "ui-states.js", "ui-toast.js", "usage-dialog.js", "usage-meter.js", "info-tip.js", "usage-agents.js", "usage-window.js",
    "view-roster-store.js", "view-strings.js", "acp-mode-shared.js", "idle-work.js",
  ].map(name => [name, JS])),
  "tokens.css": "text/css; charset=utf-8", "app.css": "text/css; charset=utf-8", "inter.woff2": "font/woff2", "office-cozy.png": "image/png",
  "office-guild.png": "image/png", "office-school.png": "image/png",
};
/** An asset kept below src/ui/shared/ rather than in it, by name. */
export const SHARE_ASSET_FILES: Readonly<Record<string, string>> = {
  "inter.woff2": join("fonts", "inter.woff2"), "office-cozy.png": join("office", "cozy.png"),
  "office-guild.png": join("office", "guild.png"), "office-school.png": join("office", "school.png"),
};
/** `/ui/js/<name>` → src/ui/<name>: the share page's own module and the Office's. */
export const SHARE_MODULES: readonly string[] = [
  "office-share-page.js", "fleet-office.js", "fleet-office-model.js", "fleet-office-skin.js", "fleet-office-zones.js", "fleet-office-store.js", "fleet-office-play.js",
  "fleet-office-editor.js", "fleet-office-layout.js", "fleet-office-pack.js", "fleet-office-overview.js", "fleet-office-carousel.js", "fleet-office-view.js",
  "fleet-org.js", "fleet-canvas-layout.js", "fleet-canvas-view.js", "fleet-traffic.js", "office-share-dialog.js", "share-tunnel.js", "fleet-office-levels.js", "fleet-office-card.js", "fleet-office-dialogue.js", "fleet-office-vehicles.js",
];

const cache = new Map<string, Buffer>();
const read = (file: string): Buffer | null => {
  const hit = cache.get(file);
  if (hit) return hit;
  try { const b = readFileSync(file); cache.set(file, b); return b; } catch { return null; }
};

/** A static file the share page loads, by its path on the share origin, or null (not one of them). */
export function officeShareStatic(path: string): { body: Buffer; type: string } | null {
  const asset = /^\/assets\/([A-Za-z0-9_.-]+)$/.exec(path);
  if (asset && Object.prototype.hasOwnProperty.call(SHARE_ASSETS, asset[1]!)) {
    const name = asset[1]!;
    const body = read(join(UI_DIR, "shared", SHARE_ASSET_FILES[name] ?? name));
    return body ? { body, type: SHARE_ASSETS[name]! } : null;
  }
  const mod = /^\/ui\/js\/([a-z0-9_-]+\.js)$/.exec(path);
  if (mod && SHARE_MODULES.includes(mod[1]!)) {
    const body = read(join(UI_DIR, mod[1]!));
    return body ? { body, type: JS } : null;
  }
  return null;
}

/** The page's policy: its own scripts, styles, pictures and reads; nothing inline, nothing framed, no form. */
export const OFFICE_SHARE_PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; "
  + "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The page itself: the same for every share of a look (the module reads the token from the address). */
export const OFFICE_SHARE_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>AgEnD Office</title>
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/assets/app.css">
<script type="module" src="/ui/js/office-share-page.js"></script>
</head>
<body>
<div id="app" class="app-root" data-share="1"></div>
<noscript><p class="noscript">This live Office view needs JavaScript.</p></noscript>
</body>
</html>
`;
/** #2715: the page in a share's look — "light" or "dark" on <html data-theme> (tokens.css's own switch); "auto": as it is. */
export function officeSharePage(theme: string): string {
  return theme === "light" || theme === "dark" ? OFFICE_SHARE_PAGE.replace('<html lang="en">', `<html lang="en" data-theme="${theme}">`) : OFFICE_SHARE_PAGE;
}
