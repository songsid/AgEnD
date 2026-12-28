import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWslList, readChoice, setupView, writeChoice, type PcFacts } from "../../src/install-choice.js";
import { findProgram, programFolders } from "../../src/pc-facts.js";
import { stringsFor } from "../../src/strings.js";
import { here } from "./paths.js";

const FACTS: PcFacts = { system: "Windows 11 Pro (10.0.26100)", wsl: { installed: true, distros: [{ name: "Ubuntu", version: 2 }, { name: "Legacy", version: 1 }] }, chrome: true, agendVersion: "2.5.0-beta.6", codex: false, claude: true };

test("the choice is kept in one small file of the app's own, and anything else in that file is no choice", () => {
  const files: Record<string, string> = {};
  const io = { readFile: (path: string): string => { if (!(path in files)) throw new Error("ENOENT"); return files[path]!; }, writeFile: (path: string, text: string): void => { files[path] = text; } };
  assert.equal(readChoice(here("/data"), io), null);
  writeChoice(here("/data"), "windows", io);
  assert.deepEqual(Object.keys(files), [here("/data/install-choice.json")]);
  assert.equal(readChoice(here("/data"), io), "windows");
  writeChoice(here("/data"), "wsl", io);
  assert.equal(readChoice(here("/data"), io), "wsl");
  for (const other of ["", "not json", "[]", '{"where":"linux"}', '{"where":5}', '{"other":"windows"}', "null"]) {
    files[here("/data/install-choice.json")] = other;
    assert.equal(readChoice(here("/data"), io), null, other);
  }
});

test("the list of WSL systems is read from wsl.exe's own text, which comes with a NUL after every character", () => {
  const asWslWrites = (text: string): string => `\uFEFF${text}`.split("").map(char => `${char}\0`).join("");
  const listed = "  NAME            STATE           VERSION\r\n* Ubuntu          Running         2\r\n  AgEnD           Stopped         2\r\n  Legacy          Stopped         1\r\n";
  const expected = [{ name: "Ubuntu", version: 2 }, { name: "AgEnD", version: 2 }, { name: "Legacy", version: 1 }];
  assert.deepEqual(parseWslList(asWslWrites(listed)), expected);
  assert.deepEqual(parseWslList(listed), expected, "and as plain text");
  // No systems, a message instead of a list, nothing at all: an empty list, never a made-up name.
  for (const none of ["", "Windows Subsystem for Linux has no installed distributions.\r\n", "  NAME   STATE   VERSION\r\n", asWslWrites("The Windows Subsystem for Linux is not installed.\r\n")]) {
    assert.deepEqual(parseWslList(none), [], none.slice(0, 30));
  }
});

test("the first page says what was decided, word for word, in both languages", () => {
  const en = setupView(FACTS, null, stringsFor("en")), zh = setupView(FACTS, null, stringsFor("zh-TW"));
  assert.equal(en.title, "Where should AgEnD run on this PC?");
  assert.equal(zh.title, "AgEnD 要在這台電腦的哪裡執行？");
  assert.equal(en.intro, "AgEnD's agents work in the background on this PC. Choose where. You can change this later.");
  assert.equal(zh.intro, "AgEnD 的 Agent 會在這台電腦的背景工作。請選擇執行的位置，之後可以更改。");
  assert.deepEqual(en.options.map(option => [option.where, option.name, option.button, option.chosen]), [["windows", "Windows", "Use Windows", false], ["wsl", "WSL", "Use WSL", false]]);
  assert.deepEqual(zh.options.map(option => option.button), ["使用 Windows", "使用 WSL"]);
  assert.equal(en.options[0]!.text, "AgEnD runs directly on Windows, without WSL. Agents work with your Windows files and programs. This way is new: some AI tools and functions do not work yet.");
  assert.equal(zh.options[0]!.text, "AgEnD 直接在 Windows 上執行，不需要 WSL。Agent 使用你的 Windows 檔案和程式。這是新的執行方式，部分 AI 工具和功能還不能使用。");
  assert.equal(en.options[1]!.text, "AgEnD runs in a Linux system that Windows provides (WSL 2). This is how AgEnD has run on Windows until now. Agents work with the files inside that Linux system. Agents there can also reach your Windows files, through the drives Windows shares with the Linux system. All of AgEnD's functions work here. If WSL is not installed yet, Windows may need to restart.");
  assert.equal(zh.options[1]!.text, "AgEnD 在 Windows 提供的 Linux 系統（WSL 2）裡執行。這是 AgEnD 到目前為止在 Windows 上的執行方式。Agent 使用的是那個 Linux 系統裡的檔案。那裡的 Agent 也能透過 Windows 分享給 Linux 系統的磁碟機存取你的 Windows 檔案。AgEnD 的所有功能都能在這裡使用。如果尚未安裝 WSL，Windows 可能需要重新啟動。");
  // Nothing is promised that is not true: no "nothing else to install", and no AI tool named as working.
  for (const view of [en, zh]) {
    const all = JSON.stringify([view.title, view.intro, view.options.map(option => option.text)]);
    assert.doesNotMatch(all, /Nothing else|不需要另外安裝|Codex|Claude|Kiro|；/);
  }
  assert.deepEqual([en.openText, zh.openText], ["Setup", "設定"]);
});

