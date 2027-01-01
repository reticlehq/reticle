// Requests from a same-origin frame, through the public MCP tools (#1717): the frame's first script,
// a click in the frame, a frame that navigates, a frame added later, and one removed mid-request.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createPortReservation } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpStdioClient, RETICLE_CLI } from '../../../bench/harness/mcp-client.mjs';
import { startOwnedDaemon, transportAlive, watchTransport } from '../gate-harness.mjs';
import { waitUntil } from '../wait-until.mjs';

const UNINSTRUMENTED = 'uninstrumented-frame';
const PAGES = {
  '/': `<!doctype html><html><head><title>Frame network</title></head><body>
    <button data-testid="add" onclick="add()">Add editor</button>
    <button data-testid="drop" onclick="document.getElementById('late').remove()">Drop editor</button>
    <iframe src="/editor/index.html" title="Editor"></iframe>
    <script>function add() {
      const frame = document.createElement('iframe');
      frame.id = 'late';
      frame.src = '/late.html';
      document.body.append(frame);
    }</script>`,
  // `api/save` is relative on purpose: it names /editor/api/save only against the frame's URL.
  // Each answer changes the frame, as an editor's "Saved" does. An ignored answer is its own finding.
  '/editor/index.html': `<!doctype html><html><head><title>Editor</title></head><body>
    <button data-testid="save" onclick="save()">Save</button>
    <button data-testid="next" onclick="location.href='/editor/second.html'">Next</button>
    <p id="state">Draft</p>
    <script>async function save() {
      await fetch('api/save', { method: 'POST' });
      document.getElementById('state').textContent = 'Saved';
    }</script>`,
  '/editor/second.html': `<!doctype html><html><head><title>Second</title></head><body>
    <button data-testid="publish" onclick="publish()">Publish</button>
    <p id="state">Loading</p>
    <script>
    const say = (text) => { document.getElementById('state').textContent = text; };
    fetch('/api/second-boot', { method: 'POST' }).then(() => say('Ready'));
    function publish() {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', '/api/publish');
      xhr.onload = () => say('Published');
      xhr.send();
    }</script>`,
  '/late.html': `<!doctype html><html><head><title>Late</title></head><body>
    <p id="state">Loading</p>
    <script>fetch('/api/late-boot', { method: 'POST' })
      .then(() => { document.getElementById('state').textContent = 'Ready'; });</script>
    <button data-testid="hang" onclick="fetch('/api/hang', { method: 'POST' })">Hang</button>`,
};
const app = createServer((request, response) => {
  // A lease adds its own query parameters to the page's URL.
  const { pathname } = new URL(request.url, 'http://fixture');
  const page = PAGES[pathname];
  if (page !== undefined) {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`${page}</body></html>`);
  } else if (pathname !== '/api/hang') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  }
});

let pass = 0;
let fail = 0;
const say = (line) => process.stdout.write(`${line}\n`);
const check = (label, ok, detail) => {
  say(`   ${ok ? '✅' : '❌'} ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`);
  ok ? (pass += 1) : (fail += 1);
};
const scratch = await mkdtemp(join(tmpdir(), 'reticle-frame-network-'));
let port;
let daemon;
let client;
let watch;
let sessionId;

const call = async (name, args = {}) => {
  assert.equal(await transportAlive(port), true, 'INCONCLUSIVE: test daemon unavailable');
  const { result, text } = await client.callTool(name, { sessionId, ...args }, 30_000);
  return result.structuredContent ?? JSON.parse(text);
};
const refOf = async (testid) => {
  const found = await waitUntil(async () => {
    const queried = await call('reticle_query', { by: 'testid', value: testid });
    return queried.elements?.[0]?.ref;
  });
  assert.equal(typeof found, 'string', `missing fixture control ${testid}`);
  return found;
};
const clickAndWait = async (testid, until) =>
  call('reticle_act_and_wait', {
    ref: await refOf(testid),
    action: 'click',
    args: { confirmDangerous: true },
    until,
  });
const requests = async (urlContains) => {
  const observed = await call('reticle_observe', { since: 0, filters: ['net.request'], max_events: 200 });
  return (observed.events ?? []).filter((e) => String(e.data?.url ?? '').includes(urlContains));
};
const net = (method, urlContains) => ({ kind: 'net', method, urlContains, status: 200 });
// `status` alone does not show that the patch was in time: Chromium's resource timing has it too, and
// names the same initiator, `fetch`. Only the patched call knows its method and its call site.
const fromPatch = (record) => record?.data?.method === 'POST' && record.data.initiator === 'fetch'
  && typeof record.data.initiatorStack === 'string';
