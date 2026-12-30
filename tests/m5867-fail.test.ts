import { it } from "vitest";
import { part } from "./m5867/run.js";
it("failures, marked words, switching off", () => part("fail.mts", ["CORE"], 15), 16 * 60_000);
