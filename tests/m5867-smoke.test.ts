import { it } from "vitest";
import { part } from "./m5867/run.js";
it("a short trial", () => part("load.mts", ["12", "10", "2", "CORE", "20"], 6), 7 * 60_000);
