import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";

// M-5028: the fleet-admin gate of a ClassicBot room counts an admin listed on any same-platform connection.
function fleetWith(channels: unknown[]) {
  const fm = new FleetManager(mkdtempSync(join(tmpdir(), "m5028-"))) as any;
  fm.fleetConfig = { channels, instances: {} };
  return fm;
}

const fleet = (users: string[]) => ({ id: "discord", type: "discord", access: { mode: "open", allowed_users: users } });
const classicDiscord = { id: "classic-discord", type: "discord", access: { mode: "locked", allowed_users: [] } };

describe("M-5028: the ClassicBot room's fleet admin", () => {
  it("allows an admin listed only on a sibling Discord connection (a ClassicBot on another server)", () => {
    const fm = fleetWith([fleet(["admin"]), classicDiscord]);
    expect(fm.classicFleetAdminGate("admin", ["classic-discord", "discord"])).toBe("ok");
  });

  it("denies a non-admin when some connection lists admins", () => {
    const fm = fleetWith([fleet(["admin"]), classicDiscord]);
    expect(fm.classicFleetAdminGate("someone", ["classic-discord", "discord"])).toBe("denied");
  });

  it("says 'disabled' (no admins configured) only when every same-platform list is empty", () => {
    const fm = fleetWith([fleet([]), classicDiscord]);
    expect(fm.classicFleetAdminGate("admin", ["classic-discord", "discord"])).toBe("disabled");
  });

  it("does not count another platform's admins: a Telegram admin is not asked here", () => {
    const telegram = { id: "telegram", type: "telegram", access: { mode: "locked", allowed_users: ["tg-admin"] } };
    const fm = fleetWith([fleet([]), classicDiscord, telegram]);
    expect(fm.contactAdminAdapterIds({ id: "classic-discord", type: "discord" })).toEqual(["classic-discord", "discord"]);
    expect(fm.classicFleetAdminGate("tg-admin", ["classic-discord", "discord"])).toBe("disabled");
  });

  it("ignores a connection with no config and denies when none is configured at all", () => {
    const fm = fleetWith([fleet(["admin"])]);
    expect(fm.classicFleetAdminGate("admin", ["unknown-connection"])).toBe("denied");
    expect(fm.classicFleetAdminGate("admin", ["unknown-connection", "discord"])).toBe("ok");
  });
});
