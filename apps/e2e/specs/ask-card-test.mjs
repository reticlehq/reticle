import { TEST_BRIDGE_PORT } from '../gate-harness.mjs';
import { chromium } from 'playwright';
import { start, TOOLS, BaselineStore, RecordingStore, runTool } from '@reticlehq/server';
import { waitForSession } from '../wait-for-session.mjs';

/**
 * The ask loop, in a real browser, on the 4.0 control panel: an agent asks, the person answers in
 * the panel, and the answer reaches the agent with the id it asked under. Then a secret: the page
 * fills the field and the agent learns only that it was filled. Then the pointer tip names a step,
 * the person takes over, and the capsule shows the run.
 *
 * At every state, no two parts of Reticle overlap on the page (founder, 2026-12-03): the capsule,
 * the panel, the first-run sheet, the pointer tip and the takeover card. Only a real page has the
 * layout to prove it.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deps = { sessions: null, baselines: new BaselineStore(), recordings: new RecordingStore() };
const T = (n, a = {}) => TOOLS.find((t) => t.name === n).handler(deps, { sessionId: 'next-smoke', ...a });
let pass = 0;
let fail = 0;
const chk = (l, o, d = '') => {
  console.log(`   ${o ? '✅' : '❌'} ${l}${d ? '  — ' + d : ''}`);
  o ? pass++ : fail++;
};

/** The parts of Reticle on the page that a person reads. None may lie on another. */
const PARTS = {
  capsule: '[data-reticle-panel] .rh-capsule',
  panel: '[data-reticle-panel] .rh-panel',
  sheet: '[data-reticle-panel] .rh-sheet',
  tip: '[data-reticle-tip][data-tone]',
  takeover: '[data-reticle-takeover]',
};
const overlaps = () =>
  p.evaluate((parts) => {
    const boxes = Object.entries(parts)
      .map(([name, sel]) => {
        const el = document.querySelector(sel);
        if (el === null) return undefined;
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (r.width <= 0 || r.height <= 0 || 'none' === style.display || '0' === style.opacity) return undefined;
        return { name, l: r.left, t: r.top, r: r.right, b: r.bottom };
      })
      .filter((x) => x !== undefined);
    const hits = [];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const c = boxes[j];
        if (a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b) hits.push(`${a.name}/${c.name}`);
      }
    return { shown: boxes.map((x) => x.name), hits };
  }, PARTS);
const noOverlap = async (state) => {
  const o = await overlaps();
  chk(`${state}: no part of Reticle lies on another`, 0 === o.hits.length, JSON.stringify(o));
};

const server = await start({ port: TEST_BRIDGE_PORT, mcp: false });
deps.sessions = server.bridge.sessions;
const b = await chromium.launch({ headless: true });
const p = await b.newPage();
await p.goto('http://localhost:3100/');
await waitForSession(() => server.bridge.sessions.list(), 'next-smoke');
await sleep(500);

console.log('\n=== ask card: the agent asks, the person answers on the page (real browser) ===');

// 1. A choice, with the panel open: the question shows in the panel, and nothing overlaps.
await noOverlap('at rest, with the first-run sheet');
const welcomed = p.locator('[data-hud-act="welcomed"]');
if (await welcomed.count()) {
  await welcomed.click();
  await sleep(200);
}
await p.locator('[data-hud-act="panel"]').click();
await sleep(400);
await noOverlap('the panel open');
const asked = await T('reticle_session', {
  action: 'yield',
  ask: { kind: 'choice', question: 'Which plan should the test account use?', options: ['Monthly', 'Yearly'] },
});
chk('yield with an ask returns an askId', typeof asked.askId === 'string' && asked.askId.startsWith('ask-'), JSON.stringify(asked).slice(0, 90));
const card = p.locator('[data-reticle-panel] .rh-ask');
await card.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
chk('the question shows in the panel', (await card.count()) === 1 && /Which plan/.test((await card.textContent()) ?? ''));
const box = await card.boundingBox();
const vw = p.viewportSize();
chk('the question sits inside the window', box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= vw.width && box.y + box.height <= vw.height, JSON.stringify(box));
await noOverlap('an ask in the panel');
await card.locator('.rh-option', { hasText: 'Yearly' }).click();
await sleep(400);
chk('answering clears the question', (await card.count()) === 0);
await p.locator('[data-hud-act="panel"]').click(); // close the panel again for the steps below
await sleep(300);
const inbox = await T('reticle_session', { action: 'messages' });
const answer = (inbox.messages ?? []).find((m) => m.answer?.askId === asked.askId);
chk('the agent gets the answer under its askId', JSON.stringify(answer?.answer?.value) === '["Yearly"]', JSON.stringify(answer ?? inbox).slice(0, 120));

