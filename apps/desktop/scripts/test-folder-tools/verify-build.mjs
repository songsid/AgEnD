// Started by a test folder's start-app.cmd before anything else: may this folder be started?
//   node verify-build.mjs <build-record.json>     exit 0: yes. Any other exit: no, with one sentence for the person.
// It always checks. There is no way to load it that makes it do nothing, and everything that is not plainly right
// (no record named, a record that cannot be read or is incomplete, another commit than commit.txt, a build folder
// that changed) is a "no".
import { problemWith } from "./build-record.mjs";

let problem = "unreadable";
try { if (process.argv[2] !== undefined) problem = problemWith(process.argv[2]); } catch { problem = "unreadable"; }
if (problem !== null) {
  // For the person who double-clicked start-app.cmd: Traditional Chinese, with English below.
  console.error(problem === "changed"
    ? "這個測試資料夾要執行的程式，在資料夾建立之後被重新建置過，已經和 commit.txt 記的不一樣，所以沒有啟動。請重新建立測試資料夾。\nThe programs this test folder runs were built again after the folder was made, so they are no longer what commit.txt says. Nothing was started. Make the folder again."
    : "這個測試資料夾的建置紀錄讀不到、不完整，或和 commit.txt 不一致，所以沒有啟動。請重新建立測試資料夾。\nThis test folder's record of what it was built from cannot be read, is incomplete, or does not fit commit.txt, so nothing was started. Make the folder again.");
}
process.exit(problem === null ? 0 : 1);
