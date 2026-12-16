import { parentPort, workerData } from "node:worker_threads";
import { decodePackBatch } from "./web-office-pack-tools.js";

// The fleet only needs the validated layout and metadata to check the
// current offices. No pictures, writes or access to the fleet stores here.
const { batch, instance, now } = workerData;
const result = decodePackBatch(batch, instance, now);
if (Array.isArray(result)) for (const item of result) item.pictures.clear();
parentPort!.postMessage(result);
