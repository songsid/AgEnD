/**
 * The `hub` knowledge skills — the AgEnD Hub from the user's side. M-5479: three of them, so that one read is small: `hub`
 * (using a Hub), `hub-share-agents` (connecting a Fleet and sharing its agents) and `hub-admin` (running a Hub). Like the web-dashboard
 * skill it is published on demand to General, workers and ClassicBot rooms, and it must not drift from the code: its
 * numbers are the code's, every label it quotes is a string the UI has, its index points at real sections, and it
 * carries no company specifics (addresses, directory names, accounts).
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { GENERAL_SKILL_NAMES } from "../src/general-role.js";
import { AGENT_WHATS_NEW } from "../src/agent-whats-new.js";
import { GRANT_MAX_MS } from "../src/hub/catalog.js";
import { enrolmentCreate } from "../src/hub/enrolment-code.js";
import { HUB_EXPOSURE_MAX } from "../src/hub/member/exposures.js";
import { HUB_MAX_FLEETS } from "../src/hub/store.js";
import { hubPilotTrustSettings } from "../src/hub-pilot-trust-settings.js";

const NAMES = ["hub", "hub-share-agents", "hub-admin"] as const; type Name = typeof NAMES[number];
const pathOf = (name: Name) => join(process.cwd(), `src/general-knowledge/skills/${name}/SKILL.md`);
const SKILLS = Object.fromEntries(NAMES.map(name => [name, readFileSync(pathOf(name), "utf8")])) as Record<Name, string>;
/** All three, for what must be true wherever it is said. */
const SKILL = NAMES.map(name => SKILLS[name]).join("\n");
/** A skill with its hard line wraps removed: a label or sentence that wraps is still one label. */
const flat = (text: string) => text.replace(/\s*\n\s*/g, " "), FLAT = flat(SKILL), ADMIN = flat(SKILLS["hub-admin"]), SHARE = flat(SKILLS["hub-share-agents"]);
const UI = join(process.cwd(), "src/ui");
const SOURCES = readdirSync(UI).filter(f => f.endsWith(".js")).map(f => readFileSync(join(UI, f), "utf8")).join("\n");
const source = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

