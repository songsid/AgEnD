// M-4287 acceptance (plain JS, run by the checkout's tsx, which loads the .ts sources): AgEnD's own answerRemoteCard + readMuseQuestionCard, driving the real muse in this rig's tmux.
import { execFileSync } from "node:child_process";
import { answerRemoteCard } from "/w/repo/src/remote-card-answer.ts";
import { readMuseQuestionCard } from "/w/repo/src/backend/muse.ts";
const S = "/tmp/muse-m4287.sock";
const tm = (...args) => execFileSync("tmux", ["-S", S, "-f", "/dev/null", ...args], { encoding: "utf8" });
const [kind, arg] = process.argv.slice(2);
const action = kind === "option" ? { kind: "option", n: Number(arg) } : { kind: "text", text: arg };
const io = {
  locked: fn => fn(),
  read: async () => { try { return tm("capture-pane", "-p", "-t", "m"); } catch { return null; } },
  key: async key => { tm("send-keys", "-t", "m", key === "Space" ? "Space" : key); return true; },
  paste: async text => { tm("set-buffer", "--", text); tm("paste-buffer", "-p", "-d", "-t", "m"); return true; },
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  now: () => performance.now(),
};
const card = readMuseQuestionCard(await io.read());
if (!card) { console.log(JSON.stringify({ card: null })); process.exit(0); }
const outcome = await answerRemoteCard(io, readMuseQuestionCard, card.identity, action);
console.log(JSON.stringify({ card: { page: card.page, cursor: card.cursor, freeText: card.freeText, options: card.options.map(o => o.title) }, outcome }));
