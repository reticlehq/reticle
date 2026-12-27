// A full-page lease screenshot can omit an offscreen cross-origin iframe (#1954).
// Use two origins and real Chromium to check both frame geometry and same-origin pixels.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { BrowserPool, playwrightLauncher } from '@reticlehq/server';
import { PNG } from 'pngjs';

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  return `http://127.0.0.1:${String(address.port)}`;
}

async function close(server) {
  if (server.listening) {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const frame = (color) => `<!doctype html><body style="margin:0;background:${color}">Frame text</body>`;
const other = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(frame('#ff0000'));
});
let otherOrigin;
const app = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  if (req.url === '/frame') {
    res.end(frame('#00ff00'));
    return;
  }
  res.end(`<!doctype html><body style="margin:0;height:1300px">
    <iframe style="position:absolute;left:20px;top:20px;width:200px;height:120px" src="/frame"></iframe>
    <iframe style="position:absolute;left:260px;top:20px;width:200px;height:120px" src="${otherOrigin}"></iframe>
    <iframe style="position:absolute;left:20px;top:1000px;width:200px;height:120px" src="/frame"></iframe>
    <iframe style="position:absolute;left:260px;top:1000px;width:200px;height:120px" src="${otherOrigin}"></iframe>
  </body>`);
});

let pool;
try {
  otherOrigin = await listen(other);
  const origin = await listen(app);
  pool = new BrowserPool(playwrightLauncher({ headless: true }), {
    maxContexts: 1,
    genSessionId: () => 'iframe-fixture',
  });
  const lease = await pool.acquire(origin);
  const risks = await pool.leaseFrameRisks(lease.sessionId);
  assert.equal(risks?.length, 1);
  assert.equal(risks[0].origin, otherOrigin);
  assert(risks[0].index > 0);
  const bytes = await pool.screenshotLease(lease.sessionId, { fullPage: true });
  assert(bytes);
  const png = PNG.sync.read(Buffer.from(bytes));
  const pixel = (x, y) => {
    const start = (y * png.width + x) * 4;
    return [...png.data.subarray(start, start + 3)];
  };
  assert.deepEqual(pixel(50, 1040), [0, 255, 0], 'same-origin frame is rendered below the viewport');
  assert.notDeepEqual(
    pixel(290, 1040),
    [255, 0, 0],
    'offscreen cross-origin pixels are omitted from the full-page screenshot',
  );
  process.stdout.write('iframe capture: same-origin pixels and cross-origin risk verified\n');
} finally {
  if (pool !== undefined) {
    await pool.shutdown();
  }
  await close(app);
  await close(other);
}
