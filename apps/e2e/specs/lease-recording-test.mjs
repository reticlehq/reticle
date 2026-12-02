// A lease acquired with record: true writes blurred screencast frames and a manifest (recording v1).
// Prints through process.stdout.write: the repository asks for no console logging.
//
// A unit test cannot see a real screencast, a real reload or the page's own blur. Here a real
// Chromium lease records a page that holds a typed password and an email it shows. The page is
// reloaded mid-run: frames of the new document must wait until it confirms its blur again. Release
// must answer what was kept and what was left out, and the files must be on disk.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { McpStdioClient, RETICLE_CLI } from '../../../bench/harness/mcp-client.mjs';
import { TEST_BRIDGE_PORT, startOwnedDaemon, transportAlive } from '../gate-harness.mjs';

const html = `<!doctype html><html><head><title>Recording</title></head><body>
<label>Password <input id="pw" type="password" value="hunter2-very-secret"></label>
<p id="mail">ada.lovelace@example.com</p>
<p id="control">Deploy finished in 12 s</p>
<button data-testid="tick" onclick="document.getElementById('control').textContent = 'Deploy finished at ' + Date.now()">Tick</button>
</body></html>`;

const app = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(html);
});

let pass = 0;
let fail = 0;
const say = (line) => process.stdout.write(`${line}\n`);
const check = (label, ok, detail = '') => {
  say(`   ${ok ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
  ok ? (pass += 1) : (fail += 1);
};
const scratch = await mkdtemp(join(tmpdir(), 'reticle-recording-'));
const env = {
  RETICLE_STATE_DIR: scratch,
  RETICLE_PAIRING_TOKEN_DIR: scratch,
  RETICLE_PORT: String(TEST_BRIDGE_PORT),
  RETICLE_TELEMETRY: '0',
  RETICLE_ADVERTISE_ALL_TOOLS: '1',
};
let daemon;
let client;
let sessionId;
let recordingDir;

const call = async (name, args = {}) => {
  assert.equal(await transportAlive(TEST_BRIDGE_PORT), true, 'INCONCLUSIVE: test daemon unavailable');
  const { result, text } = await client.callTool(name, args, 30_000);
  return result.structuredContent ?? JSON.parse(text);
};

say('\n=== LEASE RECORDING: blurred frames and a manifest, across a reload ===');
try {
  await new Promise((resolve, reject) => {
    app.once('error', reject);
    app.listen(0, '127.0.0.1', resolve);
  });
  const address = app.address();
  assert(address && typeof address === 'object');
  daemon = await startOwnedDaemon(TEST_BRIDGE_PORT, { cliPath: RETICLE_CLI, cwd: scratch, env });
  client = new McpStdioClient('node', [RETICLE_CLI, 'mcp', '--port', String(TEST_BRIDGE_PORT)], env, {
    cwd: scratch,
  });
  await client.start();
  const startedAt = Date.now();
  const lease = await call('reticle_lease', {
    action: 'acquire',
    url: `http://127.0.0.1:${String(address.port)}/`,
    record: true,
  });
  assert.equal(lease.ready, true, JSON.stringify(lease));
  sessionId = lease.sessionId;
  recordingDir = lease.recording?.dir;
  check('acquire with record: true says where the frames go', 'string' === typeof lease.recording?.dir, JSON.stringify(lease.recording ?? lease.recordingRefused));

  const tick = (await call('reticle_query', { sessionId, by: 'testid', value: 'tick' })).elements?.[0]?.ref;
  for (let i = 0; i < 3; i += 1) {
    await call('reticle_act', { sessionId, ref: tick, action: 'click' });
    await delay(300);
  }
  await call('reticle_navigate', { sessionId, reload: true });
  await delay(2500);
  const tickAgain = (await call('reticle_query', { sessionId, by: 'testid', value: 'tick' })).elements?.[0]?.ref;
  // A check, not only a step: its chapter carries the verdict.
  await call('reticle_act_and_wait', { sessionId, ref: tickAgain, action: 'click', until: { kind: 'text', contains: 'Deploy finished at' } });
  await delay(800);

  const released = await call('reticle_lease', { action: 'release', sessionId });
  sessionId = undefined;
  const rec = released.recording;
  check('release answers what the recording kept', 0 < (rec?.frames ?? 0), JSON.stringify(rec));
  check('and what the page blurred: the typed password and the email', 1 <= (rec?.redacted?.fields ?? 0) && 1 <= (rec?.redacted?.shown ?? 0), JSON.stringify(rec?.redacted));
  check('and what it left out, as counts', ['overCap', 'unconfirmed', 'throttled'].every((k) => 'number' === typeof rec?.dropped?.[k]), JSON.stringify(rec?.dropped));
  // One frame per 200 ms, plus the last frame of a burst: at most two per interval.
  const seconds = (Date.now() - startedAt) / 1000;
  check('at most 10 frames a second are kept, though the page paints far more', (rec?.frames ?? 0) <= Math.ceil(seconds * 10) && 0 < (rec?.dropped?.throttled ?? 0), `${String(rec?.frames)} frames in ${seconds.toFixed(1)} s`);

  const dir = lease.recording?.dir ?? '';
  const files = await readdir(dir).catch(() => []);
  const frames = files.filter((f) => f.endsWith('.jpg'));
  check('every frame it counted is on disk', frames.length === rec?.frames, `${String(frames.length)} files`);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  check('the manifest lists the frames in order, with times', manifest.frames.length === frames.length && manifest.frames.every((f, i) => 0 === i || f.at >= manifest.frames[i - 1].at));
  const steps = manifest.chapters ?? [];
  check('the manifest marks the agent steps as chapters, inside the recording', 4 <= steps.length && steps.every((c) => c.at >= manifest.startedAt && c.at <= manifest.endedAt && 'string' === typeof c.tool), JSON.stringify(steps.map((c) => `${c.tool}${c.action ? ':' + c.action : ''}`)));
  check('and no chapter holds a value typed into the page', !JSON.stringify(steps).includes('hunter2'));
  const checked = steps.find((c) => c.verified !== undefined);
  check('the check is a chapter that carries its verdict', 'yes' === checked?.verified && 'string' === typeof checked?.claim, JSON.stringify(checked));
  // ffmpeg is optional: with it, a real .mp4 (an `ftyp` box at byte 4); without it, a reason.
  if (rec?.video !== undefined) {
    const mp4 = await readFile(join(dir, rec.video)).catch(() => Buffer.alloc(0));
    check('with ffmpeg installed, the recording has a video', 'ftyp' === mp4.subarray(4, 8).toString('latin1') && manifest.video === rec.video, `${String(mp4.length)} bytes`);
  } else {
    check('without ffmpeg, the answer says why there is no video', 'string' === typeof rec?.videoSkipped && 0 < rec.videoSkipped.length, rec?.videoSkipped);
  }
  const first = await readFile(join(dir, frames[0] ?? 'missing'));
  check('a frame is a JPEG', 0xff === first[0] && 0xd8 === first[1]);
  const lastAt = manifest.frames.at(-1)?.at ?? 0;
  check('frames were kept after the reload, once the new page confirmed its blur', lastAt > manifest.startedAt + 2500, `last frame ${String(lastAt - manifest.startedAt)} ms after start`);
} finally {
  if (sessionId !== undefined) {
    await call('reticle_lease', { action: 'release', sessionId }).catch(() => undefined);
  }
  await client?.stop();
  await daemon?.stop();
  app.closeAllConnections();
  await new Promise((resolve) => app.close(resolve));
  await rm(scratch, { recursive: true, force: true });
  // An app with no project of its own records under the machine's ~/.reticle: never leave it there.
  if (recordingDir !== undefined) await rm(recordingDir, { recursive: true, force: true });
}
say(`\n${fail === 0 ? '✅ LEASE RECORDING VERIFIED' : '❌ LEASE RECORDING FAILED'} (${String(pass)} passed, ${String(fail)} failed)`);
process.exitCode = fail === 0 ? 0 : 1;
