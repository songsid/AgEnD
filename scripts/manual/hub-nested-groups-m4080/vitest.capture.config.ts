import { defineConfig } from "vitest/config";
import { unitTestConfig } from "../../../vitest.config.js";

const config = unitTestConfig();
export default defineConfig({
  ...config,
  test: { ...config.test, include: ["scripts/manual/hub-nested-groups-m4080/capture.mts"], maxWorkers: 1 },
});
