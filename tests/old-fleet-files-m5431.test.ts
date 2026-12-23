// TEMPORARY (test branch only): a Fleet whose file code is the real 2.5.0-beta.8 one, in a group room and with this branch's Hub.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
const old = await vi.hoisted(async () => {
  const { execFileSync } = await import("node:child_process"); const { mkdirSync } = await import("node:fs");
  const dir = `${process.cwd()}/.artifacts/old-fleet-files`; mkdirSync(dir, { recursive: true });
  execFileSync("bash", ["-c", `git archive v2.5.0-beta.8 src launcher package.json | tar -x -C "${dir}"`]); return dir;
});
vi.mock("../src/hub/member/attachments.js", async () => await import(/* @vite-ignore */ `${old}/src/hub/member/attachments.ts`));
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { roomLinkWorld } from "./helpers/hub-room-link-world.js";
const cleanup: (() => any)[] = []; afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });
it("the question reaches the older Fleet's agent, with the file it can take, naming the other", async () => {
  mkdirSync(".artifacts", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".artifacts/old-fleet-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const inputs: any[] = [], stateDir = join(root, "state");
  const w = await roomLinkWorld({ ports: hubListenerPorts(), root, stateDir, inboxDir: join(stateDir, "inbox"), agent: "notes", without: { fleet: "any-file-v1" },
    deliver: async (input: any) => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; } });
  cleanup.push(w.close);
  const zip = await w.upload(w.alex, "all.zip", Buffer.from("PK")), txt = await w.upload(w.alex, "a.txt", Buffer.from("a"));
  await w.post(w.alex, "@Notes check these", { files: [zip, txt], ask: true });
  await vi.waitFor(() => expect(inputs).toHaveLength(1), { timeout: 20_000 });
  console.log("TEXT " + JSON.stringify(inputs[0].text));
  expect(inputs[0].text).toMatch(/\[📎 File: a\.txt → /u); expect(inputs[0].text).not.toMatch(/could not be fetched/);
  expect(inputs[0].text).toContain("needs an update to receive this file: all.zip)");
}, 40_000);
