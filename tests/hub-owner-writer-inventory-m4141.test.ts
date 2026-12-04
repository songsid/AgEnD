import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Include literal paths, split path builders, and callers using shared storage or update helpers.
const authorityReference =
  /hub\/hub\.sqlite|hub\/floors\/|hub\/keys\/|\bSERVER_SET\b|HubFileVersionFloor|createHubWebAddressSettingsOperation|createHubMemberAddressSettingsOperation|sealHubInitialization|provisionHubIdentity|takeHubOwnerLease|createHubInitializer|createHubSettingsWriter|join\([^\n]*"hub",\s*"(keys|floors|hub\.sqlite)"|\b(?:walkScope|takeSnapshot|restoreHome)\b/;

const inventory = {
  "export-import.ts": "Hub imports and full exports hold the lease. Archive copy excludes the lock files.",
  "fleet-manager.ts": "Same-process settings writer and runtime composition",
  "hub/compose/member.ts": "Independent member-side state uses the shared floor class",
  "hub/compose/server.ts": "Serving owner drains the DB and other writers before releasing the lease",
  "hub/compose/storage.ts": "Layout and key creation helpers for the serving owner",
  "hub/http/deps.ts": "Type-only reference",
  "hub/http/schema.ts": "Writes through the serving DB",
  "hub/init/cli.ts": "CLI takes the state lease before initialization",
  "hub/init/identity.ts": "Initializer's issuer and TLS implementation",
  "hub/init/initializer.ts": "Confirmed initializer takes the lease before writing the first receipt",
  "hub/init/types.ts": "Type-only reference",
  "hub/init/web.ts": "Setup invokes the confirmed initializer",
  "hub/initialization.ts": "Reads sealed identity material",
  "hub/owner-lease.ts": "Creates and owns the lock inode",
  "hub/owner-protocol.ts": "Writes the protocol row only under a verified native server DB lease",
  "hub/server-state-paths.ts": "Built-in-only authority path and presence checks",
  "hub/settings-commit.ts": "Borrows the same-process lease or takes an offline lease for the synchronous commit",
  "hub/settings-directory-recovery.ts": "Cold participant takes the lease before opening another connection",
  "hub/settings-member-address.ts": "Journaled writer behind settings-commit",
  "hub/settings-web-address.ts": "Journaled writer behind settings-commit",
  "hub/tls.ts": "Reads server identity and provisions keys for the confirmed initializer",
  "hub/version-floor.ts": "Durable floor primitive used by the server and cold recovery",
  "update-forward.ts": "Snapshot walks the scoped tree after writer drain",
  "update-goback.ts": "Snapshot comparison and shared restore entry point",
  "update-restore.ts": "Restore after the update drain also takes the owner lease when Hub data is present",
  "update-rollback.ts": "Shared restore entry point after writer drain",
  "update-snapshot.ts": "Skips lock files before opening or inspecting their contents",
};

it("classifies each reference to Hub authority files and their writer entry points", () => {
  const found = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter(path => path.endsWith(".ts") && authorityReference.test(readFileSync(join("src", path), "utf8")))
    .map(path => path.replaceAll("\\", "/"))
    .sort();
  expect(found).toEqual(Object.keys(inventory).sort());
});
