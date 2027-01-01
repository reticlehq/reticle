/**
 * A click that a redirect turns into a download does not stay a pending navigation, on the REAL
 * Chromium that `--drive` launches (#2649).
 *
 * The unit tests feed the capture hand-written CDP events. This one proves what they assume: that
 * Chromium pauses each hop of the redirect, names the hop before it, and that the answer reaches
 * the health of the session. The file is on another origin, as a signed storage URL is.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Page } from 'playwright';
import { EventType, NetInitiator, type ReticleEvent } from '@reticlehq/core';
import { LaunchedRealInputProvider } from '@reticlehq/server';
import { makeNetworkDetailRouter } from '../server/dist/start-wiring.js';
import {
  healthNotices,
  PENDING_NAVIGATION_NOTICE_MS,
} from '../server/dist/portal/session/session-health.js';

const TEST_TIMEOUT_MS = 60_000;

const servers: http.Server[] = [];

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

let appUrl: string;

beforeAll(async () => {
  const filesUrl = await serve((_req, res) => {
    res.writeHead(200, {
      'content-type': 'text/csv',
      'content-disposition': 'attachment; filename="report.csv"',
    });
    res.end('a,b\n');
  });
  appUrl = await serve((req, res) => {
    if ('/export' === req.url) {
      res.writeHead(302, { location: `${filesUrl}/report.csv?signature=1` });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>export</title><a href="/export">Export</a>');
  });
});

afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

describe('a download behind a redirect, on a driven page (#2649)', () => {
  it(
    'closes the navigation of the click that asked for it',
    async () => {
      const events: ReticleEvent[] = [];
      const session = {
        id: 'driven',
        url: `${appUrl}/`,
        pushEvent: (event: ReticleEvent) => events.push(event),
      };
      const route = makeNetworkDetailRouter(
        { sessions: { all: () => [session] } } as never,
        session.url,
      );
      const pages: Page[] = [];
      const provider = new LaunchedRealInputProvider({
        driveUrl: session.url,
        headless: true,
        onNetworkDetail: route,
        launch: async () => {
          const browser = await chromium.launch({ headless: true });
          const newPage = browser.newPage.bind(browser);
          browser.newPage = async (options) => {
            const page = await newPage(options);
            pages.push(page);
            return page;
          };
          return browser;
        },
      });
      const health = (): ReturnType<typeof healthNotices> =>
        healthNotices(events, PENDING_NAVIGATION_NOTICE_MS * 2, undefined, session);
      try {
        await provider.navigate();
        // What the SDK records when the link is clicked: the page never learns of the redirect.
        events.push({
          t: 0,
          type: EventType.NET_PENDING,
          sessionId: session.id,
          data: {
            id: 'nav-1',
            method: 'GET',
            url: `${appUrl}/export`,
            initiator: NetInitiator.NAVIGATION,
          },
        });
        expect(health().pendingNavigationMs).toBeDefined();

        const page = pages[0];
        if (page === undefined) {
          throw new Error('the provider opened no page');
        }
        await Promise.all([page.waitForEvent('download'), page.click('a')]);

        // Closed by the note on the session: the event names the last URL only.
        const details = events.filter((e) => e.type === EventType.NET_DETAIL);
        expect(details.some((e) => String(e.data['url']).includes('/report.csv'))).toBe(true);
        expect(details.every((e) => e.data['requestedUrl'] === undefined)).toBe(true);
        expect(health().pendingNavigationMs).toBeUndefined();
      } finally {
        await provider.dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );
});
