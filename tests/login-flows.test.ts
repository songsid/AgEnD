import { afterEach, describe, expect, it } from "vitest";
import {
  BACKEND_AUTH_CHECKS,
  checkAuthStatus,
  extractLoginHint,
  LOGIN_BACKEND_ALIASES,
  LOGIN_FLOWS,
  setAuthCheckRunnerForTests,
} from "../src/login-flows.js";

afterEach(() => setAuthCheckRunnerForTests(null));

describe("LOGIN_FLOWS table", () => {
  it("covers every remotely loggable backend with a command and success pattern", () => {
    expect(Object.keys(LOGIN_FLOWS).sort()).toEqual(
      ["antigravity", "claude-code", "codex", "grok", "kiro-cli"],
    );
    for (const flow of Object.values(LOGIN_FLOWS)) {
      expect(flow.command.length).toBeGreaterThan(0);
      expect(flow.successPattern).toBeInstanceOf(RegExp);
      expect(flow.timeoutMs).toBe(10 * 60 * 1000);
    }
  });

  it("routes every alias to a defined flow except the two install-only OpenCode backends", () => {
    for (const target of Object.values(LOGIN_BACKEND_ALIASES)) {
      if (target === "opencode" || target === "opencode2") {
        expect(LOGIN_FLOWS[target]).toBeUndefined();
        continue;
      }

      expect(LOGIN_FLOWS[target]).toBeDefined();
    }
    expect(LOGIN_BACKEND_ALIASES["opencode2"]).toBe("opencode2");
    expect(LOGIN_BACKEND_ALIASES["claude"]).toBe("claude-code");
    expect(LOGIN_BACKEND_ALIASES["kiro"]).toBe("kiro-cli");
    expect(LOGIN_BACKEND_ALIASES["agy"]).toBe("antigravity");
  });

  it("success patterns match the strings the CLIs actually print", () => {
    expect(LOGIN_FLOWS["codex"].successPattern.test("Successfully logged in.")).toBe(true);
    expect(LOGIN_FLOWS["grok"].successPattern.test("Login successful!")).toBe(true);
    expect(LOGIN_FLOWS["kiro-cli"].successPattern.test("Logged in successfully")).toBe(true);
    expect(LOGIN_FLOWS["claude-code"].successPattern.test("Login successful. Press Enter")).toBe(true);
    expect(LOGIN_FLOWS["antigravity"].successPattern.test("  ? for shortcuts")).toBe(true);
  });
});