// 2. A secret, filled by the page itself.
const field = (await T('reticle_query', { by: 'testid', value: 'edit-field' })).elements[0].ref;
const secret = await T('reticle_session', { action: 'yield', ask: { kind: 'secret', question: 'Type the 2FA code', target: field } });
// The capsule says the person is needed; Answer opens the panel at the question.
await p.locator('[data-hud-act="answer"]').click();
const secretForm = p.locator('[data-reticle-panel] form[data-hud-form="answer-secret"]');
await secretForm.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
await noOverlap('a secret ask in the panel');
await secretForm.locator('input[type="password"]').fill('482913');
await secretForm.locator('button[type="submit"]').click();
await sleep(400);
chk('the page field now holds the code', (await p.locator('[data-testid="edit-field"]').inputValue()) === '482913');
const inbox2 = await T('reticle_session', { action: 'messages' });
const said = JSON.stringify(inbox2);
chk('the agent is told it was filled', /filled the field/.test(said), said.slice(0, 120));
chk('and never sees the code', !said.includes('482913'));
await p.locator('[data-hud-act="panel"]').click();
await sleep(300);

// 3. The pointer tip names a step.
const ping = (await T('reticle_query', { by: 'testid', value: 'ping-button' })).elements[0].ref;
// Through runTool, as a real MCP call goes: that is where an agent's `why` is sent to the page.
const acting = runTool(TOOLS.find((t) => t.name === 'reticle_act'), deps, { sessionId: 'next-smoke', ref: ping, action: 'click', why: 'The modal shows the server answer' });
await sleep(250);
const tip = await p.evaluate(() => {
  const el = document.querySelector('[data-reticle-tip]');
  return el ? { tone: el.getAttribute('data-tone'), text: el.textContent } : null;
});
await acting;
chk('the pointer tip names the step while it runs', tip !== null && tip.tone !== null && /ping/i.test(tip.text ?? ''), JSON.stringify(tip));
chk('and shows the agent\'s reason under it', /The modal shows the server answer/.test(tip?.text ?? ''), JSON.stringify(tip));
await noOverlap('the tip names a step');

// 4. The person uses the page while the agent drives: the page offers to pause it, never blocks.
// The quiet case (no card once the tip has gone) is proved in takeover-card.test.ts.
const takeover = p.locator('[data-reticle-takeover]');
const capsule = p.locator('[data-reticle-panel] .rh-capsule');
const close = (await T('reticle_query', { by: 'text', value: 'Close' })).elements.find((e) => /Close/.test(e.name ?? e.text ?? ''));
await T('reticle_act', { ref: close?.ref, action: 'click' }); // the agent closes the reply modal
chk('the agent\'s own click does not bring the card', close !== undefined && (await takeover.count()) === 0, JSON.stringify(close));
await p.mouse.click(40, 300); // a real, trusted click from the person, away from the panel
await takeover.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
chk('a person\'s click during a run asks if the agent should pause', (await takeover.count()) === 1);
await noOverlap('the takeover question');
// The person clicks near the panel's corner: the card opens beside the cursor, clear of the panel.
const vp = p.viewportSize();
await p.keyboard.press('Escape');
await takeover.locator('button', { hasText: 'Keep going' }).click().catch(() => undefined);
await sleep(200);
await T('reticle_act', { ref: close?.ref, action: 'click' }).catch(() => undefined);
await p.mouse.click(vp.width - 60, vp.height - 120);
await takeover.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
await noOverlap('the takeover question near the panel');
await takeover.locator('button', { hasText: 'Pause agent' }).click();
await sleep(400);
const held = JSON.stringify(await T('reticle_session', { action: 'messages' }));
chk('pausing tells the agent the person took over', /took over the app/.test(held), held.slice(0, 120));
chk('the capsule says the person has the controls', 'takeover' === (await capsule.getAttribute('data-mode')), await capsule.textContent());
chk('and no second box says it', (await takeover.isVisible().catch(() => false)) === false);
chk('and no tip says the agent works', (await p.locator('[data-reticle-tip][data-tone]').count()) === 0);
await noOverlap('the person holds the controls');
await p.locator('[data-hud-act="hand-back"]').click();
await sleep(400);
const back = JSON.stringify(await T('reticle_session', { action: 'messages' }));
chk('handing back gives the controls back', /gave the controls back/.test(back), back.slice(0, 120));
chk('and the capsule shows the agent again', 'takeover' !== (await capsule.getAttribute('data-mode')));

