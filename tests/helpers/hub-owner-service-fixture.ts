/** Exercise the retained grant services directly in tests whose browser mutation routes were retired. */
import type { IncomingMessage } from "node:http";
import { HubCatalogService } from "../../src/hub/catalog.js";
import { HubGrantSearch } from "../../src/hub/grant-search.js";
import type { HubCore } from "../../src/hub/http/core.js";
import { HubSessions } from "../../src/hub/sessions.js";
import type { HubRequestContext } from "../../src/hub/types.js";
import { HubProtocolError } from "../../src/hub/validation.js";

type Browser = { cookie: string };
const statusByCode: Record<string, number> = {
  invalid: 400, denied: 403, revoked: 403, "not-found": 404, conflict: 409, stale: 409,
  backpressure: 429, unavailable: 503, uncertain: 503,
};

export function ownerServiceFixture(core: HubCore) {
  const sessions = new HubSessions(core), catalog = new HubCatalogService(core), finder = new HubGrantSearch(core);
  const run = async (browser: Browser, work: (ctx: HubRequestContext) => Promise<unknown>) => {
    const ctx = sessions.context({ headers: { cookie: browser.cookie } } as IncomingMessage);
    try {
      const json: any = await work(ctx);
      return { status: json?.reason === "limited" ? 429 : 200, json, text: JSON.stringify(json) };
    } catch (error) {
      const code = error instanceof HubProtocolError ? error.code : "unavailable";
      const status = code === "revoked" && !sessions.session(ctx.token) ? 401 : error instanceof HubProtocolError ? statusByCode[code] ?? 400 : 500;
      const json: any = { code };
      return { status, json, text: JSON.stringify(json) };
    }
  };
  return {
    grant: (browser: Browser, input: Parameters<HubCatalogService["grant"]>[1]) => run(browser, async ctx => ({ grant: await catalog.grant(ctx, input) })),
    preview: (browser: Browser, input: Parameters<HubCatalogService["previewGrant"]>[1]) => run(browser, ctx => catalog.previewGrant(ctx, input)),
    search: (browser: Browser, exposure: string, input: unknown) => run(browser, ctx => finder.search(ctx, exposure, input)),
    revoke: (browser: Browser, id: string, revision: number) => run(browser, async ctx => {
      await catalog.revokeGrant(ctx, id, revision);
      return { ok: true };
    }),
  };
}
