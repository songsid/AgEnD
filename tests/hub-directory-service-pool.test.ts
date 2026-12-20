import { describe, it, vi, expect } from "vitest";
import { createHubDirectory } from "../src/hub/directory/index.js";
import { ServicePool } from "../src/hub/directory/service-pool.js";
import { directoryCertificates, directoryCaFixture } from "./support/hub-directory-ca-fixture.js";

const open = async () => ({ healthy: vi.fn(() => true), close: vi.fn(async (_physical: boolean) => {}) });
describe("Hub service socket ownership", () => {
  it("keeps password binds separate, rechecks the user, rotates with the mount and drains", async () => {
    const certs = directoryCertificates();
    const f = await directoryCaFixture(certs.leaf, certs.ca, { person: true, requireBind: true });
    const mount = () => createHubDirectory({ realm: "corp", url: f.url, caPem: certs.ca, baseDn: "dc=example,dc=test",
      bindDn: "cn=reader,dc=example,dc=test", profile: "openldap" }, { bindPassword: "service-test" }, { poolServiceReads: true });
    const d = mount(), other = mount();
    try {
      for (let i = 0; i < 2; i++) {
        const login = await d.signIn("alice", "user-test");
        if (!login.ok) throw new Error(login.reason);
        expect(await d.checkEligibility(login.person.key)).toMatchObject({ eligible: true });
      }
      expect(f.binds.map(b => b.dn.split(",")[0])).toEqual(["cn=reader", "uid=alice", "uid=alice"]);
      expect(f.searches).toHaveLength(6);
      expect(f.connections()).toBe(3);
      await other.signIn("alice", "user-test");
      expect(f.connections()).toBe(5);
      await d.close(); await other.close();
      await vi.waitFor(() => expect(f.sockets.size).toBe(0));
    } finally { await d.close(); await other.close(); await f.close(); certs.cleanup(); }
  });
  it("leases exclusively, refuses saturation and retains at most four idle sessions", async () => {
    const pool = new ServicePool<Awaited<ReturnType<typeof open>>>();
    const all = await Promise.all(Array.from({ length: 32 }, () => pool.take(open)));
    await expect(pool.take(open)).rejects.toThrow();
    await Promise.all(all.map(x => pool.release(x, false)));
    expect(all.filter(x => !x.close.mock.calls.length)).toHaveLength(4);
    const a = await pool.take(open), b = await pool.take(open);
    expect(a).not.toBe(b);
    await pool.release(a, true); expect(a.close).toHaveBeenCalledWith(true);
    await pool.close(); await pool.release(b, false);
    expect(all.every(x => x.close.mock.calls.length === 1)).toBe(true);
    await expect(pool.take(open)).rejects.toThrow();
  });
  it("retires a regularly reused service 120 seconds after opening, not after its last release", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);
    const pool = new ServicePool<Awaited<ReturnType<typeof open>>>();
    try {
      const first = await pool.take(open);
      await pool.release(first, false);
      // Each gap is shorter than the idle timeout. Only the absolute age expires.
      for (const age of [20_000, 40_000, 60_000, 80_000, 100_000, 119_999]) {
        clock.mockReturnValue(5_000 + age);
        const reused = await pool.take(open);
        expect(reused).toBe(first);
        await pool.release(reused, false);
      }
      expect(first.close).not.toHaveBeenCalled();
      clock.mockReturnValue(125_000);
      const next = await pool.take(open);
      expect(next).not.toBe(first);
      expect(first.close).toHaveBeenCalledOnce();
      expect(first.close).toHaveBeenCalledWith(true);
      await pool.release(next, false);
    } finally {
      await pool.close();
      clock.mockRestore();
      vi.useRealTimers();
    }
  });
  it("discards a broken idle service before dispatch, expires idle leases and never retries failed opens", async () => {
    vi.useFakeTimers();
    try {
      const pool = new ServicePool<Awaited<ReturnType<typeof open>>>();
      const first = await pool.take(open);
      await pool.release(first, false);
      first.healthy.mockReturnValue(false);
      const next = await pool.take(open);
      expect(first.close).toHaveBeenCalledOnce();
      await pool.release(next, false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(next.close).toHaveBeenCalledOnce();
      const fail = vi.fn(async () => { throw new Error("TLS"); });
      await expect(pool.take(fail)).rejects.toThrow("TLS");
      expect(fail).toHaveBeenCalledOnce();
      await pool.close();
    } finally { vi.useRealTimers(); }
  });
});
