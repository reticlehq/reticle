/**
 * A leased tab uploads a 5 MiB file through Playwright `setInputFiles` on real Chromium (#1556).
 *
 * The WebSocket bridge caps JSON frames at 1 MiB (~576 KiB of raw bytes before base64). A leased
 * tab owns the Playwright page, so it marks the resolved `<input type="file">` (including a hidden
 * dropzone input or an input inside an open shadow root), hands the disk path straight to the
 * browser, and removes the marker attribute afterwards.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { UPLOAD_LEASE_TARGET_ATTR } from '@reticlehq/core';
import { BrowserPool, playwrightLauncher, type Launcher } from '@reticlehq/server';

type PooledPage = Awaited<
  ReturnType<Awaited<ReturnType<Awaited<ReturnType<Launcher>>['newContext']>>['newPage']>
>;

function recordingLauncher(pages: PooledPage[]): Launcher {
  const real = playwrightLauncher({ headless: true });
  return async () => {
    const browser = await real();
    return {
      ...browser,
      isConnected: () => browser.isConnected(),
      close: () => browser.close(),
      onDisconnected: (handler) => browser.onDisconnected(handler),
      newContext: async (opts) => {
        const context = await browser.newContext(opts);
        return {
          ...context,
          close: () => context.close(),
          newPage: async () => {
            const page = await context.newPage();
            pages.push(page);
            return page;
          },
        };
      },
    };
  };
}

const FIVE_MB = 5 * 1024 * 1024;
const NEAR_LIMIT_MB = 49 * 1024 * 1024;

const PAGE = `<!doctype html><title>upload-5mb</title><body>
<div id="dropzone">
  <button id="browse" type="button">Browse</button>
  <input id="hidden-file" type="file" hidden />
</div>
<div id="shadow-host"></div>
<script>
  window.received = {};
  function wire(input, key) {
    let inputFired = false;
    input.addEventListener('input', () => { inputFired = true; });
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
      const tail = new Uint8Array(await f.slice(f.size - 4, f.size).arrayBuffer());
      window.received[key] = {
        name: f.name,
        size: f.size,
        inputFired,
        head: Array.from(head),
        tail: Array.from(tail),
      };
    });
  }
  wire(document.getElementById('hidden-file'), 'light');
  const shadow = document.getElementById('shadow-host').attachShadow({ mode: 'open' });
  shadow.innerHTML = '<input id="shadow-file" type="file" />';
  wire(shadow.getElementById('shadow-file'), 'shadow');
</script>
</body>`;

let server: http.Server;
let url = '';
let tempDir = '';
let fixturePath = '';
let largeFixturePath = '';

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'reticle-lease-5mb-'));
  fixturePath = join(tempDir, 'fixture-5mb.bin');
  const bytes = Buffer.alloc(FIVE_MB, 0x5a);
  bytes.set([0xde, 0xad, 0xbe, 0xef], 0);
  bytes.set([0xca, 0xfe, 0xba, 0xbe], FIVE_MB - 4);
  writeFileSync(fixturePath, bytes);

  largeFixturePath = join(tempDir, 'fixture-49mb.bin');
  const largeBytes = Buffer.alloc(NEAR_LIMIT_MB, 0x33);
  largeBytes.set([0x11, 0x22, 0x33, 0x44], 0);
  largeBytes.set([0x55, 0x66, 0x77, 0x88], NEAR_LIMIT_MB - 4);
  writeFileSync(largeFixturePath, largeBytes);

  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, r));
  url = `http://localhost:${String((server.address() as AddressInfo).port)}/`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  if (tempDir.length > 0) {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('a lease uploads a 5 MiB file natively (#1556)', () => {
  interface Received {
    name: string;
    size: number;
    inputFired: boolean;
    head: number[];
    tail: number[];
  }
  /**
   * What the page recorded for `key` once it names `name`. The page's change handler awaits two
   * `arrayBuffer()` reads before it writes `window.received`, so a read right after `uploadLease`
   * could see nothing yet (`undefined`) or the file before (`fixture-5mb.bin` where 49 MiB was sent).
   * Both failed CI on main. Polls until the record names the file, up to a generous bound.
   */
  const receivedFor = async (
    page: PooledPage | undefined,
    key: string,
    name: string,
  ): Promise<Received | undefined> => {
    let seen: Received | undefined;
    for (let i = 0; i < 200; i += 1) {
      seen = (await page?.evaluate?.(`window.received[${JSON.stringify(key)}]`)) as
        Received | undefined;
      if (seen?.name === name) {
        return seen;
      }
      await new Promise((done) => setTimeout(done, 50));
    }
    return seen;
  };

  it('delivers 5 MiB to both a hidden dropzone input and an open shadow-root input, then removes the marker', async () => {
    const pages: PooledPage[] = [];
    const pool = new BrowserPool(recordingLauncher(pages), {
      maxContexts: 1,
      genSessionId: () => 'lease-upload-5mb',
    });
    try {
      const lease = await pool.acquire(url);
      const page = pages[0];
      expect(pool.hasFileUpload(lease.sessionId)).toBe(true);

      await page?.evaluate?.(
        `document.getElementById('hidden-file').setAttribute(${JSON.stringify(UPLOAD_LEASE_TARGET_ATTR)}, 'u-light')`,
      );
      expect(await pool.uploadLease(lease.sessionId, 'u-light', [fixturePath])).toBe(true);

      const lightAttr = await page?.evaluate?.(
        `document.getElementById('hidden-file').getAttribute(${JSON.stringify(UPLOAD_LEASE_TARGET_ATTR)})`,
      );
      expect(lightAttr).toBeNull();

      await page?.evaluate?.(
        `document.getElementById('shadow-host').shadowRoot.getElementById('shadow-file').setAttribute(${JSON.stringify(UPLOAD_LEASE_TARGET_ATTR)}, 'u-shadow')`,
      );
      expect(await pool.uploadLease(lease.sessionId, 'u-shadow', [fixturePath])).toBe(true);

      const shadowAttr = await page?.evaluate?.(
        `document.getElementById('shadow-host').shadowRoot.getElementById('shadow-file').getAttribute(${JSON.stringify(UPLOAD_LEASE_TARGET_ATTR)})`,
      );
      expect(shadowAttr).toBeNull();

      expect(await receivedFor(page, 'light', 'fixture-5mb.bin')).toEqual({
        name: 'fixture-5mb.bin',
        size: FIVE_MB,
        inputFired: true,
        head: [0xde, 0xad, 0xbe, 0xef],
        tail: [0xca, 0xfe, 0xba, 0xbe],
      });
      expect(await receivedFor(page, 'shadow', 'fixture-5mb.bin')).toEqual({
        name: 'fixture-5mb.bin',
        size: FIVE_MB,
        inputFired: true,
        head: [0xde, 0xad, 0xbe, 0xef],
        tail: [0xca, 0xfe, 0xba, 0xbe],
      });

      await page?.evaluate?.(
        `document.getElementById('hidden-file').setAttribute(${JSON.stringify(UPLOAD_LEASE_TARGET_ATTR)}, 'u-49mb')`,
      );
      expect(await pool.uploadLease(lease.sessionId, 'u-49mb', [largeFixturePath])).toBe(true);
      expect(await receivedFor(page, 'light', 'fixture-49mb.bin')).toEqual({
        name: 'fixture-49mb.bin',
        size: NEAR_LIMIT_MB,
        inputFired: true,
        head: [0x11, 0x22, 0x33, 0x44],
        tail: [0x55, 0x66, 0x77, 0x88],
      });
    } finally {
      await pool.shutdown();
    }
  });
});