describe("extractLoginHint", () => {
  it("captures a long joined OAuth URL and strips trailing punctuation", () => {
    const pane = "Open this link:\nhttps://example.com/oauth/authorize?client_id=abc&scope=x%20y&state=zzz.\nWaiting…";
    const hint = extractLoginHint(pane, {});
    expect(hint.url).toBe("https://example.com/oauth/authorize?client_id=abc&scope=x%20y&state=zzz");
    expect(hint.code).toBeNull();
  });

  it("captures the kiro one-time code next to the URL", () => {
    const pane = "Confirm the following code in the browser\nCode: ABCD-1234\nhttps://device.sso.example/start";
    const hint = extractLoginHint(pane, LOGIN_FLOWS["kiro-cli"]);
    expect(hint.url).toBe("https://device.sso.example/start");
    expect(hint.code).toBe("ABCD-1234");
  });

  it("returns nulls before the CLI has printed anything useful", () => {
    expect(extractLoginHint("starting login flow…", {})).toEqual({ url: null, code: null });
  });

  it("parses the live-captured codex 0.149 device-auth screen", () => {
    // Verbatim capture-pane -J output from `codex login --device-auth`.
    const pane = "\nWelcome to Codex [v0.149.0]\nOpenAI's command-line coding agent\n\n"
      + "Follow these steps to sign in with ChatGPT using device code authorization:\n\n"
      + "1. Open this link in your browser and sign in to your account\n"
      + "   https://auth.openai.com/codex/device\n\n"
      + "2. Enter this one-time code (expires in 15 minutes)\n"
      + "   677A-4BGJ6\n\n"
      + "Continue only if you started this login in Codex.";
    expect(extractLoginHint(pane, LOGIN_FLOWS["codex"])).toEqual({
      url: "https://auth.openai.com/codex/device",
      code: "677A-4BGJ6",
    });
  });

  it("captures grok's prefixed code form", () => {
    const hint = extractLoginHint("Visit https://accounts.x.ai/sign-in then enter code: QRST-1234", LOGIN_FLOWS["grok"]);
    expect(hint.code).toBe("QRST-1234");
  });

  it.each(["http://localhost:40475/t/session/", "http://127.0.0.1:1455/auth/callback",
    "https://localhost:1455/auth/callback", "https://127.0.0.1:1455/auth/callback"])(
    "Codex ignores %s and selects only its device endpoint", callback => {
      const pane = `${callback}\nhttps://example.com/help\nhttps://auth.openai.com/codex/device\nABCD-1234\n`;
      expect(extractLoginHint(pane, LOGIN_FLOWS.codex)).toEqual({
        url: "https://auth.openai.com/codex/device", code: "ABCD-1234",
      });
      expect(extractLoginHint(`${callback}\nABCD-1234`, LOGIN_FLOWS.codex).url).toBeNull();
    });

  it("waits for the Codex device code and rejects lookalike endpoints", () => {
    expect(extractLoginHint("https://auth.openai.com/codex/device\n", LOGIN_FLOWS.codex)).toEqual({ url: null, code: null });
    for (const url of ["https://auth.openai.com.evil.test/codex/device", "https://auth.openai.com/codex/device-other"]) {
      expect(extractLoginHint(`${url}\nABCD-1234`, LOGIN_FLOWS.codex).url).toBeNull();
    }
  });

  it("parses the sanitized live Codex 0.159.2 device-auth output", () => {
    const pane = "Welcome to Codex [v0.159.2]\nOpenAI's command-line coding agent\n\n"
      + "Follow these steps to sign in with ChatGPT using device code authorization:\n\n"
      + "1. Open this link in your browser and sign in to your account\n"
      + "   https://auth.openai.com/codex/device\n\n"
      + "2. Enter this one-time code (expires in 15 minutes)\n   TEST-CODE\n";
    expect(extractLoginHint(pane, LOGIN_FLOWS.codex)).toEqual({ url: "https://auth.openai.com/codex/device", code: "TEST-CODE" });
  });
});

describe("checkAuthStatus", () => {
  it("every flow declares a token-free auth check", () => {
    for (const flow of Object.values(LOGIN_FLOWS)) {
      expect(flow.authCheck?.argv.length).toBeGreaterThan(0);
    }
    // claude exits 0 whether or not it is logged in (live-verified), so its
    // check must also require the loggedIn marker in the output.
    expect(LOGIN_FLOWS["claude-code"].authCheck?.valid).toBeDefined();
  });

  it("maps exit 0 to valid and non-zero to invalid", async () => {
    setAuthCheckRunnerForTests(async () => ({ code: 0, output: "Logged in" }));
    expect(await checkAuthStatus(LOGIN_FLOWS["codex"].authCheck!)).toBe("valid");
    setAuthCheckRunnerForTests(async () => ({ code: 1, output: "Not logged in" }));
    expect(await checkAuthStatus(LOGIN_FLOWS["codex"].authCheck!)).toBe("invalid");
  });

  it("claude: exit 0 with loggedIn:false is invalid, loggedIn:true is valid", async () => {
    setAuthCheckRunnerForTests(async () => ({ code: 0, output: '{ "loggedIn": false }' }));
    expect(await checkAuthStatus(LOGIN_FLOWS["claude-code"].authCheck!)).toBe("invalid");
    setAuthCheckRunnerForTests(async () => ({ code: 0, output: '{ "loggedIn": true, "email": "x@y" }' }));
    expect(await checkAuthStatus(LOGIN_FLOWS["claude-code"].authCheck!)).toBe("valid");
  });

  it("opencode: auth list requires at least one configured credential", async () => {
    const check = BACKEND_AUTH_CHECKS.opencode;
    expect(check.argv).toEqual(["opencode", "auth", "list"]);
    setAuthCheckRunnerForTests(async () => ({ code: 0, output: "└  0 credentials" }));
    expect(await checkAuthStatus(check)).toBe("invalid");
    setAuthCheckRunnerForTests(async () => ({ code: 0, output: "└  1 credential" }));
    expect(await checkAuthStatus(check)).toBe("valid");
  });

  it("timeout kills and runner failures are unknown, not logged-out", async () => {
    setAuthCheckRunnerForTests(async () => ({ code: null, output: "" }));
    expect(await checkAuthStatus(LOGIN_FLOWS["grok"].authCheck!)).toBe("unknown");
    setAuthCheckRunnerForTests(async () => { throw new Error("spawn boom"); });
    expect(await checkAuthStatus(LOGIN_FLOWS["grok"].authCheck!)).toBe("unknown");
  });
});