const proved = (answer) => answer.verified === 'yes' && answer.verdict?.pass === true;
const spots = (answer) => (answer.coverage_spots ?? []).filter((s) => UNINSTRUMENTED === s.kind);

say('\n=== FRAME NETWORK: requests from a same-origin frame, in real Chromium ===');
try {
  await new Promise((resolve, reject) => {
    app.once('error', reject);
    app.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${String(app.address().port)}`;
  const reservation = createPortReservation();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const env = {
    RETICLE_STATE_DIR: scratch, RETICLE_PAIRING_TOKEN_DIR: scratch,
    RETICLE_PORT: String(port), RETICLE_TELEMETRY: '0', RETICLE_ADVERTISE_ALL_TOOLS: '1',
  };
  daemon = await startOwnedDaemon(port, { cliPath: RETICLE_CLI, cwd: scratch, env });
  watch = watchTransport(port);
  client = new McpStdioClient('node', [RETICLE_CLI, 'mcp', '--port', String(port)], env, { cwd: scratch });
  await client.start();
  const lease = await call('reticle_lease', { action: 'acquire', url: `${origin}/` });
  assert.equal(lease.ready, true, JSON.stringify(lease));
  sessionId = lease.sessionId;

  const saved = await clickAndWait('save', net('POST', 'api/save'));
  check('a click in the frame proves its POST', proved(saved), saved);
  const [save] = await requests('api/save');
  check('the record carries the frame URL', save?.data?.frameUrl === `${origin}/editor/index.html`, save);

  const moved = await clickAndWait('next', net('POST', '/api/second-boot'));
  check('the first script of the next document in the frame is seen', proved(moved), moved);
  const [boot] = await requests('/api/second-boot');
  check('its record came from the patched fetch, not from resource timing', fromPatch(boot), boot);
  const published = await clickAndWait('publish', net('PUT', '/api/publish'));
  check('an XHR after the frame navigated is seen', proved(published), published);
  const [publish] = await requests('/api/publish');
  check('its record carries the new frame URL', publish?.data?.frameUrl === `${origin}/editor/second.html`, publish);

  const added = await clickAndWait('add', net('POST', '/api/late-boot'));
  check('the first script of a frame added after connect is seen', proved(added), added);
  const [lateBoot] = await requests('/api/late-boot');
  check('that record came from the patched fetch too', fromPatch(lateBoot), lateBoot);
  const verdict = await call('reticle_assert', {
    predicate: net('POST', '/api/late-boot'), since: 0, timeout_ms: 0,
  });
  check('no frame is declared uninstrumented', verdict.pass === true && spots(verdict).length === 0, verdict);

  const hang = await call('reticle_act', {
    ref: await refOf('hang'), action: 'click', args: { confirmDangerous: true },
  });
  const settledNow = () => call('reticle_assert', {
    predicate: { kind: 'settled', quietMs: 100 }, since: hang.since, timeout_ms: 0,
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const open = await settledNow();
  check('settled does not hold while a frame request is in flight', open.pass === false, open);
  await call('reticle_act', { ref: await refOf('drop'), action: 'click', args: { confirmDangerous: true } });
  // No `status` and no `ok` in this check: it asks only whether the call was made. An unanswered
  // request must not prove it, as it does not for a request of the page itself (#1944).
  const hangNow = () => call('reticle_assert', {
    predicate: { kind: 'net', method: 'POST', urlContains: '/api/hang' }, since: hang.since, timeout_ms: 0,
  });
  const unloaded = await waitUntil(async () => {
    const answer = await hangNow();
    return JSON.stringify(answer).includes('unloaded') ? answer : undefined;
  });
  check('a request whose frame went away is unknown, and the answer says why',
    unloaded?.verified === 'unknown' && unloaded.verdict?.pass !== true, unloaded ?? (await hangNow()));
  check('it is not recorded as answered', (await requests('/api/hang')).length === 0, await requests('/api/hang'));
  const quiet = await waitUntil(async () => {
    const answer = await settledNow();
    return answer.pass === true ? answer : undefined;
  });
  check('settled holds after the frame is gone', quiet?.pass === true, await settledNow());
  assert.equal(watch.stop().aliveThroughout, true, 'INCONCLUSIVE: daemon disappeared during the spec');
  watch = undefined;
} finally {
  watch?.stop();
  if (sessionId !== undefined) {
    await call('reticle_lease', { action: 'release', sessionId }).catch(() => undefined);
  }
  await client?.stop();
  await daemon?.stop();
  app.closeAllConnections();
  await new Promise((resolve) => app.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
say(`\n${fail === 0 ? '✅' : '❌'} FRAME NETWORK (${pass} passed, ${fail} failed)`);
process.exitCode = fail === 0 ? 0 : 1;