test('"This PC" lists what was found and no more, and the WSL steps show only once WSL is chosen', () => {
  const en = stringsFor("en");
  assert.deepEqual(setupView(FACTS, null, en).pc, [
    { what: "Windows", found: "Windows 11 Pro (10.0.26100)" },
    { what: "WSL 2", found: "installed, with Ubuntu" },                 // a WSL 1 system is not WSL 2
    { what: "Chrome", found: "found" },
    { what: "AgEnD", found: "found, version 2.5.0-beta.6" },
    { what: "Codex", found: "not found" },
    { what: "Claude", found: "found" },
  ]);
  const bare: PcFacts = { ...FACTS, wsl: { installed: false, distros: [] }, chrome: false, agendVersion: null };
  assert.deepEqual(setupView(bare, null, en).pc.slice(1, 4).map(line => line.found), ["not installed", "not found", "not found"]);
  assert.equal(setupView({ ...FACTS, wsl: { installed: true, distros: [{ name: "Legacy", version: 1 }] } }, null, en).pc[1]!.found, "installed, with no WSL 2 system yet");
  assert.deepEqual(setupView(FACTS, null, stringsFor("zh-TW")).pc.map(line => line.found).slice(1), ["已安裝，有 Ubuntu", "已找到", "已找到，版本 2.5.0-beta.6", "找不到", "已找到"]);

  for (const chosen of [null, "windows"] as const) {
    const view = setupView(FACTS, chosen, en);
    assert.deepEqual([view.wslNote, view.wslSteps], ["", []]);
  }
  const wsl = setupView(FACTS, "wsl", en);
  assert.equal(wsl.wslNote, "This version cannot connect to AgEnD in WSL yet. Below is what it would do.");
  assert.equal(wsl.wslSteps.length, 4);
  // The last step says what it does and promises nothing about files: a Linux system in WSL sees the Windows drives.
  assert.equal(wsl.wslSteps[3], "Stop it from here.");
  assert.equal(setupView(FACTS, "wsl", stringsFor("zh-TW")).wslSteps[3], "從這裡停止它。");
  assert.doesNotMatch(JSON.stringify([stringsFor("en").setup, stringsFor("zh-TW").setup]), /not touched|不會動到/);
  assert.deepEqual(wsl.options.map(option => option.chosen), [false, true]);
  assert.equal(setupView(FACTS, "wsl", stringsFor("zh-TW")).wslNote, "這個版本還不能連線到 WSL 裡的 AgEnD。以下是它會做的事。");
});

test("an AI tool is looked for as a file in the folders programs are found in, and is never run", () => {
  const there = new Set(["C:\\Users\\x\\AppData\\Roaming\\npm\\claude.cmd", here("/usr/local/bin/codex")]);
  const exists = (path: string): boolean => there.has(path);
  // Joined with this system's separator in the test; the names tried are what counts.
  const winFolders = programFolders({ Path: "C:\\Windows", APPDATA: "C:\\Users\\x\\AppData\\Roaming" }, "win32");
  assert.equal(winFolders.length, 2);
  assert.ok(winFolders[1]!.endsWith("npm"));
  const seen: string[] = [];
  findProgram("claude", ["C:\\tools"], path => { seen.push(path); return false; }, "win32");
  assert.deepEqual(seen.map(path => path.split(/[\\/]/).pop()), ["claude.cmd", "claude.exe", "claude.bat", "claude"]);
  assert.equal(findProgram("codex", [here("/usr/local/bin"), here("/usr/bin")], exists, "linux"), true);
  assert.equal(findProgram("claude", [here("/usr/local/bin"), here("/usr/bin"), ""], exists, "linux"), false);
  assert.deepEqual(programFolders({ PATH: "" }, "linux"), []);
});
