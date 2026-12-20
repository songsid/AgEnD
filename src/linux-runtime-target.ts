/** Separate entry for the explicitly selected paired package. Enrollment
 * never enables the user unit. The ordinary CLI has no enrollment command. */
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { enrollTarget } from "./linux-runtime-enrollment.js";
import { localHost, systemctl } from "./linux-runtime-host.js";

async function readInput() {
  if (process.stdin.isTTY) throw Error();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 65536) throw Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

if (process.argv[2] === "enroll") {
  try {
    if (process.argv.length !== 4) throw Error();
    const result = await enrollTarget({ home: userInfo().homedir, node: process.execPath, host: localHost(),
      manage: systemctl, bundle: readFileSync(new URL(import.meta.url)) }, process.argv[3], await readInput(),
      pending => console.log(JSON.stringify(pending)));
    console.log(JSON.stringify(result));
  } catch {
    console.log(JSON.stringify({ ok: false, error: "enrollment-failed" }));
    process.exitCode = 78;
  }
} else {
  await import("./linux-runtime-cli.js");
}
