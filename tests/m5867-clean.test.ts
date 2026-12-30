import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "vitest";
/** M-5867: what a cancelled run of this kit left: processes that run one of its scripts, and its folders. Nothing else is touched, and no command line is printed. */
it("nothing of this kit is left", async () => {
  const area = dirname(process.cwd()), scripts = /^\/.*\/tests\/m5867\/(load|server|fill|fail|pipe|history)\.mts$/, find = () => readdirSync("/proc").filter(p => /^\d+$/.test(p) && Number(p) !== process.pid).flatMap(p => { try { const word = readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").find(w => scripts.test(w) && w.startsWith(`${area}/`)); return word ? [{ pid: Number(p), script: word.split("/").at(-1) }] : []; } catch { return []; } });
  const found = find(); console.log(`FOUND ${JSON.stringify(found)}`); for (const { pid } of found) try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
  await new Promise(r => setTimeout(r, 3_000)); console.log(`LEFT ${JSON.stringify(find())}`); for (const { pid } of find()) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  for (const slot of readdirSync(area).filter(n => /^repo-\d+$/.test(n))) for (const name of readdirSync(join(area, slot)).filter(n => /^\.m5867-[A-Za-z0-9]{6}$/.test(n))) { const dir = join(area, slot, name); console.log(`FOLDER ${slot}/${name} ${new Date(statSync(dir).mtimeMs).toISOString()} ${readdirSync(dir).join(",")}`); rmSync(dir, { recursive: true, force: true }); }
  console.log(`LOAD ${readFileSync("/proc/loadavg", "utf8").trim()}`);
}, 30_000);
