// drive.mts <tmux session> <title> | --read: read the live kiro card as the daemon does, page through the chat's view to
// the button with that title, and answer with the real sequencer. Prints one JSON line.
import { execFileSync } from "node:child_process";
import { readKiroQuestionCard } from "../../../src/backend/kiro.js";
import { answerRemoteCard } from "../../../src/remote-card-answer.js";
import { remoteCardAction, remoteCardChatMove, remoteCardChatView, remoteCardPrompt, type RemoteCardChatStep } from "../../../src/remote-card-prompt.js";

const [session, want] = process.argv.slice(2) as [string, string];
const tmux = (...args: string[]) => execFileSync("tmux", ["-L", "m5665", ...args], { encoding: "utf8" });
const pane = () => { try { return tmux("capture-pane", "-p", "-t", session); } catch { return null; } };
const print = (value: unknown) => console.log(JSON.stringify(value));
const card = readKiroQuestionCard(pane() ?? "");
if (want === "--read" || !card) {
  print(card ? { read: true, page: card.page, options: card.options.length, first: card.options[0]!.title, last: card.options.at(-1)!.title } : { read: false });
} else {
  const prompt = remoteCardPrompt("rig", card, "rig");
  let step: RemoteCardChatStep = { page: 1 };
  const pages: string[] = [];
  let button: { action: string; label: string } | undefined;
  for (;;) {
    const view = remoteCardChatView(prompt, step);
    pages.push(`${view.choices.length} buttons`);
    button = view.choices.find(c => c.label.endsWith(want));
    if (button || !("page" in step)) break;
    const next = view.choices.filter(c => /^page-/.test(c.action)).find(c => Number(c.action.slice(5)) > (step as { page: number }).page);
    const move = next && remoteCardChatMove(prompt, { step, shownAt: 0 }, next.action, 10_000);
    if (!move || typeof move === "string") break;
    step = move;
  }
  const action = button && remoteCardAction(button.action);
  if (!button || !action) print({ error: "no such button in chat", pages });
  else {
    const keys: string[] = [], began = performance.now();
    const outcome = await answerRemoteCard({
      locked: fn => fn(), read: async () => pane(),
      key: async key => { keys.push(key); tmux("send-keys", "-t", session, key === "Space" ? " " : key); return true; },
      paste: async () => false, sleep: ms => new Promise(done => setTimeout(done, ms)), now: () => performance.now(),
    }, readKiroQuestionCard, card.identity, action);
    const count = (k: string) => keys.filter(x => x === k).length;
    print({ button: button.label, page: "page" in step ? step.page : null, pages, keys: Object.fromEntries([...new Set(keys)].map(k => [k, count(k)])), ms: Math.round(performance.now() - began), outcome });
  }
}
