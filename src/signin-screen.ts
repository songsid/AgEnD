/**
 * S-678 (M-5466 step 2): is this CLI's own sign-in screen what the pane shows now? For telling others that the agent is signed
 * out, so each check is structural and bound to the live bottom of the pane: the same words in a conversation don't count.
 * A backend without one here (OpenCode shows no such screen) is never read as signed out from its pane.
 */
import { codexSignInScreenActive } from "./backend/codex.js";
import { grokSignInScreenActive } from "./backend/grok.js";
import { museLoginScreenActive } from "./backend/muse.js";
import { KIRO_EXPIRED_LOGIN_SCREEN, KIRO_LOGIN_REQUIRED_SCREEN, LOGIN_FLOWS } from "./login-flows.js";

const OWN: Readonly<Record<string, (pane: string) => boolean>> = {
  codex: codexSignInScreenActive, grok: grokSignInScreenActive, muse: museLoginScreenActive,
  "kiro-cli": pane => KIRO_EXPIRED_LOGIN_SCREEN.test(pane) || KIRO_LOGIN_REQUIRED_SCREEN.test(pane),
};
export function signInScreenActive(backend: string, pane: string): boolean {
  const check = Object.hasOwn(OWN, backend) ? OWN[backend] : LOGIN_FLOWS[backend]?.loginScreenActive;
  return check?.(pane) === true;
}
