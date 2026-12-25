import { vi } from "vitest";

/**
 * vi.waitFor with room for a busy machine (M-5520). Its own limit is 1 s, which a loaded runner needs for one round trip. This asks
 * as often and goes on as soon as the check passes, so a quiet machine waits no longer; only a check that never passes takes
 * all of it. The test's own limit has to leave room: PATIENT_TEST_MS.
 */
export const PATIENT_MS = 15_000, PATIENT_TEST_MS = 60_000;
export const patiently = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: PATIENT_MS });
