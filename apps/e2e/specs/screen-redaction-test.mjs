import { TEST_BRIDGE_PORT } from '../gate-harness.mjs';
import { chromium } from 'playwright';
import { start } from '@reticlehq/server';
import { ReticleCommand } from '@reticlehq/core';
import { waitForSession } from '../wait-for-session.mjs';

/**
 * Recording v1 blurs private data in the page before any frame is taken. jsdom proves which
 * elements are marked; only a real browser proves the marks become a blur that the compositor
 * draws: the computed `filter` of each planted element, in Chrome, over the real bridge.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
const chk = (l, o, d = '') => {
  console.log(`   ${o ? '✅' : '❌'} ${l}${d ? '  — ' + d : ''}`);
  o ? pass++ : fail++;
};

const server = await start({ port: TEST_BRIDGE_PORT, mcp: false });
const b = await chromium.launch({ headless: true });
const p = await b.newPage();
await p.goto('http://localhost:3100/');
await waitForSession(() => server.bridge.sessions.list(), 'next-smoke');
const session = server.bridge.sessions.get('next-smoke');

console.log('\n=== screen redaction: private data is blurred in the page (real browser) ===');

// Values planted for the test: made up, and shaped like the real thing.
await p.evaluate(() => {
  const box = document.createElement('section');
  box.id = 'planted';
  box.innerHTML = `
    <input id="pw" type="password" value="planted-pass">
    <span id="card">4111 1111 1111 1111</span>
    <span id="mail">ada.lovelace@example.com</span>
    <span id="rule" class="patient-name">Grace Hopper</span>
    <span id="control">Deploy finished in 12 s</span>`;
  document.body.append(box);
});
const filterOf = (id) =>
  p.evaluate((i) => getComputedStyle(document.getElementById(i)).filter, id);

const on = await session.command(ReticleCommand.SCREEN_REDACT, { on: true, rules: ['.patient-name'] });
const counts = on.result ?? on;
chk('the page answers the count per layer', counts.fields >= 1 && counts.shown >= 2 && 1 === counts.rules, JSON.stringify(counts));
for (const id of ['pw', 'card', 'mail', 'rule']) {
  const f = await filterOf(id);
  chk(`${id} is drawn blurred`, /blur\(/.test(f), f);
}
chk('the control text is not blurred', 'none' === (await filterOf('control')));

await p.evaluate(() => {
  const late = document.createElement('span');
  late.id = 'late';
  late.textContent = '+44 20 7946 0958';
  document.getElementById('planted').append(late);
});
await sleep(100);
chk('a phone number that appears later is blurred too', /blur\(/.test(await filterOf('late')));

await session.command(ReticleCommand.SCREEN_REDACT, { on: false });
const after = await Promise.all(['pw', 'card', 'mail', 'rule', 'late'].map(filterOf));
chk('off takes every blur away', after.every((f) => 'none' === f), JSON.stringify(after));

console.log(`\n${fail === 0 ? '✅ SCREEN REDACTION VERIFIED' : '❌ FAILED'} (${pass} passed, ${fail} failed)`);
await b.close();
await server.close();
process.exit(fail === 0 ? 0 : 1);
