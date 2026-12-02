// What a recording costs (reticle_lease record: true), measured against the same run without one.
//
//   node bench/recording/cost.mjs [seconds]
//
// One page that never goes quiet (a CSS animation and a clock that ticks every 100 ms, the worst
// realistic case for a screencast, which sends a frame on every paint) is leased and driven for the
// same window twice per repeat: once recording, once not, in alternating order so warm-up cannot
// favour either. For each run it reports:
//
//   cpuS        CPU seconds of the daemon and every process under it (the leased Chrome included,
//               which is where the screencast is encoded), from `ps`, over the window
//   frames      frames kept, and what was left out (throttled, unconfirmed, over the cap)
//   diskKB      the recording's folder on disk
//   videoKB     recording.mp4, when ffmpeg is installed
//   releaseMs   how long release took: with a recording that includes writing the manifest and,
//               when ffmpeg is installed, encoding recording.mp4
//
// Not a gate: it prints numbers for the release notes and for the next budget review.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { McpStdioClient, RETICLE_CLI } from '../harness/mcp-client.mjs';
import { TEST_BRIDGE_PORT, startOwnedDaemon } from '../../apps/e2e/gate-harness.mjs';

const WINDOW_S = Number(process.argv[2] ?? 20);
const REPEATS = 2;
const say = (line) => process.stdout.write(`${line}\n`);

const html = `<!doctype html><html><head><title>Recording cost</title><style>
@keyframes spin{to{transform:rotate(360deg)}}
.spinner{width:60px;height:60px;border:6px solid #3b82f6;border-top-color:transparent;border-radius:50%;animation:spin 1s linear infinite}
</style></head><body>
<div class="spinner"></div><p id="clock">0</p>
<label>Password <input type="password" value="hunter2-very-secret"></label>
<p>ada.lovelace@example.com</p>
<button data-testid="tick" onclick="document.getElementById('clock').dataset.clicked='1'">Tick</button>
<script>let n=0;setInterval(()=>{document.getElementById('clock').textContent=String(++n)},100)</script>
</body></html>`;

/** CPU seconds of `root` and every process under it, from one `ps` listing. */
function treeCpuSeconds(root) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .map(([pid, ppid, time]) => ({ pid: Number(pid), ppid: Number(ppid), time }));
  const seconds = (time) => {
    // [[dd-]hh:]mm:ss[.cc]
    const [days, rest] = time.includes('-') ? time.split('-') : ['0', time];
    const parts = rest.split(':').map(Number);
    while (parts.length < 3) parts.unshift(0);
    return Number(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  };
  const children = new Map();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  let total = 0;
  const stack = rows.filter((row) => row.pid === root);
  while (0 < stack.length) {
    const row = stack.pop();
    total += seconds(row.time);
    stack.push(...(children.get(row.pid) ?? []));
  }
  return total;
}

async function dirKB(dir) {
  let bytes = 0;
  for (const name of await readdir(dir).catch(() => [])) {
    bytes += (await stat(join(dir, name))).size;
  }
  return Math.round(bytes / 1024);
}

const app = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(html);
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${String(app.address().port)}/`;
const scratch = await mkdtemp(join(tmpdir(), 'reticle-rec-cost-'));
const env = {
  RETICLE_STATE_DIR: scratch,
  RETICLE_PAIRING_TOKEN_DIR: scratch,
  RETICLE_PORT: String(TEST_BRIDGE_PORT),
  RETICLE_TELEMETRY: '0',
  RETICLE_ADVERTISE_ALL_TOOLS: '1',
};
const daemon = await startOwnedDaemon(TEST_BRIDGE_PORT, {
  cliPath: RETICLE_CLI,
  cwd: scratch,
  env,
});
const daemonPid = Number(
  await readFile(join(scratch, `daemon-${String(TEST_BRIDGE_PORT)}.pid`), 'utf8'),
);
const client = new McpStdioClient(
  'node',
  [RETICLE_CLI, 'mcp', '--port', String(TEST_BRIDGE_PORT)],
  env,
  { cwd: scratch },
);
await client.start();
const call = async (name, args = {}) => {
  const { result, text } = await client.callTool(name, args, 60_000);
  return result.structuredContent ?? JSON.parse(text);
};

async function run(record) {
  const lease = await call('reticle_lease', {
    action: 'acquire',
    url,
    ...(record ? { record: true } : {}),
  });
  assert.equal(lease.ready, true, JSON.stringify(lease));
  const before = treeCpuSeconds(daemonPid);
  const tick = (
    await call('reticle_query', { sessionId: lease.sessionId, by: 'testid', value: 'tick' })
  ).elements?.[0]?.ref;
  const end = Date.now() + WINDOW_S * 1000;
  while (Date.now() < end) {
    await call('reticle_act', { sessionId: lease.sessionId, ref: tick, action: 'click' });
    await delay(2000);
  }
  const after = treeCpuSeconds(daemonPid);
  const releasedAt = Date.now();
  const released = await call('reticle_lease', { action: 'release', sessionId: lease.sessionId });
  const releaseMs = Date.now() - releasedAt;
  const rec = released.recording;
  const row = {
    record,
    cpuS: Number((after - before).toFixed(2)),
    releaseMs,
    ...(rec === undefined
      ? {}
      : {
          frames: rec.frames,
          dropped: rec.dropped,
          diskKB: await dirKB(rec.dir),
          videoKB:
            rec.video === undefined
              ? null
              : Math.round((await stat(join(rec.dir, rec.video))).size / 1024),
          videoSkipped: rec.videoSkipped,
        }),
  };
  if (rec !== undefined) await rm(rec.dir, { recursive: true, force: true });
  return row;
}

const rows = [];
try {
  for (let i = 0; i < REPEATS; i += 1) {
    const order = 0 === i % 2 ? [true, false] : [false, true];
    for (const record of order) {
      const row = await run(record);
      rows.push(row);
      say(JSON.stringify(row));
    }
  }
} finally {
  await client.stop();
  await daemon.stop();
  app.closeAllConnections();
  await new Promise((resolve) => app.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}

const mean = (list) => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
const on = rows.filter((row) => row.record);
const off = rows.filter((row) => !row.record);
const perMin = (s) => (s * 60) / WINDOW_S;
say(`\n=== RECORDING COST over ${String(WINDOW_S)} s, ${String(REPEATS)} repeats ===`);
say(
  `CPU, daemon + Chrome: ${perMin(mean(on.map((r) => r.cpuS))).toFixed(1)} s/min recording, ${perMin(mean(off.map((r) => r.cpuS))).toFixed(1)} s/min not`,
);
say(
  `frames kept: ${mean(on.map((r) => r.frames)).toFixed(0)} (${(mean(on.map((r) => r.frames)) / WINDOW_S).toFixed(1)}/s); throttled ${mean(on.map((r) => r.dropped.throttled)).toFixed(0)}`,
);
say(
  `disk: ${(perMin(mean(on.map((r) => r.diskKB))) / 1024).toFixed(1)} MB/min of frames; video ${on[0]?.videoKB === null ? `none (${String(on[0]?.videoSkipped)})` : `${(perMin(mean(on.map((r) => r.videoKB))) / 1024).toFixed(2)} MB/min`}`,
);
say(
  `release: ${mean(on.map((r) => r.releaseMs)).toFixed(0)} ms with a recording, ${mean(off.map((r) => r.releaseMs)).toFixed(0)} ms without`,
);
