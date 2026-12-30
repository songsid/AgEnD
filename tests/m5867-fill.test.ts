import { it } from "vitest";
import { part } from "./m5867/run.js";
it("90 days and three more", () => part("fill.mts", ["100000", "93"], 40, 20), 41 * 60_000);