describe("tunnelOk", () => {
  it("is set only on flows that need their terminal to finish: kiro-cli and claude-code (#1137)", () => {
    const tunnelable = Object.entries(LOGIN_FLOWS).filter(([, f]) => f.tunnelOk === true).map(([name]) => name);
    expect(tunnelable.sort()).toEqual(["claude-code", "kiro-cli"]);
  });

  it("device-code flows (codex, grok) never use a terminal, so never a public link (#1137)", () => {
    for (const name of ["codex", "grok"]) {
      expect(LOGIN_FLOWS[name]!.deviceAuth, name).toBe(true);
      expect(LOGIN_FLOWS[name]!.tunnelOk, name).toBeUndefined();
    }
  });

  it("grok 1.0.46's real login output yields its device URL and code, and its success line matches", () => {
    const pane = [
      "To sign in, open this URL in your browser:",
      "  https://accounts.x.ai/oauth2/device?user_code=ABCD-WXYZ",
      "  (Could not open browser automatically — open the URL above manually.)",
      "Confirm this code in your browser:",
      "  ABCD-WXYZ",
      "Only continue with a code you requested. Don't share it with anyone.",
      "Waiting for authorization...",
    ].join("\n");
    expect(extractLoginHint(pane, LOGIN_FLOWS["grok"]!)).toEqual({ url: "https://accounts.x.ai/oauth2/device?user_code=ABCD-WXYZ", code: "ABCD-WXYZ" });
    expect(LOGIN_FLOWS["grok"]!.successPattern.test(" Signed in as dev@example.com")).toBe(true);
    expect(LOGIN_FLOWS["grok"]!.successPattern.test("Login successful!")).toBe(true);   // grok 1.0.5
    expect(LOGIN_FLOWS["grok"]!.successPattern.test("Waiting for authorization...")).toBe(false);
  });

  it("never applies to a flow the browser terminal itself is not cleared for", () => {
    for (const [name, flow] of Object.entries(LOGIN_FLOWS)) {
      if (flow.tunnelOk) expect(flow.noShellEscape, name).toBe(true);
    }
  });
});

describe("claude-code: a sign-in code the server refuses (live-captured, claude 2.1.289)", () => {
  const failures = LOGIN_FLOWS["claude-code"]!.failures!;
  // What the pane held after a well-formed code was refused: the command printed this and exited 1.
  const REFUSED = [
    "Opening browser to sign in…",
    "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=x",
    "Paste code here if prompted > Login failed: Request failed with status code 400",
    "Pane is dead (status 1, Sun Oct  4 22:42:01 2026)",
  ].join("\n");
  // What it held after a MALFORMED code: the prompt stays open for another try, so this is not a failure.
  const INVALID = "Paste code here if prompted > Invalid code. Please make sure the full code was copied.";

  it("maps the refusal to words that say what to do, and suggests starting over", () => {
    const hit = failures.find(f => f.pattern.test(REFUSED));
    expect(hit?.suggest).toBe("relogin");
    expect(hit?.message).toMatch(/rejected/);
    expect(hit?.message).toMatch(/pasted more than once/);
    expect(hit?.message).toMatch(/\/login again/);
  });

  // claude 2.1.319 words the same refusal differently (live-captured in the preview): without a match it fell through to "the CLI ended, credentials unconfirmed".
  const REFUSED_319 = [
    "Opening browser to sign in…",
    "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=x",
    "Paste code here if prompted > Login failed: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.",
    "Pane is dead (status 1, Sat Nov  7 21:10:01 2026)",
  ].join("\n");

  it("maps claude 2.1.319's wording of the refusal the same way", () => {
    const hit = failures.find(f => f.pattern.test(REFUSED_319));
    expect(hit?.suggest).toBe("relogin");
    expect(hit?.message).toMatch(/rejected/);
    expect(hit?.message).toMatch(/\/login again/);
  });

  it("does not claim a failure for a code the CLI merely called invalid (it is still waiting)", () => {
    expect(failures.some(f => f.pattern.test(INVALID))).toBe(false);
  });

  it("does not match a successful login, or the bare prompt", () => {
    expect(failures.some(f => f.pattern.test("Login successful"))).toBe(false);
    expect(failures.some(f => f.pattern.test("Paste code here if prompted > "))).toBe(false);
  });
});
