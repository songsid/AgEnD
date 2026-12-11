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

it.each([
  ["hunterPassword2024!", "other"],
  ["mypassword123", "alnum"],
  ["abcAccess Token99", "has spaces"],
  ["Password2024", "alnum"],
  ["Password", "alnum"],
  ["Password:", "other"],
  ["Account IDAPI Token", "has spaces"],
  ["abcAPI Token99Access Key ID101", "has spaces"],
  ["api tokencfat_syntheticaccess key id101", "has spaces"],
  ["API TokentestAPI Tokenfixture", "has spaces"],
])("keeps dictionary words inside a credential as one value (%s)", (raw, shape) => {
  expect(inspectAgentSecret(raw)).toEqual([{ number: 1, kind: "value", length: raw.length, class: shape }]);
  expect({ ...splitAgentSecret(raw, "#1=value") }).toEqual({ value: raw });
});

it("splits the glued Traditional Chinese Cloudflare R2 credential labels", () => {
  const token = "cfat_fixture_Password";
  const access = "0123456789abcdef0123456789abcdef";
  const secret = "0".repeat(64);
  const raw = `權杖值 ${token}存取金鑰識別碼 ${access}秘密存取金鑰 ${secret}`;
  expect(inspectAgentSecret(raw)).toEqual([
    { number: 1, kind: "label", label: "權杖值" },
    { number: 2, kind: "value", length: token.length, class: "base64url", marker: "cfat_" },
    { number: 3, kind: "label", label: "存取金鑰識別碼" },
    { number: 4, kind: "value", length: access.length, class: "hex" },
    { number: 5, kind: "label", label: "秘密存取金鑰" },
    { number: 6, kind: "value", length: secret.length, class: "digits" },
  ]);
  expect({ ...splitAgentSecret(raw, "#2=token,#4=access_key_id,#6=secret_access_key") }).toEqual({
    token, access_key_id: access, secret_access_key: secret,
  });
});

it("recognizes explicit labels while keeping generic dictionary words inside their values", () => {
  const raw = "Username\ntest-user\nPassword: hunterPassword2024!\nAccess Token: abcAccess Token99\nCustom： fixture-value";
  expect(inspectAgentSecret(raw, ["Custom"]).filter(row => row.kind === "label").map(row => row.label))
    .toEqual(["Username", "Password", "Access Token", "Custom"]);
  expect({ ...splitAgentSecret(raw, "#4=password,#6=token,#8=custom", ["Custom"]) }).toEqual({
    password: "hunterPassword2024!", token: "abcAccess Token99", custom: "fixture-value",
  });
});
