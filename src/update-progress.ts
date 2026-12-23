import { t } from "./locale.js";
import { updateProgressOperation, type UpdateMarker, type UpdateProgressStage } from "./update-marker.js";

export function updateElapsedSeconds(startedAt: number, now = Date.now()): number {
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

function stageLabel(stage: UpdateProgressStage | undefined): string {
  return t(`update.stage.${stage ?? "preparing"}`);
}

/** Render the persisted CLI-side stage while the old fleet is still alive.
 * Stage `starting` is owned by RestartProgress in the new process (#2476); the
 * monitor must not post this text then. */
export function formatUpdateProgress(marker: UpdateMarker & { progress: NonNullable<UpdateMarker["progress"]> }, now = Date.now()): string {
  const elapsed = updateElapsedSeconds(marker.startedAt, now);
  const progress = marker.progress;
  if (updateProgressOperation(progress) === "full-restart") {
    if (progress.stage === "failed") {
      return t("restart.progress.failed", progress.error ?? "unknown error", elapsed);
    }
    if (progress.stage === "complete") {
      return t("restart.progress.complete", progress.version ?? "?", elapsed);
    }
    return progress.stage === "starting"
      ? t("restart.progress.starting", elapsed)
      : t("restart.progress.stopping", elapsed);
  }
  const line = updateStageLine(progress, elapsed);
  // M-5314: a manual update says how many working agents it interrupts, until the new version starts.
  const n = progress.interrupted ?? 0;
  const before = progress.stage === "preparing" || progress.stage === "downloading" || progress.stage === "installed" || progress.stage === "stopping";
  return before && n > 0 ? `${line}\n${n === 1 ? t("update.progress.interrupts_one") : t("update.progress.interrupts", n)}` : line;
}

function updateStageLine(progress: NonNullable<UpdateMarker["progress"]>, elapsed: number): string {
  switch (progress.stage) {
    case "preparing":
      return t("update.progress.preparing", elapsed);
    case "downloading":
      return t("update.progress.downloading", elapsed);
    case "installed":
      return t("update.progress.installed", progress.version ?? "?", elapsed);
    case "stopping":
      return t("update.progress.stopping", elapsed);
    case "starting":
      return t("update.progress.starting", elapsed);
    case "complete":
      return t("update.progress.already_current", progress.version ?? "?", elapsed);
    case "failed":
      return t("update.progress.failed", stageLabel(progress.failedStage), progress.error ?? "unknown error", elapsed);
  }
}
