// A connect module that fails to load or throws during import must be named on `reticle_lease`
// acquire (#1241), whether the lease falls back to the zero-install reader or never connects.
//
// Serves its own fixture pages in real Playwright Chromium against the real daemon and pool.
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { TEST_BRIDGE_PORT } from '../gate-harness.mjs';
import {
  start,
  TOOLS,
  BrowserPool,
  BaselineStore,
  RecordingStore,
  FlowStore,
  ProjectStore,
  AnnotationStore,
  createNodeFileSystem,
} from '@reticlehq/server';
const { createBrowserPool, readerConnect } = await import(
  new URL('../../../server/dist/start-wiring.js', import.meta.url).href
);
const { playwrightLauncher } = await import(
  new URL('../../../server/dist/portal/pool/playwright-launcher.js', import.meta.url).href
);

let pass = 0;
let fail = 0;
const chk = (label, ok, detail = '') => {
  process.stdout.write(`   ${ok ? '✅' : '❌'} ${label}${ok ? '' : '  — ' + detail}\n`);
  if (ok) {
    pass += 1;
  } else {
    fail += 1;
  }
};

let reloadCleanHits = 0;
const app = createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://x').pathname;
  if (pathname === '/reload-clean') {
    reloadCleanHits += 1;
    res.setHeader('content-type', 'text/html');
    res.end(
      reloadCleanHits === 1
        ? '<!doctype html><html><body><script type="module" src="/@reticle-connect" onerror="location.reload()"></script><h1>reloading</h1></body></html>'
        : '<!doctype html><html><body><h1>reloaded-clean</h1></body></html>',
    );
    return;
  }
  if (pathname === '/broken-vite-connect') {
    res.setHeader('content-type', 'text/html');
    res.end(
      '<!doctype html><html><body><script type="module" src="/@reticle-connect"></script><h1>broken-vite</h1></body></html>',
    );
    return;
  }
  if (pathname === '/broken-vite-replacestate') {
    res.setHeader('content-type', 'text/html');
    res.end(
      '<!doctype html><html><body><script type="module" src="/@reticle-connect" onerror="history.replaceState({ idx: 0 }, \'\')"></script><h1>broken-vite-replacestate</h1></body></html>',
    );
    return;
  }
  if (pathname === '/@reticle-connect') {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Internal Server Error: Failed to resolve import "./does-not-exist"');
    return;
  }
  if (pathname === '/broken-dev-import') {
    res.setHeader('content-type', 'text/html');
    res.end(
      '<!doctype html><html><body><script type="module">import("/src/reticle-dev.ts");</script><h1>broken-dev-import</h1></body></html>',
    );
    return;
  }
  if (pathname === '/broken-dev-replacestate') {
    res.setHeader('content-type', 'text/html');
    res.end(
      '<!doctype html><html><body><script type="module" src="/src/reticle-dev.ts" onerror="history.replaceState({ idx: 0 }, \'\')"></script><h1>broken-dev-replacestate</h1></body></html>',
    );
    return;
  }
  if (pathname === '/src/reticle-dev.ts') {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Internal Server Error: Failed to resolve import "./does-not-exist"');
    return;
  }
  if (pathname === '/broken-dev-throw') {
    res.setHeader('content-type', 'text/html');
    res.end(
      '<!doctype html><html><body><script type="module" src="/src/reticle-dev.js"></script><h1>broken-dev-throw</h1></body></html>',
    );
    return;
  }
  if (pathname === '/src/reticle-dev.js') {
    res.setHeader('content-type', 'text/javascript');
    res.end('throw new Error("broken connect init\\nsecond line of the error");');
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><html><body><h1>plain</h1></body></html>');
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const APP = `http://127.0.0.1:${String(app.address().port)}`;

process.stdout.write('\n=== CONNECT MODULE FAILURE: real Chromium acquire diagnosis (#1241) ===\n');

const server = await start({ port: TEST_BRIDGE_PORT, mcp: false });
const poolWithZeroInstall = createBrowserPool(
  true,
  readerConnect(TEST_BRIDGE_PORT, server.token),
  undefined,
  undefined,
  server.bridge.nonces,
);
const poolWithoutZeroInstall = new BrowserPool(playwrightLauncher({ headless: true }), {
  maxContexts: 2,
});

const reticleRoot = path.join(os.tmpdir(), `reticle-connect-fail-${process.pid}`, '.reticle');
const fsp = createNodeFileSystem();
const now = () => Date.now();
const makeDeps = (pool) => ({
  sessions: server.bridge.sessions,
  pool,
  bridgePort: TEST_BRIDGE_PORT,
  baselines: new BaselineStore(),
  recordings: new RecordingStore(),
  flows: new FlowStore(fsp, reticleRoot, { now }),
  project: new ProjectStore(fsp, reticleRoot, { now }),
  annotations: new AnnotationStore(),
  fs: fsp,
  reticleRoot,
  now,
});
const leaseTool = TOOLS.find((t) => t.name === 'reticle_lease');

try {
  // 1. /@reticle-connect returns 500 with zero-install fallback enabled.
  const depsZero = makeDeps(poolWithZeroInstall);
  const res1 = await leaseTool.handler(depsZero, {
    action: 'acquire',
    url: `${APP}/broken-vite-connect`,
    timeout_ms: 15_000,
  });
  chk('HTTP 500 on /@reticle-connect falls back to zero-install', res1.ready === true && res1.zeroInstall === true, JSON.stringify(res1));
  chk(
    'HTTP 500 on /@reticle-connect names the failed module URL in acquire hint',
    typeof res1.hint === 'string' &&
      res1.hint.includes("app's Reticle connect module failed to load") &&
      res1.hint.includes(`${APP}/@reticle-connect`),
    String(res1.hint),
  );
  await leaseTool.handler(depsZero, { action: 'release', sessionId: res1.sessionId });

  // 2. import('/src/reticle-dev.ts') returns 500 with no zero-install fallback (not-ready lease).
  const depsNoZero = makeDeps(poolWithoutZeroInstall);
  const res2 = await leaseTool.handler(depsNoZero, {
    action: 'acquire',
    url: `${APP}/broken-dev-import`,
    timeout_ms: 500,
  });
  chk(
    'HTTP 500 on /src/reticle-dev.ts reports connect_module_failed when not ready',
    res2.ready === false && res2.notReadyReason === 'connect_module_failed',
    JSON.stringify(res2),
  );
  chk(
    'HTTP 500 on /src/reticle-dev.ts names the module URL in the not-ready hint',
    typeof res2.hint === 'string' &&
      res2.hint.includes("app's Reticle connect module failed to load") &&
      res2.hint.includes(`${APP}/src/reticle-dev.ts`),
    String(res2.hint),
  );
  await leaseTool.handler(depsNoZero, { action: 'release', sessionId: res2.sessionId });

  // 3. Synchronous throw inside /src/reticle-dev.js with zero-install fallback.
  const res3 = await leaseTool.handler(depsZero, {
    action: 'acquire',
    url: `${APP}/broken-dev-throw`,
    timeout_ms: 15_000,
  });
  chk(
    'runtime throw in /src/reticle-dev.js names the URL and error in acquire hint',
    res3.ready === true &&
      typeof res3.hint === 'string' &&
      res3.hint.includes(`${APP}/src/reticle-dev.js`) &&
      res3.hint.includes('broken connect init'),
    JSON.stringify(res3),
  );
  chk(
    'a two-line error gives its first line in the hint and sets connectFailureTruncated',
    !String(res3.hint).includes('second line of the error') &&
      res3.connectFailureTruncated === true &&
      res1.connectFailureTruncated === undefined,
    JSON.stringify(res3),
  );
  await leaseTool.handler(depsZero, { action: 'release', sessionId: res3.sessionId });

  // 4. Same-document replaceState after failed module must NOT erase the failure (zero-install).
  const res4 = await leaseTool.handler(depsZero, {
    action: 'acquire',
    url: `${APP}/broken-vite-replacestate`,
    timeout_ms: 15_000,
  });
  chk(
    'same-document replaceState keeps the failed connect module hint on zero-install fallback',
    res4.ready === true &&
      res4.zeroInstall === true &&
      typeof res4.hint === 'string' &&
      res4.hint.includes("app's Reticle connect module failed to load") &&
      res4.hint.includes(`${APP}/@reticle-connect`),
    JSON.stringify(res4),
  );
  await leaseTool.handler(depsZero, { action: 'release', sessionId: res4.sessionId });

  // 5. Same-document replaceState after failed module must NOT erase connect_module_failed (not-ready).
  const res5 = await leaseTool.handler(depsNoZero, {
    action: 'acquire',
    url: `${APP}/broken-dev-replacestate`,
    timeout_ms: 500,
  });
  chk(
    'same-document replaceState keeps connect_module_failed and URL on a not-ready lease',
    res5.ready === false &&
      res5.notReadyReason === 'connect_module_failed' &&
      typeof res5.hint === 'string' &&
      res5.hint.includes(`${APP}/src/reticle-dev.ts`),
    JSON.stringify(res5),
  );
  await leaseTool.handler(depsNoZero, { action: 'release', sessionId: res5.sessionId });

  // 6. Real document reload (location.reload()) clears the stale failure from the first load.
  const res6 = await leaseTool.handler(depsZero, {
    action: 'acquire',
    url: `${APP}/reload-clean`,
    timeout_ms: 15_000,
  });
  chk(
    'real document reload clears a stale connect module failure once the new document loads cleanly',
    res6.ready === true &&
      res6.zeroInstall === true &&
      reloadCleanHits >= 2 &&
      (res6.hint === undefined || !res6.hint.includes('connect module failed')),
    `hits=${String(reloadCleanHits)} res=${JSON.stringify(res6)}`,
  );
  await leaseTool.handler(depsZero, { action: 'release', sessionId: res6.sessionId });

  // 7. Control: plain page without a connect module produces no connect-module failure hint.
  const res7 = await leaseTool.handler(depsZero, {
    action: 'acquire',
    url: `${APP}/plain`,
    timeout_ms: 15_000,
  });
  chk(
    'plain page without a connect module does not falsely report a connect failure',
    res7.ready === true &&
      res7.zeroInstall === true &&
      (res7.hint === undefined || !res7.hint.includes('connect module failed')),
    JSON.stringify(res7),
  );
  await leaseTool.handler(depsZero, { action: 'release', sessionId: res7.sessionId });
} catch (err) {
  chk('the spec ran to the end', false, String(err).slice(0, 400));
} finally {
  await poolWithZeroInstall.shutdown();
  await poolWithoutZeroInstall.shutdown();
  await server.close();
  app.close();
}

process.stdout.write(
  `\n${fail === 0 ? '✅' : '❌'} CONNECT MODULE FAILURE (${String(pass)} passed, ${String(fail)} failed)\n`,
);
process.exit(fail === 0 ? 0 : 1);
