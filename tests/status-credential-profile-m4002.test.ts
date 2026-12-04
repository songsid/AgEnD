/**
 * M-4002 (Prism on #4659): the status frame's account field never fails the frame. An account the fleet cannot work out
 * is marked `credential_profile_unknown` (the usage panel then lists nobody for any login of that CLI), unlike a Windows
 * agent's, which is left out with no mark.
 */
import { expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";

it("the fleet says unknown, never a failed frame, when the account lookup throws", () => {
  const fm = Object.create(FleetManager.prototype) as any;
  fm.credentialProfileLabel = () => { throw new Error("stub without getCredentialProfileByInstance"); };
  expect(fm.statusCredentialProfile("room-x", "claude-code")).toEqual({ credential_profile_unknown: true });
  fm.credentialProfileLabel = () => "team-a";
  expect(fm.statusCredentialProfile("web-dev", "claude-code")).toEqual({ credential_profile: "team-a" });
  fm.credentialProfileLabel = () => null;
  expect(fm.statusCredentialProfile("grok-scout", "grok")).toEqual({ credential_profile: null });
}, 60_000);
