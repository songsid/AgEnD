// #4946 CI: leaving Settings while it loads aborts the panel lease's fetch. loadAll must end quietly (null), not
// reject: an unhandled AbortError reached the page as a console error in the asset-cache smoke (m3314).
import { describe, it, expect } from "vitest";
import "./helpers/app-harness.js";
// @ts-expect-error product UI
import { loadAll } from "../src/ui/panel-settings.js";

const abortError = () => Object.assign(new Error("signal is aborted without reason"), { name: "AbortError" });

describe("Settings load under an ended lease", () => {
  it("an aborted read after the lease ended gives null, not a rejection", async () => {
    let alive = true;
    const lease = {
      current: () => alive,
      fetch: async (path: string) => {
        if (path === "/api/fleet") { alive = false; throw abortError(); }
        return { ok: true, status: 200, json: async () => (path === "/api/settings/schema" ? { provider_secrets: false } : {}) };
      },
    };
    await expect(loadAll(lease)).resolves.toBeNull();
  });

  it("a failed read while the lease is still current still rejects", async () => {
    const lease = { current: () => true, fetch: async () => { throw new TypeError("Failed to fetch"); } };
    await expect(loadAll(lease)).rejects.toThrow("Failed to fetch");
  });
});
