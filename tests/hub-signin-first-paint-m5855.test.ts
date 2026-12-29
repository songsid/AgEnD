/** M-5855: the Hub's sign-in card used to be drawn first and styled after: its style sheets were linked by the page once it was on the screen. */
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { HUB_SHELL_ENTRY_TO, serveHubWorkspaceShell, withHubSheets } from "../src/web-api.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

let hub: any, clients: any; const pages: AppPage[] = [];
beforeAll(async () => { const p = page({ url: "https://hub.example.org/ui/hub" }); hub = await import("/ui/js/panel-hub.js" as string); clients = await import("/ui/js/hub-client.js" as string); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0).reverse()) { await p.unmount(); p.restore(); } clients.setHubClient(null); hub.resetHubSession(); vi.restoreAllMocks(); delete (globalThis as any).fetch; });

function shell(): string {
  let body = ""; serveHubWorkspaceShell({ setHeader() {}, writeHead() {}, end(b?: string) { body = String(b ?? ""); }, headersSent: false } as never, { name: "Team Hub", deviceGate: true });
  return body;
}
/** The shell's style sheets, in order: file name (without the version in the path) and mark. */
const sheets = (html: string) => [...html.slice(0, html.indexOf("</head>")).matchAll(/<link rel="stylesheet" href="([^"]+)"([^>]*)>/g)].map(m => ({ href: m[1]!, name: m[1]!.split("/").at(-1)!, mark: m[2]!.trim() }));
/** The Hub's page, signed out, in a document that has the shell's sheets (without the version in their address: the modules here have none in theirs). */
async function open(session: object, dataset: Record<string, string>) {
  const p = page({ url: "https://hub.example.org/ui/hub", storage: { agend_lang: "en", agend_tour_done: "1" } }); pages.push(p);
  const doc = p.window.document as any, asked: string[] = []; Object.assign(doc.body.dataset, dataset);
  for (const s of sheets(shell())) { const link = doc.createElement("link"); link.setAttribute("rel", "stylesheet"); link.setAttribute("href", s.href.replace(/\/v-[^/]+\//, "/")); const mark = /^([\w-]+)="1"$/.exec(s.mark); if (mark) link.setAttribute(mark[1]!, "1"); doc.head.appendChild(link); }
  const fetchImpl = async (path: string) => { asked.push(path); return { ok: true, status: 200, headers: { get: () => null }, json: async () => (path.startsWith("/hub/v1/bootstrap") ? { session } : {}) }; };
  (globalThis as any).fetch = fetchImpl; clients.setHubClient(clients.createHubWebClient({ fetchImpl }));
  const firstCard: string[] = [], links = () => (doc.head.querySelectorAll("link") as any[]).map(l => l.getAttribute("href")), before = links();
  await p.mount(h(hub.HubWorkspace, {}));
  for (let i = 0; i < 250 && !firstCard.length; i++) { await settle(1); const card = p.root.querySelector(".hub-signin-card"); if (card) firstCard.push(card.textContent ?? ""); }
  await settle(10);
  return { p, asked, before, after: links(), firstCard: firstCard[0] ?? "" };
}

it("the Hub's page has every sheet of its sign-in card in the head, before its entry, and asks for the font", () => {
  const html = shell(), names = sheets(html).map(s => s.name);
  expect(names).toEqual(["tokens.css", "app.css", "loading.css", "hub-signin.css", "hub.css", "hub-owner.css", "hub-chat.css"]);
  for (const name of names) expect(existsSync(`src/ui/shared/${name}`), name).toBe(true);
  // One version for the preloaded font and for the sheet that uses it, else it is loaded twice.
  const font = /<link rel="preload" href="([^"]+)\/inter\.woff2" as="font" type="font\/woff2" crossorigin>/.exec(html);
  expect(font?.[1]).toBe(sheets(html)[0]!.href.replace("/tokens.css", ""));
  expect(html).toContain(HUB_SHELL_ENTRY_TO.replace('<script type="module" src="/assets/', "").replace('"></script>', ""));
});
it("the sheets go in whatever line ending the page's file has", () => {
  const lf = readFileSync("src/ui/app.html", "utf-8").replace(/\r\n/g, "\n");
  for (const file of [lf, lf.replace(/\n/g, "\r\n")]) {
    expect(sheets(withHubSheets(file)).map(s => s.name)).toEqual(["tokens.css", "app.css", "loading.css", "hub-signin.css", "hub.css", "hub-owner.css", "hub-chat.css"]);
    expect(withHubSheets(file)).toContain('/assets/inter.woff2" as="font"');
  }
});
it("the page links none of them a second time", async () => {
  const f = await open({ signedIn: false, hub: { name: "Team Hub" } }, {});
  expect(f.firstCard).toContain("Sign in"); expect(f.before).toHaveLength(7); expect(f.after).toEqual(f.before);
});
it("the card names this browser's account from its first drawing on, and asks for nothing more", async () => {
  const f = await open({ signedIn: false, hub: { name: "Team Hub" }, device: { login: "anna" } }, { hubGate: "1" });
  expect(f.firstCard).toContain("This browser is registered for anna."); expect(f.asked).toEqual(["/hub/v1/bootstrap"]);
});
it("an answer without an account, or a Hub without email verification, draws the card without the line", async () => {
  const f = await open({ signedIn: false, hub: { name: "Team Hub" } }, { hubGate: "1" });
  expect(f.firstCard).toContain("Sign in"); expect(f.p.root.textContent).not.toContain("registered for");
  await pages.pop()!.unmount(); hub.resetHubSession(); f.p.restore();
  const g = await open({ signedIn: false, hub: { name: "Team Hub" }, device: { login: "anna" } }, {});
  expect(g.firstCard).toContain("Sign in"); expect(g.p.root.textContent).not.toContain("registered for");
});
