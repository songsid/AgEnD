import { it } from "vitest";
import { part } from "./m5867/run.js";
it("memory with the recorder's own limit", () => part("fill.mts", ["100000", "12"], 12), 13 * 60_000);
