/** M-5400: after a failed update, the command AgEnD suggests never gives a prerelease user the latest stable. */
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../src/locale.js";
import { installerCommand, updateFixHint, watchUpdateLaunch } from "../src/update-launch.js";

const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-m5400-")); dirs.push(d); return d; };
afterEach(() => { setLocale("en"); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const INSTALL = (version?: string) => `curl -fsSL https://songsid.github.io/AgEnD/install.sh | ${version ? `AGEND_VERSION=${version} ` : ""}bash`;

describe("M-5400: the version in the suggested command", () => {
  it.each([
    ["the direct install", "  Updating AgEnD v2.5.0-beta.7 → v2.5.0-beta.8...", "2.5.0-beta.8"],
    ["the target's own installer", "  Updating AgEnD v2.5.0-beta.7 → v2.5.0-beta.8 (its own installer)...", "2.5.0-beta.8"],
    ["the update transaction", "  Updating AgEnD v2.5.0-beta.7 → v2.5.0-beta.8 (update 20261223T010203Z-0a1b2c3d)", "2.5.0-beta.8"],
    ["a tag", "  Updating AgEnD to beta...", "beta"],
  ])("is the target of %s, before what is running", (_, line, version) => {
    expect(updateFixHint(`${line}\nx`, { agendGone: true, running: "2.5.0-beta.7" })).toBe(`\`${INSTALL(version)}\``);
    expect(updateFixHint(`${line}\n✗ systemd does not know x`)).toContain(`@songsid/agend@${version} `);
  });

  it("with no target known: a prerelease gets itself back; a stable, or nothing known, the latest stable", () => {
    expect(updateFixHint("", { agendGone: true, running: "2.5.0-beta.7" })).toBe(`\`${INSTALL("2.5.0-beta.7")}\``);
    expect(updateFixHint("", { agendGone: true, running: "2.4.0" })).toBe(`\`${INSTALL()}\``);
    expect(updateFixHint("", { agendGone: true, running: null })).toBe(`\`${INSTALL()}\``);
  });

  it("nothing but a plain version reaches the command", () => {
    expect(installerCommand("2.5.0;id", "2.5.0-beta.7")).toBe(INSTALL("2.5.0-beta.7"));
    expect(installerCommand("$(id)", "2.5.0-beta.7 x")).toBe(INSTALL());
    expect(updateFixHint("  Updating AgEnD v1 → v2;id (its own installer)...", { agendGone: true, running: "2.4.0" })).toBe(`\`${INSTALL()}\``);
  });

  it("an updater that took `agend` away before it printed anything: the version read at launch", () => {
    const dir = scratch(), agend = join(dir, "agend"), log = join(dir, "update.log");
    writeFileSync(agend, ""); writeFileSync(log, "npm error something\n");
    const child = new EventEmitter(), messages: string[] = [];
    watchUpdateLaunch(child as never, m => messages.push(m), log, 0, agend, false, "2.5.0-beta.7");
    rmSync(agend);
    child.emit("exit", 1, null);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(INSTALL("2.5.0-beta.7"));
  });

  it("an update that did not land names the version it aimed for, in both languages", () => {
    const words = () => t("update.not_landed", "2.5.0-beta.8", "2.5.0-beta.7", installerCommand("2.5.0-beta.8", "2.5.0-beta.7"));
    expect(words()).toBe(`The update to v2.5.0-beta.8 did not finish: AgEnD is running v2.5.0-beta.7. To finish it, run the installer again: ${INSTALL("2.5.0-beta.8")}`);
    setLocale("zh-TW");
    expect(words()).toBe(`更新到 v2.5.0-beta.8 沒有完成：AgEnD 目前是 v2.5.0-beta.7。要完成它，請再執行一次安裝程式：${INSTALL("2.5.0-beta.8")}`);
  });

  it.each([["2.5.0-beta.8", "2.5.0-beta.8"], ["2.4.1", undefined]])("npm's install refusal for %s", (version, named) => {
    const pkg = scratch();
    cpSync(join(process.cwd(), "launcher"), join(pkg, "launcher"), { recursive: true });
    // Not AgEnD's own package: refused at once, nothing installed or removed.
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "not-agend", version }));
    const r = spawnSync(process.execPath, [join(pkg, "launcher", "postinstall.cjs")], { cwd: pkg, encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH, HOME: pkg, AGEND_HOME: join(pkg, "home") } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`If \`agend\` is missing afterwards, run the installer again: ${INSTALL(named)}\n`);
  }, 30_000);
});
