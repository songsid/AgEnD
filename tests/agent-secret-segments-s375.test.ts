import { expect, it } from "vitest";
import { inspectAgentSecret, splitAgentSecret } from "../src/agent-secret-segments.js";

it("recognizes glued provider labels and exposes only structural information", () => {
  const raw = "Account IDabcdef0123S3 Access Key ID123456789S3 Secret Access Keysample_token123API Tokencfat_synthetic";
  expect(inspectAgentSecret(raw)).toEqual([
    { number: 1, kind: "label", label: "Account ID" },
    { number: 2, kind: "value", length: 10, class: "hex" },
    { number: 3, kind: "label", label: "S3 Access Key ID" },
    { number: 4, kind: "value", length: 9, class: "digits" },
    { number: 5, kind: "label", label: "S3 Secret Access Key" },
    { number: 6, kind: "value", length: 15, class: "base64url" },
    { number: 7, kind: "label", label: "API Token" },
    { number: 8, kind: "value", length: 14, class: "base64url", marker: "cfat_" },
  ]);
  expect({ ...splitAgentSecret(raw, "#2=account_id,#4=access_key_id,#6=secret_access_key,#8=token") }).toEqual({
    account_id: "abcdef0123", access_key_id: "123456789", secret_access_key: "sample_token123", token: "cfat_synthetic",
  });
});

it("does not print unknown labels or values or accept labels or patterns as selectors", () => {
  const raw = "Private label: not_a_public_marker\nEndpoint: https://example.invalid";
  const hints = JSON.stringify(inspectAgentSecret(raw));
  for (const privateText of ["Private label", "not_a_public_marker", "example.invalid"]) expect(hints).not.toContain(privateText);
  expect(hints).not.toContain('"marker"');
  for (const map of ["^Private=value", "#1=raw", "#3=endpoint", "#1=a,#1=b", "#1=a,#2=a"]) {
    expect(() => splitAgentSecret(raw, map)).toThrow("invalid_value");
  }
  expect({ ...splitAgentSecret("  one_segment  ", "#1=value") }).toEqual({ value: "one_segment" });
});