describe("the hub skills", () => {
  it.each(NAMES)("%s has the skill frontmatter, for General, workers and ClassicBot agents, and is far below the 128 KiB a file may have", (name) => {
    const m = SKILLS[name].match(/^---\n([\s\S]*?)\n---\n/);
    expect(m, "frontmatter").toBeTruthy();
    const fm = parseDocument(m![1]!).toJS() as { name: string; description: string; roles: string[] };
    expect(fm.name).toBe(name);
    expect(fm.description.length).toBeGreaterThan(40);
    expect(fm.description.length).toBeLessThan(420);
    expect(fm.roles).toEqual(["general", "worker", "classic"]);
    expect(GENERAL_SKILL_NAMES).toContain(name);
    expect(Buffer.byteLength(SKILLS[name])).toBeLessThan(64 * 1024);
    // Each names the two others, in its description (what an agent chooses by) and in its text.
    for (const other of NAMES.filter(n => n !== name)) { expect(fm.description).toMatch(new RegExp(`load ${other}[;.]`)); expect(SKILLS[name]).toContain(`| \`${other}\` | `); }
  });

  it("are published to a worker's native skill directory, as one SKILL.md each", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agend-skill-hub-data-")), work = mkdtempSync(join(tmpdir(), "agend-skill-hub-work-"));
    try {
      const fm = new FleetManager(dataDir);
      (fm as any).fleetConfig = {};
      (fm as any).syncRoleSkills(work, "claude-code", "worker", join(process.cwd(), "src/general-knowledge"));
      for (const name of NAMES) {
        const published = join(work, `.claude/skills/${name}/SKILL.md`);
        expect(existsSync(published), "published to the worker").toBe(true);
        expect(readFileSync(published, "utf8")).toBe(SKILLS[name]);
        expect((fm as any).readManagedSkillRoles(pathOf(name))).toEqual(["general", "worker", "classic"]);
      }
    } finally { rmSync(dataDir, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); }
  });

  const SECTIONS: Record<Name, string[]> = {
    hub: ["What the Hub is", "Signing in to the Hub", "Connecting your own AI app", "Asking an agent", "Agents in a Hub room", "Rooms and the Hub assistant", "Teams", "Limits", "Not available yet", "Personal agents", "Troubleshooting"],
    "hub-share-agents": ["Connecting a Fleet", "Held, refused and queued connections", "Sharing agents", "Who may ask", "Connection compatibility", "Limits", "Troubleshooting", "Agent introductions"],
    "hub-admin": ["Setting up a Hub", "Changing the Hub's address", "Other addresses, and opening the Hub from outside", "Changing the Fleet connection address", "Letting members join", "Join codes", "Group permissions", "Roles and permissions", "Room assistant administration",
      "Fleet version reports", "Administration", "Fleet versions", "Config keys", "Limits", "Troubleshooting"],
  };
  const heads = (name: Name) => [...SKILLS[name].matchAll(/\n## (.+)\n/g)].map(m => m[1]!);
  it.each(NAMES)("%s has its sections, and an index that points at each of them", (name) => {
    expect(heads(name).sort()).toEqual(["How to use this skill", "Index", ...SECTIONS[name]].sort());
    const anchors = [...SKILLS[name].matchAll(/\]\(#([a-z0-9-]+)\)/g)].map(m => m[1]!), slug = (h: string) => h.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");
    expect(anchors.filter(a => !heads(name).map(slug).includes(a))).toEqual([]);
    const index = SKILLS[name].slice(SKILLS[name].indexOf("\n## Index\n"), SKILLS[name].indexOf("\n## ", SKILLS[name].indexOf("\n## Index\n") + 5));
    expect(SECTIONS[name].filter(h => !index.includes(`(#${slug(h)})`)), "a section the index does not lead to").toEqual([]);
  });
  it("a section that one of them sends the reader to is in the skill it names", () => {
    const sent = NAMES.flatMap(name => [...flat(SKILLS[name]).matchAll(/\*\*([^*]+)\*\* in the `(hub[a-z-]*)` skill/g)].map(m => [m[1]!, m[2]!] as const));
    expect(sent.length).toBeGreaterThan(2);
    expect(sent.filter(([section, name]) => !heads(name as Name).includes(section))).toEqual([]);
    for (const name of ["hub-share-agents", "hub-admin"] as const) expect(flat(SKILLS[name])).toContain("listed in the `hub` skill under **Not available yet**");
  });

  it("its numbers are the code's", () => {
    const d = enrolmentCreate.parse({ scope: { kind: "directory" } });
    expect([d.expires, d.maxUses, d.perPersonFleets]).toEqual(["today", 30, 1]);
    const ok = (v: unknown) => enrolmentCreate.safeParse({ scope: { kind: "directory" }, ...(v as object) }).success;
    expect([ok({ maxUses: 200 }), ok({ maxUses: 201 }), ok({ perPersonFleets: 8 }), ok({ perPersonFleets: 9 })]).toEqual([true, false, true, false]);
    expect([ok({ expires: "1h" }), ok({ expires: "7d" }), ok({ expires: "30d" })]).toEqual([true, true, false]);
    expect(FLAT).toContain("**Maximum Fleets:** 1–200, 30 by default.");
    expect(FLAT).toContain("**Fleets per person:** 1–8, 1 by default.");
    expect(FLAT).toContain("In 1 hour, End of today (the default), or In 7 days");
    // 8 live codes and 10 per hour: the limits the code enforces and the sentences the page shows for them.
    const codes = source("src/hub/enrolment-code.ts");
    expect(codes).toMatch(/=== "live"\)\.length >= 8/);
    expect(codes).toMatch(/now - 3600000\)\.length >= 10/);
    expect(FLAT).toContain("At most 8 join codes can be live. End one before creating another.");
    expect(FLAT).toContain("At most 10 join codes can be created in one hour. Try again later.");
    expect(codes).toMatch(/- 7 \* 86400000/);   // ended codes stay listed for 7 days
    expect(FLAT).toContain("ended codes stay listed for 7 days");
    expect(HUB_EXPOSURE_MAX).toBe(64);
    expect(FLAT).toContain(`| Agents one Fleet can share | ${HUB_EXPOSURE_MAX} `);
    const join_ = source("src/hub/join/service.ts");
    expect(join_).toMatch(/outerDeadline = now \+ 600_000/);     // one attempt: 10 minutes
    expect(join_).toMatch(/expiresAt: now \+ 600_000/);          // an individual invitation: 10 minutes
    expect(HUB_MAX_FLEETS).toBe(256);
    expect(FLAT).toContain(`| Fleets connected to one Hub | ${HUB_MAX_FLEETS} |`);
    expect(FLAT).toContain("| One connection attempt | 10 minutes |");
    expect(FLAT).toContain("| An individual invitation | valid 10 minutes |");
    expect(source("src/ui/hub-join-queue.js")).toMatch(/mine\.attempts >= 9/);   // the first try plus 8 retries
    expect(FLAT).toContain("| Queue retries when the Hub is busy | 8 |");
    expect(GRANT_MAX_MS / 86_400_000).toBe(90);
    expect(FLAT).toContain("capped at 90 days server-side");
  });

  it("every label it quotes is a string the UI has", () => {
    const labels = ["Sign in to the Hub", "Account", "Password", "Sign in", "Sign in and connect Fleet", "That account and password didn't work. If you're sure they're right, ask your Hub administrator.",
      "Let members connect Fleets", "Allow organization-account Fleet connections", "Who can connect a Fleet", "Edit the allowed list", "Chat with agents", "Share agents",
      "Tell members how to connect", "Copy these instructions", "Finish step 2 first.", "Turn off", "Keep on", "Add by distinguished name", "Individual invitations",
      "Link with key fingerprint (Advanced)", "Edit AD connection", "Create join code", "Valid until", "Maximum Fleets", "Who can use it",
      "Anyone in the organization directory", "One AD group", "Use the group's distinguished name", "Find group", "Fleets per person",
      "Recent connections", "End this code now", "End this join code?", "This code cannot be used again.", "Fleets already connected are unchanged.",
      "Expired", "Used up", "Hub address", "Join code included.", "Looking up the Hub…", "Fleet name", "Sign in with organization account", "Go to the confirm card",
      "Connected. You can close this tab.", "Reconnect", "Remove this connection", "Other ways", "Allow this fleet to connect to a Hub", "Hub membership",
      "Connection needs attention", "Recover this connection", "Cancel connection", "Check again", "Open Hub", "Replace saved Hub identity",
      "Shared agents", "Waiting for your confirmation", "Shared: Hub questions go to this agent's own conversation.", "Don't share it", "Share again",
      "This Fleet has no agents to share yet.", "Sharing paused", "Sharing stopped on the Hub", "Who may ask",
      // M-4206: the owner controls in Fleet Settings → Hub (slices 3–4).
      "Shared · nobody may ask yet", "Allow someone to ask…", "Access lasts", "Extend", "Remove", "Apply", "Discard", "Pause sharing", "Resume sharing",
      "Recent questions", "Show usage level to askers", "People can add it to rooms", "Include members of nested groups", "Remove from room",
      "允許他人提問…", "其他人可以把它加入房間", "包含巢狀群組的成員",
      "Chats", "New chat", "Waiting for the owner's Fleet", "At the owner's fleet", "Answered", "Not answered", "Outcome unknown",
      "Open on the Hub", "Connect a Fleet", "People excluded", "What this change does", "Turn on and save", "Turn off", "Resume", "Paused",
      "Your account can sign in, but no actions are allowed yet.", "從房間移除", "Connected Fleets", "Organization sign-in name", "Create invitation", "Copy invitation",
      "Advanced: connect with a pairing code", "Notices", "Acknowledge", "This Hub", "Hub name", "Set up a Hub", "Set up on this computer",
      "Test connection and review", "Create Hub", "Open Hub sign-in", "Checking whether the Hub is ready…", "Only Hub administrators can see this",
      "已帶入加入碼。", "讓成員連接 Fleet", "以組織帳號登入", "恢復這次連接", "個別邀請", "停止分享", "分享的 Agent", "登入 Hub", "Hub 位址", "加入碼",
      "This Hub uses a self-signed test certificate", "Certificate fingerprint", "Show the full fingerprint", "Trust this Hub and continue", "Trust again and continue",
      "Allow trusting a Hub with a self-signed certificate (for testing)", "信任這個 Hub 並繼續", "重新信任並繼續", "允許信任自簽憑證的 Hub（測試用）",
      // #3776: the colleague-join card's link to the full group editor, and the uncertain card's Check again (zh).
      "Edit the allowed list", "編輯允許清單", "再次檢查", "My AI apps", "Connect your app", "Hub MCP address", "Copy setup prompt", "Disconnect", "Let people connect their own AI apps", "Allow AI apps to read and post"];
    const notQuoted = labels.filter(l => !FLAT.includes(l)), notInUi = labels.filter(l => !SOURCES.includes(l));
    expect(notQuoted, "listed here but not in the skill").toEqual([]);
    expect(notInUi, "quoted by the skill but not a UI string").toEqual([]);
    // The CLI commands it names are the CLI's.
    const cli = source("src/cli.ts");
    expect(cli).toContain('program.command("hub")');
    expect(cli).toContain('hub.command("handoff")');
    for (const c of ["`agend hub init`", "`agend hub handoff`"]) expect(FLAT).toContain(c);
  });

  it("names only config keys the fleet reads, and marks what is not built", () => {
    const manager = source("src/fleet-manager.ts");
    for (const key of ["hub.enabled", "hub_member.enabled"]) expect(SKILL).toContain(`\`${key}\``);
    expect(manager).toContain("raw?.hub?.enabled === true || raw?.hub_member?.enabled === true");
    const notYet = SKILLS.hub.slice(SKILLS.hub.indexOf("\n## Not available yet\n"), SKILLS.hub.indexOf("\n## Troubleshooting\n"));
    for (const topic of ["second sign-in factor"]) expect(notYet, topic).toContain(topic);
    expect(notYet).not.toContain("Pause and resume");
    expect(notYet).not.toContain("Sharing a ClassicBot room");
    expect(FLAT).toContain("one agent with one memory");
    expect(FLAT).toContain("Sharing sends no notice to the room's members.");
    expect(notYet).not.toContain("Custom roles");
    const roles = ADMIN.slice(ADMIN.indexOf("## Roles and permissions"), ADMIN.indexOf("## Room assistant administration"));
    expect(roles).toContain("On a Hub that offers roles, open **Administration → Permissions**");
    expect(roles).toContain("Older servers and clients keep their existing interface");
    expect(roles).toContain("Nine permissions can be chosen");
    expect(roles).toContain("the two approval permissions are not available");
    const sharing = SHARE.slice(SHARE.indexOf("## Sharing agents"), SHARE.indexOf("## Who may ask"));
    // M-4206: sharing is managed on the Fleet; the Hub no longer offers Stop sharing.
    for (const text of ["On your Fleet, **Settings → Hub**", "The Hub has no sharing page", "**Pause sharing** (暫停分享) on a shared row applies at once", "Expiry time keeps running", "The Hub no longer offers Stop sharing."])
      expect(sharing, text).toContain(text);
  });

  it("after a join code: asking follows the group-policy state, sharing is never given by the code (review of #3773)", () => {
    // Never-enabled policy: the asker gets the legacy permit, so a code-joined person may ask once the owner allows them.
    const auth = source("src/hub/group-policy/authorization.ts");
    expect(auth).toMatch(/before\.state === "never-enabled" && !retainedApproval\) \{[\s\S]{0,200}source: "legacy" as const/);
    const section = ADMIN.slice(ADMIN.indexOf("**After joining by code.**"), ADMIN.indexOf("## Group permissions"));
    expect(section).toContain("**Asking, group permissions never turned on:** they can ask an agent as soon as its owner allows them");
    expect(section).toContain("Do not tell them to have group permissions turned on for this");
    expect(section).toContain("**Asking, group permissions on:** they need **Chat with agents** from an allowed AD group, team, or personal row *and* the owner's allowance");
    expect(section).toContain("**Sharing** is never given by a code.");
    expect(section).toContain("the owner still allows each asker");
    // The blanket sentence the review refused must not come back.
    expect(FLAT).not.toContain("cannot share or chat until a group allows it");
  });

  it("carries no company specifics: placeholder addresses only", () => {
    expect(SKILL).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);                       // no IP address
    expect(SKILL).not.toMatch(/\b(?:DC|OU|CN)=/);                                               // no distinguished name
    expect(SKILL).not.toMatch(/ldaps?:\/\//i);                                                  // no directory server
    const hosts = [...SKILL.matchAll(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|test|local|tw|io)\b/gi)].map(m => m[0].toLowerCase());
    expect([...new Set(hosts)]).toEqual(["hub.example.com"]);
  });

  // M-3108 (2.4.0-beta.1, leader): the Hub is a preview, and pilot trust defaults on for alpha AND beta builds, off for stable.
  it("calls the Hub a preview and states the beta pilot-trust default the code uses", () => {
    expect(SKILLS.hub).toMatch(/^description: How to use the AgEnD Hub \(preview, off by default\)/m);
    for (const name of NAMES) expect(flat(SKILLS[name]), name).toContain("The Hub is **a preview and off by default**");
    expect(FLAT).not.toMatch(/experimental|alpha line only/i);
    expect(FLAT).toContain("A Fleet running an alpha or beta (prerelease) build permits pilot trust by default; stable builds default off.");
    for (const doc of ["docs/hub-join-trust.md", "docs/hub-join-trust.zh-TW.md"]) expect(readFileSync(doc, "utf8").replace(/\s+/g, " ")).toMatch(/alpha (?:and|與) beta/);
    expect(hubPilotTrustSettings({}, "2.4.0-beta.1").enabled).toBe(true);
    expect(hubPilotTrustSettings({}, "2.4.0-alpha.4").enabled).toBe(true);
    expect(hubPilotTrustSettings({}, "2.4.0").enabled).toBe(false);
  });

  it("agents are told once that the skill exists", () => {
    const entry = AGENT_WHATS_NEW.find(e => e.id === "2.4-hub-skill");
    expect(entry?.since).toBe("2.4.0-alpha.3");
    expect(entry?.text).toContain("`hub` skill");
  });
});
