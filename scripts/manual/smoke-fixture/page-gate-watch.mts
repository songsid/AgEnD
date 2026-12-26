/**
 * What the page gate watches besides the pages' looks: CSP reports, an expected 404, and whether its fixed answers were asked for. No
 * fixture and no browser is imported here, so tests run it against stand-ins.
 */

const BINDING = "__uiGateCsp";
/**
 * Every CSP report of every document in this context, from the first navigation on. Call it before a page opens. The
 * listener is there before a document's own scripts, and each report leaves the page at once (a binding), so one on a
 * document that is navigated away from, the sign-in page for example, isn't lost.
 */
export async function watchCsp(ctx: { exposeBinding(name: string, fn: (source: unknown, line: string) => void): Promise<unknown>; addInitScript(script: { content: string }): Promise<unknown> }): Promise<string[]> {
  const reports: string[] = [];
  await ctx.exposeBinding(BINDING, (_source, line) => { reports.push(String(line).slice(0, 300)); });
  await ctx.addInitScript({ content: `document.addEventListener("securitypolicyviolation", (e) => { window.${BINDING}(location.pathname + ": " + e.violatedDirective + " " + (e.blockedURI || "")); });` });
  return reports;
}

/** A document whose own inline script breaks its CSP while it loads. The gate serves it and never links to it. */
export const CSP_CONTROL = { path: "/ui-gate-csp-control", policy: "default-src 'none'; script-src 'self'",
  html: "<!DOCTYPE html><title>CSP control</title><script>window.__ran = true</script>" } as const;
/**
 * The watch, checked in the context it watches: the control document is opened and left again, and its report must have
 * arrived. The control's own reports are then taken out. Returns whether there was one.
 */
export async function cspControl(ctx: { newPage(): Promise<any> }, base: string, reports: string[]): Promise<boolean> {
  const page = await ctx.newPage();
  await page.goto(base + CSP_CONTROL.path);
  await page.goto("about:blank");
  for (let i = 0; i < 40 && !reports.some((x) => x.startsWith(CSP_CONTROL.path)); i++) await new Promise((done) => setTimeout(done, 25));
  await page.close();
  const seen = reports.some((x) => x.startsWith(CSP_CONTROL.path));
  for (let i = reports.length - 1; i >= 0; i--) if (reports[i]!.startsWith(CSP_CONTROL.path)) reports.splice(i, 1);
  return seen;
}

/**
 * One address a page is expected to get a 404 from: it asks there whether something is installed. Takes the browser's
 * lines about exactly that address with exactly that status out of `errors`, from index `from` on (what this page added),
 * and says whether there was one. Any other line, address or status stays an error.
 */
export function takeExpected404(errors: string[], from: number, url: string): boolean {
  let seen = false;
  for (let i = errors.length - 1; i >= from; i--) {
    const at = errors[i]!.lastIndexOf(" @ "), where = errors[i]!.slice(at + 3).split("?")[0];
    if (at < 0 || where !== url || !/\bstatus of 404\b/.test(errors[i]!.slice(0, at))) continue;
    errors.splice(i, 1); seen = true;
  }
  return seen;
}

export interface FixedAnswer { name: string; is: (path: string) => boolean; type: "text/plain; charset=utf-8" | "application/json" | "text/html"; body: string; headers?: Record<string, string> }
export interface FixedAnswers {
  /** Forget what was asked for: before each case, or a hit in one case would vouch for the next. */
  reset(): void;
  /** The answers nobody has asked for since the last reset, by name. */
  missing(): string[];
}
/**
 * Fixed answers to some GET requests, given by the fixture's own server in front of the product's: one set in the browser
 * misses the page's requests once the app's service worker is active.
 */
export function fixAnswers(server: { listeners(event: string): unknown[]; removeAllListeners(event: string): unknown; on(event: string, fn: (...a: any[]) => void): unknown }, answers: FixedAnswer[]): FixedAnswers {
  const product = server.listeners("request") as Array<(...a: any[]) => void>, asked = new Set<string>();
  server.removeAllListeners("request");
  server.on("request", (req: any, res: any) => {
    const path = String(req.url).split("?")[0]!, hit = req.method === "GET" ? answers.find((a) => a.is(path)) : undefined;
    if (!hit) { for (const f of product) f.call(server, req, res); return; }
    asked.add(hit.name);
    res.writeHead(200, { "Content-Type": hit.type, "Cache-Control": "no-store", ...hit.headers }); res.end(hit.body);
  });
  return { reset: () => asked.clear(), missing: () => answers.map((a) => a.name).filter((n) => !asked.has(n)) };
}
