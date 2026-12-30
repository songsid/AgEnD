import { it } from "vitest";
import { part } from "./m5867/run.js";
it("93 days at 230,000 events a day, with the proposed room", () => part("fill.mts", ["230000", "93", "big"], 75, 16), 76 * 60_000);
