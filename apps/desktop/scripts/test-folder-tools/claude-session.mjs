// What a person sees in the sign-in and sign-out windows of the test folder (S-447), and the checks behind them.
// Copied into the folder by make-test-folder.mjs and started by the .cmd files with the folder's own Node.
//
//   node claude-session.mjs sign-in|sign-out|status <claude program> <the folder's data folder>
//
// Every sentence is printed in Traditional Chinese with English below it, by this program and not by the .cmd file:
// Node writes to a command window as text, so it is readable whatever code page the window uses.
// It prints nothing Claude Code answers (that holds an e-mail address) and keeps nothing a person types.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [mode, claude, data] = process.argv.slice(2);
if (!["sign-in", "sign-out", "status"].includes(mode) || !claude || !data) { console.error("usage: claude-session.mjs sign-in|sign-out|status <claude program> <data folder>"); process.exit(2); }
const say = (chinese, english) => console.log(`${chinese}\n${english}\n`);
const noteFile = join(data, "sign-in-check.json");

/** Signed in, not signed in, or unknown: from the CLI's own status, of which only that one fact is used. */
function signedIn() {
  const asked = spawnSync(claude, ["auth", "status"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  for (const match of String(asked.stdout ?? "").matchAll(/\{[^{}]*\}/g)) {
    try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") return answer.loggedIn; } catch { /* not the answer */ }
  }
  return null;
}
function sayStatus(state) {
  if (state === true) say("已登入。", "Signed in.");
  else if (state === false) say("尚未登入。", "Not signed in.");
  else say("無法判斷 Claude Code 是否已登入。", "Could not tell whether Claude Code is signed in.");
}

/**
 * Windows' credential store: how many entries it has, and the names of those of Claude or Anthropic. Every other
 * name is dropped here, before anything is kept or shown: such names often hold e-mail addresses and server names.
 */
function credentialStore() {
  const listed = spawnSync("cmdkey", ["/list"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  if (listed.error || listed.status !== 0) return null;
  const lines = String(listed.stdout ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  // An entry's name stands after "Target:" (in Windows' own language; English and Chinese are known here). For the
  // count that is enough. An entry of Claude is looked for in every line, whatever the label is called.
  const total = lines.filter(line => /^(?:Target|目標)\s*[:：]/i.test(line)).length;
  const claude = lines.filter(line => /claude|anthropic/i.test(line)).map(line => line.replace(/^[^:：]*[:：]\s*/, "")).sort();
  return { total, claude };
}
/** The names beginning with ".claude" in the person's own profile folder: where Claude Code keeps things by default. */
function profileNames() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  try { return readdirSync(home).filter(name => /^\.claude/i.test(name)).sort(); } catch { return null; }
}

if (mode === "status") {
  const state = signedIn();
  sayStatus(state);
  process.exit(state === true ? 0 : state === false ? 1 : 2);
}

if (mode === "sign-in") {
  mkdirSync(data, { recursive: true });
  writeFileSync(noteFile, JSON.stringify({ store: credentialStore(), profile: profileNames() }));
  say("接下來 Claude Code 會請你登入。這個視窗不會保存你輸入的任何內容。", "Claude Code will now ask you to sign in. Nothing you type here is kept by this window.");
  say("登入會在這台電腦的瀏覽器開啟網頁。登出 Claude Code 並不會讓瀏覽器登出。請用無痕（私密）視窗開啟登入網址，或在結束後到瀏覽器登出。",
    "The sign-in opens a page in this PC's browser. Signing out of Claude Code does not sign that browser out. Open the address in a private window, or sign out in the browser afterwards.");
  spawnSync(claude, ["auth", "login"], { stdio: "inherit" });
  console.log("");
  const state = signedIn();
  sayStatus(state);
  let before = { store: null, profile: null };
  try { before = JSON.parse(readFileSync(noteFile, "utf8")); } catch { /* nothing to compare with */ }
  const store = credentialStore();
  if (store === null || before.store === null) say("無法查看 Windows 認證管理員。", "Windows' credential store could not be looked at.");
  else {
    const newClaude = store.claude.filter(name => !before.store.claude.includes(name));
    if (newClaude.length === 0) say("Windows 認證管理員沒有新增 Claude 的項目。", "Windows' credential store has no new entry of Claude.");
    else say(`Windows 認證管理員新增了 Claude 的項目：${newClaude.join("、")}`, `Windows' credential store has new entries of Claude: ${newClaude.join(", ")}`);
    const others = (store.total - store.claude.length) - (before.store.total - before.store.claude.length);
    if (others > 0) say(`另外新增了 ${others} 個其他項目（不顯示名稱）。`, `${others} other new entries appeared (their names are not shown).`);
  }
  const profile = profileNames();
  if (profile === null || before.profile === null) say("無法查看你的使用者資料夾。", "Your profile folder could not be looked at.");
  else {
    const added = profile.filter(name => !before.profile.includes(name));
    if (added.length === 0) say("你的使用者資料夾沒有新增 .claude 開頭的檔案或資料夾。", "Nothing new whose name begins with .claude appeared in your profile folder.");
    else say(`你的使用者資料夾新增了：${added.join("、")}`, `New in your profile folder: ${added.join(", ")}`);
  }
  process.exit(state === true ? 0 : 1);
}

// sign-out
spawnSync(claude, ["auth", "logout"], { stdio: "ignore", timeout: 60_000, windowsHide: true });
const state = signedIn();
sayStatus(state);
const store = credentialStore();
let clean = state === false;
if (store === null) { say("無法查看 Windows 認證管理員。", "Windows' credential store could not be looked at."); clean = false; }
else if (store.claude.length === 0) say("Windows 認證管理員裡沒有 Claude 的項目。", "Windows' credential store holds no entry of Claude.");
else { say(`Windows 認證管理員裡仍有 Claude 的項目：${store.claude.join("、")}。請先不要刪除資料夾。`, `Windows' credential store still holds an entry of Claude: ${store.claude.join(", ")}. Do not delete the folder yet.`); clean = false; }
if (existsSync(noteFile)) {
  let before = { profile: null };
  try { before = JSON.parse(readFileSync(noteFile, "utf8")); } catch { /* nothing to compare with */ }
  const profile = profileNames();
  const left = profile !== null && before.profile !== null ? profile.filter(name => !before.profile.includes(name)) : [];
  if (left.length > 0) say(`登入後在你的使用者資料夾出現的項目還在：${left.join("、")}`, `What appeared in your profile folder at the sign-in is still there: ${left.join(", ")}`);
}
say("提醒：如果登入時沒有使用無痕視窗，請到瀏覽器登出 Claude。", "Reminder: if you did not use a private window for the sign-in, sign out of Claude in the browser.");
if (clean) say("可以刪除這個資料夾了。", "This folder can be deleted now.");
else say("請先不要刪除這個資料夾。", "Do not delete this folder yet.");
process.exit(clean ? 0 : 1);
