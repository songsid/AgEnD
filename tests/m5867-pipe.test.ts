import { it } from "vitest";
import { part } from "./m5867/run.js";
it("the recorder process on its own", () => part("pipe.mts", ["CORE"], 14), 15 * 60_000);
