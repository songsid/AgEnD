/** Included only by the opt-in standalone builder. */
import { linuxServiceWorker } from "./linux-runtime-connection.js";
import { localEnrollment } from "./linux-runtime-enrollment.js";

export const installedWorker = linuxServiceWorker(localEnrollment);
