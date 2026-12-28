// What a person sees in the sign-in and sign-out windows of the test folder (S-447), and the checks behind them.
// Copied into the folder by make-test-folder.mjs and started by the .cmd files with the folder's own Node.
//
//   node claude-session.mjs sign-in|sign-out|status <claude program> <the folder's data folder>
//
// Every sentence is printed in Traditional Chinese with English below it, by this program and not by the .cmd file:
// Node writes to a command window as text, so it is readable whatever code page the window uses.
// Of what Claude Code answers to a status question (it holds an e-mail address) this program prints nothing. During
// the sign-in, Claude Code's own text does appear in the window: it talks to the person there itself. Nothing of
// that, and nothing the person types, is read or kept by this program.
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
 * Where Claude Code keeps its sign-in when its configuration folder is this folder's: one file. Only whether it is
 * there is asked. It is never opened, and nothing of it is printed. Windows' own credential store is not looked at
 * at all: even a list of its names would show what is none of this program's business.
 */
const credentialsFile = join(data, "claude", ".credentials.json");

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
  writeFileSync(noteFile, JSON.stringify({ profile: profileNames() }));
  say("接下來 Claude Code 會請你登入。這個視窗不會保存你輸入的任何內容。", "Claude Code will now ask you to sign in. Nothing you type here is kept by this window.");
  say("登入會在這台電腦的瀏覽器開啟網頁。登出 Claude Code 並不會讓瀏覽器登出。建議用無痕（私密）視窗開啟登入網址。否則請在結束後到那個瀏覽器登出 claude.ai。",
    "The sign-in opens a page in this PC's browser. Signing out of Claude Code does not sign that browser out. We recommend opening the address in a private window. Otherwise, sign out of claude.ai in that browser afterwards.");
  // S-481: the browser is opened by a program of this folder's own (open-sign-in.mjs), which refuses whatever is not
  // plainly Claude's sign-in address and then opens nothing. Claude Code prints its address either way.
  say("如果瀏覽器沒有自動開啟，請把 Claude Code 顯示的網址複製到瀏覽器開啟。", "If no browser opens by itself, copy the address that Claude Code shows into your browser.");
  spawnSync(claude, ["auth", "login"], { stdio: "inherit" });
  console.log("");
  const state = signedIn();
  sayStatus(state);
  let before = { profile: null };
  try { before = JSON.parse(readFileSync(noteFile, "utf8")); } catch { /* nothing to compare with */ }
  // Where the sign-in is kept, by presence only.
  const kept = existsSync(credentialsFile);
  if (state === true && kept) say("登入資料存放在這個測試資料夾裡。", "The sign-in is stored in this test folder.");
  else if (state === true) say("在測試資料夾裡找不到登入資料。請先不要刪除資料夾，並告訴我們。", "The sign-in was not found in the test folder. Do not delete the folder yet, and tell us.");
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
// After the sign-out: the file is gone, or Claude Code itself says that nobody is signed in. Presence only.
const left = existsSync(credentialsFile);
const clean = state === false || !left;
if (!left) say("測試資料夾裡已沒有登入資料。", "No sign-in is left in the test folder.");
else if (state === false) say("登入資料的檔案還在測試資料夾裡，但 Claude Code 表示尚未登入。", "The sign-in's file is still in the test folder, but Claude Code says that nobody is signed in.");
else say("登入資料還在測試資料夾裡。", "The sign-in is still in the test folder.");
if (existsSync(noteFile)) {
  let before = { profile: null };
  try { before = JSON.parse(readFileSync(noteFile, "utf8")); } catch { /* nothing to compare with */ }
  const profile = profileNames();
  const stillThere = profile !== null && before.profile !== null ? profile.filter(name => !before.profile.includes(name)) : [];
  if (stillThere.length > 0) say(`登入後在你的使用者資料夾出現的項目還在：${stillThere.join("、")}`, `What appeared in your profile folder at the sign-in is still there: ${stillThere.join(", ")}`);
}
// The person does not delete the folder: that is done for them afterwards. They are told when they are done here.
if (clean) say("完成了，可以關閉這個視窗。測試資料夾由我們刪除。", "Done. You can close this window. We delete the test folder.");
else say("請先不要刪除這個資料夾，並告訴我們。", "Do not delete this folder yet, and tell us.");
// The last step is the person's own, whatever happened above: this program cannot sign a browser out, and does not try.
say("最後一步：請到剛才登入時使用的瀏覽器，登出 claude.ai。", "Last step: in the browser you used to sign in, sign out of claude.ai.");
say("如果用的是無痕視窗，關閉它就可以了。", "If it was a private window, just close it.");
process.exit(clean ? 0 : 1);
