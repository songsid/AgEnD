// #3731 PR C: an ACP agent's waiting permission request under Needs you, in every matrix case (desk/phone × light/dark × en/zh-TW).
// Real web app on a scratch FleetManager; no agent or provider starts. The card is posted by the fleet's own path (postRemoteCard, as the
// runner's remote_card event does) and drawn under Needs you by the existing shared PromptCard.
//   PHASE=before: the same request as a CLI dialog card (how a build without this PR's Needs you mapping listed it: a question,
//                 with the terminal card's hint).
//   PHASE=after:  this PR (a permission item, the permission card's own words, no terminal).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { bootFixture, matrix, caseName } from '../smoke-fixture/index.mts';
const phase = process.env.PHASE;
if (phase !== 'before' && phase !== 'after') throw new Error('PHASE must be before or after');
const out = process.env.OUT!; mkdirSync(out, { recursive: true });
const fx = await bootFixture({ port: Number(process.env.HP || 49731), instances: 2, classic: false });
try {
  const { setLocale } = await import(process.env.REPO! + '/src/locale.ts');
  const fm = fx.fm, agent = fx.instances[1]!.name;
  const card = { kind: 'question', identity: 'acp-permission:perm-0-a1b2c3d4-1-1', title: 'Permission', question: 'Permission request: Execute `npm test` — npm test',
    page: 'options', options: [{ n: 1, title: 'Allow once', recommended: false, description: null }, { n: 2, title: 'Deny', recommended: false, description: null },
      { n: 3, title: 'Cancel the turn', recommended: false, description: null }], freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true,
    ...(phase === 'after' ? { acpPermission: true } : {}) };
  for (const c of matrix()) {
    setLocale(c.lang === 'zh-TW' ? 'zh-TW' : 'en');
    fm.retireRemoteCard(agent, null);
    await fm.postRemoteCard(agent, card);          // the fleet's own path: on a web-only fleet the card goes to the dashboard
    const p = await fx.page(c);
    const errors: string[] = []; p.page.on('pageerror', (e: Error) => errors.push(e.message));
    await p.page.emulateMedia({ reducedMotion: 'reduce' });
    await p.page.goto(fx.base + '/ui/needs');
    await p.page.locator('.n-item').first().waitFor();
    await p.page.screenshot({ path: join(out, `${phase}-${caseName(c)}.png`) });
    const title = await p.page.locator('.n-item').first().innerText();
    console.log(JSON.stringify({ phase, case: caseName(c), errors, title: title.replace(/\s+/g, ' ').slice(0, 200) }));
    if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
    await p.page.context().close();
  }
} finally { await fx.close(); }
