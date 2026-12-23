// S-449: a bare Electron window with the same dashboard, to separate Electron's own weight from our shell's features.
// It does exactly what tauri/src/main.rs does. A measuring tool, not a product.
"use strict";
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs"), http = require("node:http"), path = require("node:path");
const needed = name => { const value = process.env[name]; if (!value) throw new Error(`${name} is not set`); return value; };
const home = needed("AGEND_HOME"), port = Number(needed("COMPARE_PORT")), report = needed("COMPARE_REPORT"), origin = `http://127.0.0.1:${port}`;
const ready = fs.readFileSync(path.join(__dirname, "ready.js"), "utf8");
app.setPath("userData", needed("COMPARE_PROFILE"));

const signInCode = () => new Promise((resolve, reject) => {
  const token = fs.readFileSync(path.join(home, "web.token"), "utf8").trim();
  const request = http.request({ host: "127.0.0.1", port, path: "/auth/issue-code", method: "POST", headers: { "X-Agend-Token": token }, timeout: 5000 }, answer => {
    let text = "";
    answer.setEncoding("utf8").on("data", part => { text += part; }).on("end", () => {
      if (answer.statusCode !== 200) { reject(new Error("the fleet refused a sign-in code")); return; }
      resolve(JSON.parse(text).code);
    });
  });
  request.on("error", reject).on("timeout", () => request.destroy(new Error("no answer"))).end();
});

app.on("window-all-closed", () => app.quit());
app.whenReady().then(async () => {
  const code = await signInCode();
  const window = new BrowserWindow({ width: 1280, height: 860, title: "AgEnD", webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, to) => { if (new URL(to).origin !== origin) event.preventDefault(); });
  window.webContents.on("dom-ready", () => { window.webContents.executeJavaScript(ready).catch(() => {}); });
  window.webContents.on("page-title-updated", (_event, title) => { if (title.startsWith("AGEND-READY ")) fs.writeFileSync(report, title); });
  // loadURL's error text holds the whole address, with the code: it is never printed.
  await window.loadURL(`${origin}/signin#code=${encodeURIComponent(code)}`).catch(() => {});
}).catch(() => { console.error("the comparison shell could not start"); app.exit(1); });
