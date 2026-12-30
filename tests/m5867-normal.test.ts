import { it } from "vitest";
import { part } from "./m5867/run.js";
it("5 events a second", () => part("load.mts", ["5", "30", "14", "CORE"], 45), 46 * 60_000);
