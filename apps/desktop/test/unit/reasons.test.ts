import assert from "node:assert/strict";
import { test } from "node:test";
import { SILENT_LOCK } from "../../src/controller.js";
import { NO_PROOF_ROUTE, REPAIR_AND_REOPEN } from "../../src/local-runtime.js";
import { localizeReason } from "../../src/reasons.js";
import { stringsFor } from "../../src/strings.js";
import { barView, type Status } from "../../src/view.js";

/** The reasons a person can meet in the session, as the main process writes them today. */
const MET: string[] = [
  NO_PROOF_ROUTE,
  SILENT_LOCK,
  "The program on the fleet's address did not answer when asked who it is",
  "The fleet's web token cannot be read, so the program on its address cannot be asked who it is",
  "fleet.pid and the fleet's lock name different programs",
  "An AgEnD update holds this fleet's folder",
  "The fleet did not start. Its output is in C:\\Users\\x\\agend3-test\\app\\logs\\fleet-start.log",
  "The fleet did not answer after it was started. Its output is in /home/x/.config/app/logs/fleet-start.log",
  "The fleet is still running after it was asked to stop",
  "The fleet changed while it was being stopped, so nothing was sent",
  "The stop command failed",
  "The fleet refused the sign-in request (HTTP 401)",
  "The fleet did not answer the sign-in request (TimeoutError)",
  "The program answering on the fleet's address could not be confirmed to be this fleet, so no sign-in was asked for",
  // (Added at the end: the checks below name earlier ones by their place.) A fleet.yaml that cannot be used, as the first page's runtime words it: what is wrong, and what to do.
  `fleet.yaml cannot be read, so the fleet's address is unknown. ${REPAIR_AND_REOPEN}`,
  `fleet.yaml cannot be read as YAML, so the fleet's address is unknown. ${REPAIR_AND_REOPEN}`,
  `fleet.yaml has a health_port that is not a port number. ${REPAIR_AND_REOPEN}`,
];

test("every reason the session can show is put into Traditional Chinese, and stays as written for English", () => {
  for (const reason of MET) {
    assert.equal(localizeReason(reason, "en"), reason);
    const zh = localizeReason(reason, "zh-TW");
    assert.notEqual(zh, reason, reason);
    // No English sentence is left: what remains in Latin letters is names (Fleet, AgEnD, HTTP, a path, an error's name).
    assert.doesNotMatch(zh, /\b(The|the|did|not|was|is|cannot|could|after|while|program|answer|holds)\b/, zh);
    assert.doesNotMatch(zh, /；/);
  }
  // What a reason carries along stays in it: a path, a status, an error's name.
  assert.match(localizeReason(MET[6]!, "zh-TW"), /fleet-start\.log$/);
  assert.equal(localizeReason(MET[11]!, "zh-TW"), "Fleet 拒絕了登入要求（HTTP 401）");
  assert.equal(localizeReason(MET[12]!, "zh-TW"), "Fleet 沒有回應登入要求（TimeoutError）");
  assert.match(localizeReason(NO_PROOF_ROUTE, "zh-TW"), /請更新 AgEnD，或檢查是哪個程式使用這個位址$/);
});

test("a reason nobody translated, and AgEnD's own words, are shown as they are", () => {
  for (const other of ["Refusing `agend fleet stop`: it was started from the fleet agent session \"e2e-shell\"", "Something new that this table does not know", ""]) {
    assert.equal(localizeReason(other, "zh-TW"), other);
  }
  // A reason after the window's own Chinese words: both halves end up Chinese.
  const zh = stringsFor("zh-TW");
  assert.equal(localizeReason(`${zh.signinFailed} The fleet refused the sign-in request (HTTP 401)`, "zh-TW"), `${zh.signinFailed} Fleet 拒絕了登入要求（HTTP 401）`);
});

test("the bar shows the reason in the window's language", () => {
  const status: Status = { state: "unclear", detail: NO_PROOF_ROUTE, label: "/x", origin: "http://127.0.0.1:1", canStart: false, canStop: false, proven: false, lostProofs: 1, dashboard: "closed", dashboardDetail: "" };
  assert.equal(barView(status, stringsFor("en")).detail, NO_PROOF_ROUTE);
  assert.match(barView(status, stringsFor("zh-TW")).detail, /^在這個 Fleet 位址回應的程式沒有證明自己就是這個 Fleet。/);
});

test("a fleet.yaml that cannot be used: the reason says to repair it and open the app again, in both languages", () => {
  for (const wrong of ["fleet.yaml cannot be read, so the fleet's address is unknown", "fleet.yaml cannot be read as YAML, so the fleet's address is unknown", "fleet.yaml has a health_port that is not a port number"]) {
    const reason = `${wrong}. ${REPAIR_AND_REOPEN}`;
    assert.match(localizeReason(reason, "en"), /Repair the file, then close this app and open it again$/);
    const zh = localizeReason(reason, "zh-TW");
    assert.match(zh, /請修好這個檔案，然後關閉這個 App 再重新開啟$/, wrong);
    assert.ok(!/[A-Za-z]{6,}/.test(zh.replace(/fleet\.yaml|health_port|Fleet|YAML|App/g, "")), `English left in: ${zh}`);
  }
});