// 5. Between steps the pointer stays and its tip says the agent works: a person sees it, not only the DOM.
const addTask = (await T('reticle_query', { by: 'text', value: 'Add task' })).elements.find((e) => /Add task/.test(e.name ?? ''));
await T('reticle_act', { ref: addTask?.ref, action: 'click' });
await sleep(4600);
const working = p.locator('[data-reticle-tip][data-tone="work"]');
chk('between steps the tip says the agent works', /Agent working/.test((await working.textContent().catch(() => '')) ?? ''));
// isVisible() counts opacity 0 as visible, so read the pointer's own opacity.
const shownOpacity = await p.evaluate(() => getComputedStyle(document.querySelector('[data-reticle-cursor]')).opacity);
chk('and a person can see it: the pointer stays', '0' !== shownOpacity, `opacity ${shownOpacity}`);
// 5b. After 8 s with no step, Reticle may say one line of its own under the tip (Spotlight).
await sleep(4200);
const spot = await p.evaluate(() => document.querySelector('[data-reticle-spot]')?.textContent ?? '');
chk('after 8 s with no step, the tip says one Spotlight line', /★/.test(spot), spot);
if (process.env.SPOT_SHOT) await p.screenshot({ path: process.env.SPOT_SHOT });
// 5c. The capsule shows the run: Pause and Resume on it reach the daemon.
const bar = capsule;
chk('the capsule shows the run', await bar.isVisible(), await bar.textContent().catch(() => ''));
chk('and names the step', /Step \d/.test((await bar.textContent()) ?? ''), await bar.textContent());
await noOverlap('the capsule and the tip with a Spotlight line');
const planned = await T('reticle_intent', { action: 'declare', plan: ['Open the modal', 'Add a task', 'Pause and resume', 'End the run'] });
chk('plan on reticle_intent reaches the tab', true === planned?.plan?.shown, JSON.stringify(planned?.plan));
await sleep(700);
chk('and the capsule says "N of 4"', / of 4/.test((await bar.textContent()) ?? ''), await bar.textContent());
await p.locator('[data-hud-act="pause"]').click();
await sleep(600);
chk('Pause on the capsule pauses the run', /Paused by you/.test((await bar.textContent()) ?? '') && 'paused' === server.bridge.sessions.get('next-smoke')?.getState(), `${await bar.textContent()} / ${server.bridge.sessions.get('next-smoke')?.getState()}`);
await p.locator('[data-hud-act="resume"]').click();
await sleep(600);
chk('Resume on the capsule resumes it', 'active' === server.bridge.sessions.get('next-smoke')?.getState(), server.bridge.sessions.get('next-smoke')?.getState());
await T('reticle_act', { ref: addTask?.ref, action: 'click' });
await sleep(200);
chk('and the next step takes it away', '' === (await p.evaluate(() => document.querySelector('[data-reticle-spot]')?.textContent ?? '')));

// 6. After the agent hands the tab back, the person's click is just the person: no card.
await T('reticle_act', { ref: ping, action: 'click' });
await T('reticle_session', { action: 'yield' });
await sleep(300);
await p.keyboard.press('Escape');
await p.mouse.click(40, 300);
await sleep(300);
chk('after a yield, no tip says the agent works', (await p.locator('[data-reticle-tip][data-tone]').count()) === 0);
chk('and a person\'s click brings no card', (await takeover.count()) === 0);

// 7. A pause says the agent waits; a resume says it works again; the agent's end says the run ended.
// The same server path a press of Pause in the HUD takes: the session state, pushed to the page.
const live = server.bridge.sessions.get('next-smoke');
const closeAgain = (await T('reticle_query', { by: 'text', value: 'Close' })).elements.find((e) => /Close/.test(e.name ?? ''));
if (closeAgain !== undefined) {
  await T('reticle_act', { ref: closeAgain.ref, action: 'click' }); // step 6 left the reply modal open
}
await T('reticle_act', { ref: addTask?.ref, action: 'click' });
const tipNow = () => p.evaluate(() => { const el = document.querySelector('[data-reticle-tip]'); return { tone: el?.getAttribute('data-tone'), text: el?.textContent }; });
live.setState('paused');
await sleep(300);
const paused = await tipNow();
chk('a pause says the agent waits', 'paused' === paused.tone && /Paused\. The agent waits\./.test(paused.text ?? ''), JSON.stringify(paused));
live.setState('active');
await sleep(300);
chk('a resume says the agent works again', 'work' === (await tipNow()).tone, JSON.stringify(await tipNow()));
await T('reticle_session', { action: 'end' });
await sleep(300);
const done = await tipNow();
chk('the agent\'s end says the run ended', 'done' === done.tone && /Run ended/.test(done.text ?? ''), JSON.stringify(done));
// A Spotlight line under "Run ended" keeps it up longer (6 s), so it can be read.
await sleep(6500);
chk('and then the tip leaves', null === (await tipNow()).tone);

// 8. The agent goes to drive Reticle's own browser (a lease): this tab's bar says where, and leaves
// when it comes back. The same narration levels the daemon sends on acquire and release.
const mine = server.bridge.sessions.get('next-smoke');
mine.pushNarration('An agent is driving a separate leased context.', true, undefined, 'elsewhere');
await sleep(900);
const away = (await capsule.textContent().catch(() => '')) ?? '';
chk("while the agent drives Reticle's browser, this tab's capsule says so", /Working in Reticle's browser/.test(away) && (await capsule.isVisible()), away);
mine.pushNarration('The agent released its separate context.', true, undefined, 'here');
await sleep(900);
// The capsule stays: what leaves is the "Reticle's browser" state.
const home = (await capsule.textContent().catch(() => '')) ?? '';
const backMode = await capsule.getAttribute('data-mode').catch(() => null);
chk('and the capsule stops saying so when it comes back', !/Working in Reticle's browser/.test(home) && 'elsewhere' !== backMode, `${backMode} ${home}`);

console.log(`\n${fail === 0 ? '✅ ASK CARD VERIFIED' : '❌ FAILED'} (${pass} passed, ${fail} failed)`);
await b.close();
await server.close();
process.exit(fail === 0 ? 0 : 1);
