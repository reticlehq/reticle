/**
 * A download behind a redirect is reported at the URL the page asked for, on a REAL Chromium (#2649).
 *
 * The unit tests prove the lookup with a fake page. This one proves the assumption underneath them:
 * Chromium reports each hop of the redirect before the download, and names the download by its last
 * URL. Session health closes the click's pending navigation by the first one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BrowserPool, playwrightLauncher, type Launcher } from '@reticlehq/server';

type PooledPage = Awaited<
  ReturnType<Awaited<ReturnType<Awaited<ReturnType<Launcher>>['newContext']>>['newPage']>
>;

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if ('/export' === req.url) {
      res.writeHead(302, { location: '/signed/report.csv?signature=1' });
      res.end();
      return;
    }
    if (true === req.url?.startsWith('/signed/')) {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="report.csv"',
      });
      res.end('a,b\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>export</title><a href="/export">Export</a>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe('a download behind a redirect, on a leased page', () => {
  it('is reported at the URL of the link that was clicked', async () => {
    const pages: PooledPage[] = [];
    const real = playwrightLauncher({ headless: true });
    const downloads: string[] = [];
    let reported: () => void = () => undefined;
    const download = new Promise<void>((r) => (reported = r));
    const launch: Launcher = async () => {
      const browser = await real();
      return {
        ...browser,
        newContext: async (opts) => {
          const context = await browser.newContext(opts);
          return {
            ...context,
            newPage: async (pageOpts) => {
              const page = await context.newPage(pageOpts);
              pages.push(page);
              return page;
            },
          };
        },
      };
    };
    const pool = new BrowserPool(launch, {
      maxContexts: 1,
      genSessionId: () => 'lease-export',
      onDownload: (_leaseId, { url }) => {
        downloads.push(url);
        reported();
      },
    });
    try {
      await pool.acquire(`${baseUrl}/`);
      const page = pages[0];
      if (page?.evaluate === undefined) {
        throw new Error('the pool opened no page');
      }
      await page.evaluate('document.querySelector("a").click()');
      await download;
      expect(downloads).toEqual([`${baseUrl}/export`]);
    } finally {
      await pool.shutdown();
    }
  });
});
