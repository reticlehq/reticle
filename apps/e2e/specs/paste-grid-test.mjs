// `paste` against a REAL browser: a grid that reads tab-separated text from `clipboardData` (#2285).
//
// The unit tests run in jsdom, which has no `ClipboardEvent` and no `DataTransfer`, so they install a
// stand-in and the action falls back to a plain `Event`. Only Chromium can show that the action
// builds a real `ClipboardEvent` whose `clipboardData` came from its constructor, that a React
// `onPaste` handler reads the rows and columns from it, and that the act verifies on the result.
//
// Needs next-smoke on :3100 (the route `/paste-grid`, a fixture that is not linked from the app).
import { chromium } from 'playwright';
import os from 'node:os';
import path from 'node:path';
import {
  start,
  TOOLS,
  BaselineStore,
  RecordingStore,
  FlowStore,
  ProjectStore,
  AnnotationStore,
  createNodeFileSystem,
} from '@reticlehq/server';
import { waitForSession } from '../wait-for-session.mjs';
import { waitUntil } from '../wait-until.mjs';
import { TEST_BRIDGE_PORT } from '../gate-harness.mjs';

const SID = 'next-smoke';
const APP = 'http://localhost:3100/paste-grid';
const PASTED = 'a\tb\nc\td';

let pass = 0;
let fail = 0;
const chk = (label, ok, detail = '') => {
  console.log(`   ${ok ? '✅' : '❌'} ${label}${detail ? `  — ${detail}` : ''}`);
  ok ? (pass += 1) : (fail += 1);
};

/** The text of each grid cell, row by row. */
const cellText = (page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="row"]')).map((row) =>
      Array.from(row.querySelectorAll('[role="gridcell"]')).map((cell) => cell.textContent ?? ''),
    ),
  );

console.log('\n=== paste puts tab-separated text into a real grid ===');

const server = await start({ port: TEST_BRIDGE_PORT, mcp: false });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(APP);
await waitForSession(() => server.bridge.sessions.list(), SID);

try {
  const reticleRoot = path.join(os.tmpdir(), `reticle-paste-grid-${process.pid}`, '.reticle');
  const fsp = createNodeFileSystem();
  const now = () => Date.now();
  const deps = {
    sessions: server.bridge.sessions,
    baselines: new BaselineStore(),
    recordings: new RecordingStore(),
    flows: new FlowStore(fsp, reticleRoot, { now }),
    project: new ProjectStore(fsp, reticleRoot, { now }),
    annotations: new AnnotationStore(),
    fs: fsp,
    reticleRoot,
    now,
  };
  const T = (n, a = {}) => TOOLS.find((t) => t.name === n).handler(deps, { sessionId: SID, ...a });

  // The page hydrates after a cold `next dev` compile, so wait for the grid itself rather than for a
  // number of milliseconds.
  const grid = await waitUntil(async () => {
    const found = (await T('reticle_query', { by: 'testid', value: 'paste-grid' })).elements[0];
    return found?.ref;
  });
  chk('the grid is on the page', 'string' === typeof grid, String(grid));

  const verdict = await T('reticle_act_and_wait', {
    ref: grid,
    action: 'paste',
    args: { text: PASTED },
    until: { kind: 'text', contains: 'Pasted 2 rows' },
    timeout_ms: 8000,
  });
  chk(
    'the paste act verifies on the grid it changed',
    'yes' === verdict.verified,
    `verified=${String(verdict.verified)} reason=${String(verdict.verifiedReason ?? '')}`,
  );

  const cells = await cellText(page);
  chk(
    'each cell holds its own column of its own row',
    JSON.stringify(cells) ===
      JSON.stringify([
        ['a', 'b'],
        ['c', 'd'],
      ]),
    JSON.stringify(cells),
  );

  const seen = await page.evaluate(() => globalThis.pasteSeen ?? null);
  chk('the handler received a real ClipboardEvent', true === seen?.clipboardEvent, JSON.stringify(seen));
  // An own `clipboardData` property is the fallback for an engine that ignores the init field.
  // Chromium honours that field, so here the data must come from the ClipboardEvent constructor.
  chk(
    'its clipboardData came from the constructor, not from the fallback',
    false === seen?.ownClipboardData,
    JSON.stringify(seen),
  );
  chk('the handler read the exact text', PASTED === seen?.text, JSON.stringify(seen?.text));

  // A field with no paste handler: a synthetic paste runs no default action in Chromium, so the text
  // is there only because the action inserts it, as a person's paste would.
  const field = (await T('reticle_query', { by: 'testid', value: 'paste-field' })).elements[0]?.ref;
  const plain = await T('reticle_act', { ref: field, action: 'paste', args: { text: 'note' } });
  chk(
    'a paste into a plain field reports the value changed',
    true === plain.result?.effect?.valueChanged,
    JSON.stringify(plain.result?.effect ?? {}),
  );
  const value = await page.evaluate(
    () => document.querySelector('[data-testid="paste-field"]')?.value ?? null,
  );
  chk('the plain field holds the pasted text', 'note' === value, JSON.stringify(value));
} finally {
  await browser.close();
  await server.close();
}

console.log(
  `\n${0 === fail ? '✅ PASTE / GRID VERIFIED' : '❌ PASTE / GRID FAILED'} (${String(pass)} passed, ${String(fail)} failed)`,
);
process.exit(0 === fail ? 0 : 1);
