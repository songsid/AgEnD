import { toVerify, byDesign, notApplicable, yes, type CliSpec } from "./cli-capability.js";

// Both npm majors provide "opencode". Install v2 privately so an update
// never replaces the executable selected by existing 1.x agents.
const install2 = 'OPENCODE_DISABLE_AUTOUPDATE=1 npm install --global=false --prefix "$HOME/.opencode/agend-v2" --no-save --no-audit --no-fund @opencode/cli@{version}';
const hostOnly = byDesign("OpenCode 2 is a Fleet host backend only (#5265).");
const hostOnlyLogin = notApplicable("Provider sign-in is managed inside OpenCode 2.");
export const OPENCODE2_SPEC = {
  id: "opencode2",
  host: {
    install: yes({ binary: "opencode2", command: install2.replace("{version}", "2.6.7") }),
    update: yes({ binary: "opencode2", command: install2 }),
    chatLogin: yes({ aliases: [], mode: "install-only" }),
    dashboardSignIn: hostOnlyLogin, structuredSignIn: hostOnlyLogin, firstRunSignIn: hostOnlyLogin,
    identity: hostOnlyLogin, namedAccounts: hostOnlyLogin, signOut: hostOnlyLogin, keepAlive: hostOnlyLogin,
    /** M-4553 (#5301): its own compactions are recorded in a transcript AgEnD reads (the soul.md reminder follows them). */
    transcriptCompactions: toVerify("Whether OpenCode 2's session database records its compactions (#5301) has not been checked."),
    accountCard: hostOnlyLogin, usage: notApplicable("Usage belongs to the selected provider."),
    authCheck: notApplicable("OpenCode 2 uses the provider selected in its own CLI."),
    idleSessionCheckpoint: yes(),
  },
  runtime: {
    provider: hostOnly, install: hostOnly, update: hostOnly, signIn: hostOnly, namedAccounts: hostOnly,
    signOut: hostOnly, accountRows: hostOnly, authStatus: hostOnly, identity: hostOnly, usage: hostOnly,
  },
} satisfies CliSpec;
