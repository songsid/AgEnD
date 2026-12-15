import type { LinuxServiceEnv } from "./linux-runtime-service.js";

// The released package has no pairing source. There is no environment or
// command-line override. Acceptance bundles supply a scratch binding at build time.
export const installedWorker: LinuxServiceEnv["worker"] = undefined;
