// M-3425: real app + real signed-in command route, synthetic collectors only.
// No Fleet start, backend probe, model turn or external request.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix, caseName } from "../smoke-fixture/index.mts";

const out = process.env.OUT ?? ".artifacts/m3425/captures";
mkdirSync(out, { recursive: true });
const scale = process.env.SCALE === "80";
const fx = await bootFixture({ port: Number(process.env.HP ?? 48960), instances: scale ? 60 : 5, classic: false });
const results: any[] = [];
const columnChecks: any[] = [];
const menuScrolls: Record<string, boolean> = {};
try {
  const fm = fx.fm;
  if (scale) {
    const roster = Array.from({ length: 60 }, (_, i) => ({
      name: i % 10 === 0 ? "example-worker-" + (i + 1) + "-long-name-for-release-planning-and-documentation" : "example-worker-" + (i + 1),
      backend: "codex" as const, general: i === 0,
    }));
    fx.instances.splice(0, fx.instances.length, ...roster);
    fm.fleetConfig.instances = Object.fromEntries(roster.map(r => [r.name, {
      backend: r.backend, working_directory: fx.dir, ...(r.general ? { general_topic: true } : {}),
    }]));
    const rooms = Array.from({ length: 20 }, (_, i) => ({
      instanceName: i % 4 === 0 ? "example-room-" + (i + 1) + "-long-name-for-release-planning-and-documentation" : "example-room-" + (i + 1),
      channelId: "example-channel-" + (i + 1), adapterId: "discord",
      name: "Example room " + (i + 1), backend: "codex",
      // M-3943: rooms on a named profile, and one whose setting cannot launch (shown as invalid).
      ...(i === 1 ? { backend_options: { codex: { credential_profile: "bad name!" } } }
        : i % 3 === 0 ? { backend_options: { codex: { credential_profile: "team" } } } : {}),
    }));
    writeFileSync(join(fx.dir, "classicBot.yaml"), JSON.stringify({ channels: Object.fromEntries(rooms.map((r, i) => ["room" + i, r])) }));
    const { ClassicChannelManager } = await import(process.env.REPO + "/src/classic-channel-manager.ts");
    fm.classicChannels = new ClassicChannelManager(fx.dir, fm.logger);
    const names = [...fx.instances.map(i => i.name), ...rooms.map(r => r.instanceName)];
    if (names.length !== 80 || fm.classicChannels.getAll().length !== 20) throw new Error("scale roster");
    const paused = new Set(names.filter((_, i) => i % 2 === 1));
    fm.getInstanceStatus = (n: string) => paused.has(n) ? "paused" : "running";
    fm.lifecycle.isPaused = (n: string) => paused.has(n);
  }
  // M-3943: two agents on named credential profiles, so Profile shows a name, "default" and "-" (no profiles).
  const named = fx.instances.filter(i => !i.general && (i.backend === "claude-code" || i.backend === "codex")).slice(0, 2);
  for (const [i, inst] of named.entries()) {
    const cfg = fm.fleetConfig.instances[inst.name];
    cfg.backend_options = { ...(cfg.backend_options ?? {}), [cfg.backend ?? "claude-code"]: { credential_profile: i === 0 ? "work" : "personal" } };
  }
  fm.getSysInfo = () => ({
    uptime_seconds: 7380, memory_mb: { rss: 128, heapUsed: 64, heapTotal: 96 },
    running_count: scale ? 40 : 4, paused_count: scale ? 40 : 1, fleet_mem_mb: 1024, system_mem_gb: { used: 4, total: 16 },
  });
  fm.getBackendCliVersionSnapshot = () => ({
    "claude-code": { version: "example-version" }, codex: { version: "example-version" },
  });
  fm.refreshBackendCliVersions = () => { throw new Error("a report must not probe"); };
  fm.getInstanceExecutionState = () => "idle";
  fm.modelDisplayForInstance = () => "example-model";
  fm.resolveInstanceEffort = () => ({ effort: "medium" });
  const name = fx.instances.find(i => !i.general)!.name;
  for (const c of matrix("desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
    const { ctx, page, csp } = await fx.page(c, { path: "/ui/chat/" + encodeURIComponent(name) });
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.locator("#msgIn").waitFor();
    for (const command of ["sysinfo", "status"]) {
      await page.locator("#msgIn").fill("/" + command);
      await page.locator("#cmd-" + command).waitFor();
      await page.screenshot({ path: join(out, caseName(c) + "-" + command + "-palette.png") });
      const start = Date.now();
      const response = page.waitForResponse((r: any) => r.url().endsWith("/ui/command") && r.request().method() === "POST");
      await page.locator("#cmd-" + command).click();
      await page.locator("#sendBtn").click();
      const r = await response;
      if (r.status() !== 200) throw new Error(command + ": " + r.status());
      const data = await r.json();
      if (command === "status" && (data.report.columns.length !== 7 || data.report.columns.some((s: string) => /Cost|花費/.test(s)))) throw new Error("status cost column");
      if (command === "status" && !["work", "default"].every(p => data.report.rows.some((row: string[]) => row[2] === p))) throw new Error("status profile column");
      await page.locator(".cmd-report-" + command).waitFor();
      await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
      const renderedMs = Date.now() - start;
      if (c.device === "phone") {
        const send = await page.locator("#sendBtn").boundingBox();
        const tabs = await page.locator(".tabs").boundingBox();
        if (!send || (tabs && send.y + send.height > tabs.y + 1)) throw new Error("report hides composer");
      }
      const geometry = await page.locator(".cmd-report-body").evaluate((el: any) => ({
        clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, viewportHeights: +(el.scrollHeight / el.clientHeight).toFixed(1),
        rows: el.querySelectorAll("tbody tr").length,
      }));
      if (scale && command === "status" && geometry.rows !== 80) throw new Error("missing scale rows");
      await page.screenshot({ path: join(out, caseName(c) + "-" + command + ".png") });
      const overflow = await page.evaluate('document.documentElement.scrollWidth > innerWidth');
      const reportOverflow = await page.locator(".cmd-report-body").evaluate((el: any) => el.scrollWidth > el.clientWidth + 1);
      if (overflow || reportOverflow || errors.length || (await csp()).length) throw new Error("report layout or page error");
      if (c.device === "phone") {
        const scroll = await page.locator(".cmd-report-body").evaluate((el: any) => {
          el.scrollTop = el.scrollHeight;
          return { scrollTop: el.scrollTop, max: el.scrollHeight - el.clientHeight };
        });
        if (scroll.max > 1 && scroll.scrollTop < scroll.max - 1) throw new Error("report cannot scroll to its end");
        await page.screenshot({ path: join(out, caseName(c) + "-" + command + "-end.png") });
      }
      if (scale) {
        if (command === "status") {
          await page.locator(".cmd-report input").fill("example-room-20");
          await page.waitForFunction(() => document.querySelectorAll(".cmd-report tbody tr").length === 1);
          await page.screenshot({ path: join(out, caseName(c) + "-" + command + "-filtered.png") });
          // M-3943: the 20 ClassicBot rooms with their profiles — named, default and one invalid.
          await page.locator(".cmd-report input").fill("example-room-");
          await page.waitForFunction(() => document.querySelectorAll(".cmd-report tbody tr").length === 20);
          const roomProfiles = await page.locator(".cmd-report tbody tr td:nth-child(3)").allTextContents();
          if (!["team", "default", "invalid"].every(p => roomProfiles.includes(p))) throw new Error("room profiles: " + roomProfiles.join(","));
          await page.screenshot({ path: join(out, caseName(c) + "-" + command + "-rooms.png") });
          await page.locator(".cmd-report input").fill("example-room-20");
          await page.waitForFunction(() => document.querySelectorAll(".cmd-report tbody tr").length === 1);
        }
        await page.locator("[data-report-expand]").click();
        await page.locator("dialog[open]").waitFor();
        if (command === "status") {
          if (await page.locator("dialog tbody tr").count() !== 1) throw new Error("expanded filter lost");
          await page.locator("dialog input").fill("");
          await page.waitForFunction(() => document.querySelectorAll("dialog tbody tr").length === 80);
        }
        const modalOverflow = await page.locator("dialog").evaluate((el: any) => el.scrollWidth > el.clientWidth + 1);
        if (modalOverflow) throw new Error("expanded overflow");
        await page.screenshot({ path: join(out, caseName(c) + "-" + command + "-expanded.png") });
        await page.locator("dialog .cmd-report-body").evaluate((el: any) => { el.scrollTop = el.scrollHeight; });
        const close = await page.locator(".dlg-x").boundingBox();
        if (!close || close.y < 0 || close.y + close.height > page.viewportSize().height) throw new Error("report hides dialog close");
        if (c.device === "phone" && (close.width < 44 || close.height < 44)) throw new Error("report close touch target");
        await page.screenshot({ path: join(out, caseName(c) + "-" + command + "-expanded-end.png") });
        await page.locator(".dlg-x").click();
        await page.locator("dialog").waitFor({ state: "detached" });
      }
      // M-3943 B: the column menus — a header on a desk, the row of buttons on a phone — then the choice after a reload.
      if (command === "status" && !scale) {
        const opener = (col: number) => c.device === "phone"
          ? page.locator(".cmd-report .report-col-bar button[aria-haspopup=menu]").nth(col)
          : page.locator(".cmd-report thead th").nth(col).locator("button[aria-haspopup=menu]");
        const openMenu = page.locator(".report-col-menu [role=menu]");
        const inView = async () => { const box = await openMenu.boundingBox(); const vp = page.viewportSize(); return !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width + 1 && box.y + box.height <= vp.height + 1; };
        await opener(1).click(); await openMenu.waitFor();
        if (!(await inView())) throw new Error("column menu off screen");
        // Nothing chosen yet: no column marked, nothing kept, and the menu is the Backend column's.
        if (await page.locator(".cmd-report .report-col-filtered, .cmd-report button.active[aria-haspopup=menu]").count()) throw new Error("a column is marked before any choice");
        if (await page.evaluate(() => localStorage.getItem("agend.reportColumns.status")) !== null) throw new Error("a choice kept before any choice");
        if (!(await openMenu.getAttribute("aria-label"))?.endsWith(c.lang === "zh-TW" ? "後端" : "Backend")) throw new Error("wrong menu");
        await page.screenshot({ path: join(out, caseName(c) + "-status-menu.png") });
        const total = await page.locator(".cmd-report tbody tr").count();
        await openMenu.locator("[role=menuitemcheckbox]", { hasText: /^codex$/ }).click();
        const filtered = await page.locator(".cmd-report tbody tr").count();
        if (!(await opener(1).getAttribute("class"))?.includes("report-col-filtered")) throw new Error("the filtered column is not marked");
        if (!(filtered > 0 && filtered < total)) throw new Error(`codex filter: ${filtered} of ${total}`);
        await page.screenshot({ path: join(out, caseName(c) + "-status-menu-filtered.png") });
        // A long menu scrolls inside itself: its last item (Clear filter) is reachable and then fully on screen.
        const scroll = await openMenu.evaluate((el: any) => { el.scrollTop = el.scrollHeight; return { scrolls: el.scrollHeight > el.clientHeight + 1, top: el.scrollTop }; });
        const last = await openMenu.locator("[role=menuitem]").last().boundingBox();
        const vp = page.viewportSize();
        if (!last || last.y < 0 || last.y + last.height > vp.height + 1 || !(await inView())) throw new Error("menu end not reachable");
        if (scroll.scrolls) await page.screenshot({ path: join(out, caseName(c) + "-status-menu-end.png") });
        menuScrolls[caseName(c)] = scroll.scrolls;
        await page.keyboard.press("Escape"); await openMenu.waitFor({ state: "detached" });
        await opener(0).click(); await openMenu.waitFor();
        await openMenu.locator("[role=menuitemradio]").nth(1).click(); await openMenu.waitFor({ state: "detached" });
        const names = await page.locator(".cmd-report tbody tr td:first-child").allTextContents();
        // The report's order (report-columns.js compareText): Latin before CJK in both languages, then the language's own.
        const order = c.lang === "zh-TW" ? "zh-TW" : "en";
        const cjk = (t: string) => Number(/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u.test(t.trim()));
        const asc = (a: string, b: string) => (cjk(a) - cjk(b)) || a.trim().localeCompare(b.trim(), order, { numeric: true, sensitivity: "base" });
        if (names.join("\n") !== [...names].sort((a, b) => asc(b, a)).join("\n")) throw new Error("not Z to A: " + JSON.stringify(names));
        if (!(await page.locator("[data-report-clear]").count())) throw new Error("no clear button");
        await page.screenshot({ path: join(out, caseName(c) + "-status-sorted-filtered.png") });
        await page.reload(); await page.locator("#msgIn").waitFor();
        await page.locator("#msgIn").fill("/status"); await page.locator("#cmd-status").waitFor();
        await page.locator("#cmd-status").click(); await page.locator("#sendBtn").click();
        await page.locator(".cmd-report-status").waitFor();
        const kept = await page.locator(".cmd-report tbody tr td:first-child").allTextContents();
        if (kept.join("\n") !== names.join("\n")) throw new Error("not kept across a reload");
        await page.screenshot({ path: join(out, caseName(c) + "-status-after-reload.png") });
        await page.locator("[data-report-clear]").click();
        if (await page.locator(".cmd-report tbody tr").count() !== total) throw new Error("clear did not restore");
        columnChecks.push({ case: caseName(c), total, filtered, keptAfterReload: true, menuScrolls: menuScrolls[caseName(c)] });
      }
      // M-3943: the phone's side gutter — where the report's box starts and ends inside the viewport.
      const gutter = await page.locator(".cmd-report").evaluate((el: any) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(innerWidth - r.right) }; });
      results.push({ case: caseName(c), command, status: r.status(), columns: data.report.columns.length, renderedMs, ...geometry, overflow, reportOverflow, gutter });
      await page.locator(".cmd-head .icon-btn").click();
    }
    await ctx.close();
  }
  writeFileSync(join(out, "checks.json"), JSON.stringify(results, null, 2) + "\n");
  if (columnChecks.length) writeFileSync(join(out, "checks-columns.json"), JSON.stringify(columnChecks, null, 2) + "\n");
} finally { await fx.close(); }
