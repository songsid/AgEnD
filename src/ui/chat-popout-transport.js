// #3637: a bounded data handoff between exact same-origin windows, never an authentication channel. M-4398: the handshake
// itself is /assets/popout-handshake.js (shared with the Hub's pop-out); this module keeps the Fleet's protocols and API.
import { isSafeInstanceName, chatPath } from "/assets/app-route.js";
import { createWindowHandoff, receiveWindowHandoff, POPOUT_DEADLINE_MS } from "/assets/popout-handshake.js";
export { POPOUT_DEADLINE_MS };
const protocols = {
  chat: { channel: "agend-chat-popout-v1", payload: "draft", url: name => `${chatPath(name)}?presentation=popout`, validName: isSafeInstanceName },
  preview: { channel: "agend-preview-popout-v1", payload: "locator", url: name => `${chatPath(name)}?presentation=preview`, validName: isSafeInstanceName },
};
const wireOf = kind => (Object.hasOwn(protocols, kind) ? protocols[kind] : null);

export function createPopoutTransport({ kind = "chat", ...opts }) {
  return createWindowHandoff({ ...opts, protocol: wireOf(kind) });
}
export function receivePopoutDraft({ kind = "chat", ...opts }) {
  return receiveWindowHandoff({ ...opts, protocol: wireOf(kind), asyncAccept: kind === "preview" });
}

// Preview uses the same bounded exact-window protocol, with a separate channel and asynchronous own-history validation.
export const createPreviewPopoutTransport = opts => createPopoutTransport({ ...opts, kind: "preview" });
export const receivePreviewPopout = opts => receivePopoutDraft({ ...opts, kind: "preview" });
