/**
 * M-4558 (Fable on #5311): a sub-topic's Needs you card for a worktree whose discard digest couldn't be made (a nested
 * repository, or a worktree that couldn't be read) says so: Discard keeps it until the person has cleaned it up there.
 * Discard stays offered — once the worktree is clean (or gone) it passes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { deriveNeedsYou } from "../src/needs-you.js";
import { page, settle, type AppPage } from "./helpers/app-harness.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });
const pending = (over: Record<string, unknown> = {}) => ({ child: "dev-sub1", parent: "dev", title: "Plan", path: "/w/dev-sub1", branch: "sub/dev/plan", files: ["a.txt"],
  changes: 1, since: 1, identity: "x|y", id: "card1", ...over });

describe("M-4558 an unchecked worktree on the Needs you card", () => {
  it("the item is marked unchecked only when the card has no digest", () => {
    const item = (over: Record<string, unknown>) => deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined, subTopicDeletes: [pending(over) as never] } as never).find((i) => i.reason === "sub_topic_uncommitted")!;
    expect(item({}).subTopicPending?.unchecked).toBe(true);
    expect(item({ preview: "a".repeat(64) }).subTopicPending?.unchecked).toBeUndefined();
    expect(JSON.stringify(item({ preview: "a".repeat(64) }))).not.toContain("a".repeat(64));   // the digest never reaches the page
  });

  it("the card says what Discard does with it and where to clean up, in EN and zh-TW; Discard is still offered", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_lang: "en" } }); mounted.push(pg);
    const i18n = await import("/assets/app-i18n.js") as any;
    await import("/assets/app-needs.js");
    i18n.setLang("en", { store: false });
    expect(i18n.t("subTopicNeeds.unchecked", "/w/dev-sub1")).toBe("AgEnD can't check what this worktree holds (for example, a nested repository). Discard checks it again: if changes are left, the folder stays. If it's clean, it's deleted. To have it deleted, clean it up in /w/dev-sub1 yourself first.");
    i18n.setLang("zh-TW", { store: false });
    expect(i18n.t("subTopicNeeds.unchecked", "/w/dev-sub1")).toBe("AgEnD 無法檢查這個 worktree 的內容（例如裡面有另一個儲存庫）。選「捨棄」會再檢查一次。如果還有變更，資料夾會保留。如果沒有，資料夾就會刪除。想刪除的話，請先自行到 /w/dev-sub1 清理。");
    expect(i18n.t("subTopicNeeds.unchecked", "x")).not.toContain("；");
    i18n.setLang("en", { store: false });
    const src = (await import("node:fs")).readFileSync(new URL("../src/ui/panel-needs.js", import.meta.url), "utf8");
    expect(src).toContain('${item.subTopicPending.unchecked ? html`<p class="n-detail" data-sub-topic-unchecked="">${t("subTopicNeeds.unchecked", item.subTopicPending.path)}</p>` : null}');
    // Discard keeps its button whatever the flag (a cleaned-up worktree passes).
    expect(src).toMatch(/<button type="button" class="btn btn-sm btn-danger" disabled=\$\{!!pendingAck\} onClick=\$\{discardPending\}>/);
    await settle();
  });
});
