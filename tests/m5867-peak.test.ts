import { it } from "vitest";
import { part } from "./m5867/run.js";
it("12 events a second, then twice that for 30 minutes", () => part("load.mts", ["12", "30", "12", "CORE", "1800"], 75), 76 * 60_000);
