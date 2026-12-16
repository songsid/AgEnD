// Offline only. No connection to the recorder or its tmux socket.
import { readFileSync } from "node:fs";
import { CodexBackend } from "../../../src/backend/codex.js";
import { MuseBackend } from "../../../src/backend/muse.js";

type Frame = { pane: string; step: string };
type Case = { profile: [string, number, number]; frames: Frame[] };
const backends = {
  muse: new MuseBackend("/nonexistent-offline-replay"),
  codex: new CodexBackend("/nonexistent-offline-replay"),
};

function classify(backend: MuseBackend | CodexBackend, pane: string) {
  const matches = (pattern: RegExp) => {
    pattern.lastIndex = 0;
    return pattern.test(pane);
  };
  return {
    ready: matches(backend.getReadyPattern()),
    busy: matches(backend.getBusyPattern()),
    idle: backend.isPeriodicRedrawIdlePane(pane),
    draft: backend instanceof MuseBackend ? backend.inputDraft(pane)?.rows.length : undefined,
    startup: backend.getStartupDialogs().filter(d => matches(d.pattern) && (!d.isActive || d.isActive(pane))).map(d => [d.description, d.keys]),
    runtime: backend.getRuntimeDialogs().filter(d => matches(d.pattern) && (!d.isActive || d.isActive(pane)))
      .map(d => [d.description, d.holdOnly, d.blocksDelivery, d.keys]),
    errors: backend.getErrorPatterns().filter(d => matches(d.pattern)).map(d => [d.type, d.action]),
    ...(backend instanceof CodexBackend && {
      deliverable: backend.isDeliveryInputReadyPane(pane),
      transients: backend.getInputUnavailableTransients().filter(t => t.isActive(pane)).map(t => t.description),
    }),
  };
}

const cases: Record<string, Case> = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
for (const c of Object.values(cases)) {
  const id = c.profile[0];
  if (id !== "muse" && id !== "codex") throw Error("unsupported adapter");
  c.frames = c.frames.map(f => ({ ...f, decision: classify(backends[id], f.pane) }));
}
console.log(JSON.stringify(cases));
