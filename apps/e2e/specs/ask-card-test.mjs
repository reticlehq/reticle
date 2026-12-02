import { TEST_BRIDGE_PORT } from '../gate-harness.mjs';
import { chromium } from 'playwright';
import { start, TOOLS, BaselineStore, RecordingStore, runTool } from '@reticlehq/server';
import { waitForSession } from '../wait-for-session.mjs';

/**
 * The ask loop, in a real browser: an agent asks, the person answers on the card next to its
 * pointer, and the answer reaches the agent with the id it asked under. Then a secret: the page
 * fills the field and the agent learns only that it was filled. Then the pointer tip names a step.
 *
 * jsdom proves the card's logic; only a real page proves the three halves meet: the yield pushes
 * `ask`, the HUD draws it over a running app, and the click comes back as `control.answers`.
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

const server = await start({ port: TEST_BRIDGE_PORT, mcp: false });
deps.sessions = server.bridge.sessions;
const b = await chromium.launch({ headless: true });
const p = await b.newPage();
await p.goto('http://localhost:3100/');
await waitForSession(() => server.bridge.sessions.list(), 'next-smoke');
const skip = p.locator('[data-reticle-tour-target="skip"]');
if (await skip.count()) {
  await skip.click();
  await sleep(200);
}

console.log('\n=== ask card: the agent asks, the person answers on the page (real browser) ===');

// 1. A choice, with the HUD panel open: the card must not sit under it.
await p.locator('[data-reticle-dock]').click();
await sleep(500);
const asked = await T('reticle_session', {
  action: 'yield',
  ask: { kind: 'choice', question: 'Which plan should the test account use?', options: ['Monthly', 'Yearly'] },
});
chk('yield with an ask returns an askId', typeof asked.askId === 'string' && asked.askId.startsWith('ask-'), JSON.stringify(asked).slice(0, 90));
const card = p.locator(`[data-reticle-ask="${asked.askId}"]`);
await card.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
chk('the card shows on the page with the question', (await card.count()) === 1 && /Which plan/.test((await card.textContent()) ?? ''));
const box = await card.boundingBox();
const vw = p.viewportSize();
chk('the card sits inside the window', box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= vw.width && box.y + box.height <= vw.height, JSON.stringify(box));
// Seen in a live run: the yield opened the HUD panel, and the card sat under it with its question cut off.
await sleep(400);
const cardBox = await card.boundingBox();
const hudBox = await p.evaluate(() => {
  const rs = ['[data-reticle-dock]', '[data-reticle-chat-panel]'].map((s) => document.querySelector(s)?.getBoundingClientRect()).filter((r) => r && r.width > 0 && r.height > 0);
  return { x: Math.min(...rs.map((r) => r.left)), y: Math.min(...rs.map((r) => r.top)), r: Math.max(...rs.map((r) => r.right)), b: Math.max(...rs.map((r) => r.bottom)) };
});
const under = cardBox !== null && cardBox.x < hudBox.r && hudBox.x < cardBox.x + cardBox.width && cardBox.y < hudBox.b && hudBox.y < cardBox.y + cardBox.height;
chk('the card is not under the open HUD panel', !under, JSON.stringify({ cardBox, hudBox }));
await card.locator('button', { hasText: 'Yearly' }).click();
await p.locator('[data-reticle-dock]').click(); // close the panel again for the steps below
await sleep(400);
chk('answering closes the card', (await card.count()) === 0);
const inbox = await T('reticle_session', { action: 'messages' });
const answer = (inbox.messages ?? []).find((m) => m.answer?.askId === asked.askId);
chk('the agent gets the answer under its askId', JSON.stringify(answer?.answer?.value) === '["Yearly"]', JSON.stringify(answer ?? inbox).slice(0, 120));

// 2. A secret, filled by the page itself.
const field = (await T('reticle_query', { by: 'testid', value: 'edit-field' })).elements[0].ref;
const secret = await T('reticle_session', { action: 'yield', ask: { kind: 'secret', question: 'Type the 2FA code', target: field } });
const secretCard = p.locator(`[data-reticle-ask="${secret.askId}"]`);
await secretCard.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
await secretCard.locator('input[type="password"]').fill('482913');
await secretCard.locator('button', { hasText: 'Fill' }).click();
await sleep(400);
chk('the page field now holds the code', (await p.locator('[data-testid="edit-field"]').inputValue()) === '482913');
const inbox2 = await T('reticle_session', { action: 'messages' });
const said = JSON.stringify(inbox2);
chk('the agent is told it was filled', /filled the field/.test(said), said.slice(0, 120));
chk('and never sees the code', !said.includes('482913'));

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

// 4. The person uses the page while the agent drives: the HUD offers to pause it, never blocks.
// The quiet case (no card once the tip has gone) is proved in takeover-card.test.ts.
const takeover = p.locator('[data-reticle-takeover]');
const close = (await T('reticle_query', { by: 'text', value: 'Close' })).elements.find((e) => /Close/.test(e.name ?? e.text ?? ''));
await T('reticle_act', { ref: close?.ref, action: 'click' }); // the agent closes the reply modal
chk('the agent\'s own click does not bring the card', close !== undefined && (await takeover.count()) === 0, JSON.stringify(close));
await p.mouse.click(40, 300); // a real, trusted click from the person, away from the HUD
await takeover.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
chk('a person\'s click during a run brings the takeover card', (await takeover.count()) === 1);
const at = await takeover.boundingBox();
chk('the card opens at the person\'s cursor', at !== null && Math.abs(at.x - 56) < 2 && Math.abs(at.y - 316) < 2, JSON.stringify(at));
await takeover.locator('button', { hasText: 'Pause agent' }).click();
await sleep(400);
const held = JSON.stringify(await T('reticle_session', { action: 'messages' }));
chk('pausing tells the agent the person took over', /took over the app/.test(held), held.slice(0, 120));
chk('the card says the person has the controls', /You have the controls/.test((await takeover.textContent()) ?? ''));
chk('and no tip says the agent works', (await p.locator('[data-reticle-tip][data-tone]').count()) === 0);
await takeover.locator('button', { hasText: 'Resume agent' }).click();
await sleep(400);
const back = JSON.stringify(await T('reticle_session', { action: 'messages' }));
chk('resuming gives the controls back', /gave the controls back/.test(back), back.slice(0, 120));
chk('and the card leaves', (await takeover.count()) === 0);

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
// 5c. With the panel closed, the dock grows into the run bar: Pause and Resume on it reach the daemon.
const minBtn = p.locator('[data-reticle-min-btn]');
if (await minBtn.isVisible().catch(() => false)) await minBtn.click();
await sleep(700);
const bar = p.locator('[data-reticle-runbar]');
chk('with the panel closed, the run bar shows the run', await bar.isVisible(), await bar.textContent().catch(() => ''));
chk('and names the browser and the step', /Chrome/.test((await bar.textContent()) ?? '') && /Step \d/.test((await bar.textContent()) ?? ''), await bar.textContent());
if (process.env.RUNBAR_SHOT) await p.screenshot({ path: process.env.RUNBAR_SHOT });
const planned = await T('reticle_intent', { action: 'declare', plan: ['Open the modal', 'Add a task', 'Pause and resume', 'End the run'] });
chk('plan on reticle_intent reaches the tab', true === planned?.plan?.shown, JSON.stringify(planned?.plan));
await sleep(700);
chk('and the run bar says "N of 4"', / of 4/.test((await bar.textContent()) ?? ''), await bar.textContent());
await p.locator('[data-reticle-runbar-btn="pause"]').click();
await sleep(600);
chk('Pause on the bar pauses the run', /Paused by you/.test((await bar.textContent()) ?? '') && 'paused' === server.bridge.sessions.get('next-smoke')?.getState(), `${await bar.textContent()} / ${server.bridge.sessions.get('next-smoke')?.getState()}`);
if (process.env.RUNBAR_SHOT) await p.screenshot({ path: process.env.RUNBAR_SHOT.replace('.png', '-paused.png') });
await p.locator('[data-reticle-runbar-btn="resume"]').click();
await sleep(600);
chk('Resume on the bar resumes it', 'active' === server.bridge.sessions.get('next-smoke')?.getState(), server.bridge.sessions.get('next-smoke')?.getState());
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
const away = (await p.locator('[data-reticle-runbar]').textContent().catch(() => '')) ?? '';
chk("while the agent drives Reticle's browser, this tab's bar says so", /Working in Reticle's browser/.test(away) && (await p.locator('[data-reticle-runbar]').isVisible()), away);
if (process.env.RUNBAR_SHOT) await p.screenshot({ path: process.env.RUNBAR_SHOT.replace('.png', '-offscreen.png') });
mine.pushNarration('The agent released its separate context.', true, undefined, 'here');
await sleep(900);
// The run bar is the HUD in 4.0 and stays: what leaves is the "Reticle's browser" state.
const home = (await p.locator('[data-reticle-runbar]').textContent().catch(() => '')) ?? '';
const backMode = await p.locator('[data-reticle-runbar]').getAttribute('data-mode').catch(() => null);
chk('and the bar stops saying so when it comes back', !/Working in Reticle's browser/.test(home) && 'offscreen' !== backMode, `${backMode} ${home}`);

console.log(`\n${fail === 0 ? '✅ ASK CARD VERIFIED' : '❌ FAILED'} (${pass} passed, ${fail} failed)`);
await b.close();
await server.close();
process.exit(fail === 0 ? 0 : 1);
