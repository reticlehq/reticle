/**
 * The pooled launch hands Playwright more than a headless flag.
 *
 * A pooled browser serves several lease contexts while only one page is ever the visible one, so
 * without the anti-throttling switches every other page gets its timers throttled and its rAF
 * suspended, which is exactly the state a lease reports as `throttled: true`. This pins that what
 * reaches `chromium.launch` carries the switches. It proves plumbing, not Chromium's behavior; the
 * behavioral half needs a real browser and lives outside the unit gate.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const launchCalls: unknown[] = [];
const connectCalls: string[] = [];
const newContextCalls: unknown[] = [];
let launchRejection: Error | undefined;
let connectRejection: Error | undefined;

vi.mock('playwright', () => ({
  chromium: {
    launch: vi.fn((opts: unknown) => {
      launchCalls.push(opts);
      if (launchRejection !== undefined) {
        return Promise.reject(launchRejection);
      }
      return Promise.resolve({
        isConnected: () => true,
        newContext: () => Promise.reject(new Error('not reached in this test')),
        close: () => Promise.resolve(),
        on: () => {},
      });
    }),
    connectOverCDP: vi.fn((url: string) => {
      connectCalls.push(url);
      if (connectRejection !== undefined) {
        return Promise.reject(connectRejection);
      }
      return Promise.resolve({
        isConnected: () => true,
        newContext: (opts: unknown) => {
          newContextCalls.push(opts);
          return Promise.resolve({
            addInitScript: () => Promise.resolve(),
            newPage: () => Promise.reject(new Error('not reached in this test')),
            close: () => Promise.resolve(),
          });
        },
        close: () => Promise.resolve(),
        on: () => {},
      });
    }),
  },
}));

import { HIDE_RETICLE_CHROME_CSS } from '@reticlehq/core';
import {
  CdpConnectError,
  captureWithChromeHidden,
  playwrightLauncher,
  screenshotOptions,
  watchDownloads,
  type RedirectedRequest,
} from './playwright-launcher.js';

describe('playwrightLauncher', () => {
  beforeEach(() => {
    launchCalls.length = 0;
    connectCalls.length = 0;
    newContextCalls.length = 0;
    launchRejection = undefined;
    connectRejection = undefined;
  });

  it('passes the anti-throttling args to chromium.launch', async () => {
    const launch = playwrightLauncher({ headless: true });
    const browser = await launch();
    expect(browser.isConnected()).toBe(true);
    expect(launchCalls).toHaveLength(1);
    const opts = launchCalls[0] as { headless?: boolean; args?: readonly string[] };
    expect(opts.headless).toBe(true);
    expect(opts.args).toContain('--disable-background-timer-throttling');
    expect(opts.args).toContain('--disable-backgrounding-occluded-windows');
    expect(opts.args).toContain('--disable-renderer-backgrounding');
  });

  describe('launch failure hints', () => {
    it('tells the user to install Chromium when the executable is missing', async () => {
      launchRejection = new Error(
        "browserType.launch: Executable doesn't exist at /home/x/.cache/ms-playwright/chromium-1223/chrome-linux/chrome",
      );
      const launch = playwrightLauncher({ headless: true });
      await expect(launch()).rejects.toThrow(/Chromium is not installed for Playwright/);
      await expect(launch()).rejects.toThrow(/install chromium/);
    });

    it('tells the user to install-deps, not reinstall Chromium, when host shared libraries are missing', async () => {
      // The real shape of Playwright's host-requirement validation failure: the browser binary is
      // present, but its OS-level shared-library dependencies are not, so `chromium.launch` never
      // gets far enough to report a missing executable.
      launchRejection = new Error(
        [
          'browserType.launch: Host system is missing dependencies to run browsers.',
          '',
          'Please install them with the following command:',
          '',
          '    npx playwright install-deps',
          '',
          'Alternatively, use apt:',
          '    apt-get install libnspr4',
        ].join('\n'),
      );
      const launch = playwrightLauncher({ headless: true });
      let thrown: Error | undefined;
      try {
        await launch();
      } catch (err) {
        thrown = err instanceof Error ? err : undefined;
      }
      expect(thrown).toBeDefined();
      // The correct remedy for a missing shared library is install-deps...
      expect(thrown?.message).toMatch(/install-deps chromium/);
      // ...not the missing-binary hint, which fixes nothing here and sends the user in a loop.
      expect(thrown?.message).not.toMatch(/Chromium is not installed for Playwright/);
    });

    it('rethrows an unrelated launch failure unchanged', async () => {
      launchRejection = new Error('spawn ENOENT');
      const launch = playwrightLauncher({ headless: true });
      await expect(launch()).rejects.toThrow('spawn ENOENT');
    });
  });

  describe('with cdpUrl (#2858)', () => {
    it('connects over CDP instead of calling chromium.launch', async () => {
      const launch = playwrightLauncher({ headless: true, cdpUrl: 'http://127.0.0.1:9222' });
      const browser = await launch();
      expect(browser.isConnected()).toBe(true);
      expect(connectCalls).toEqual(['http://127.0.0.1:9222']);
      expect(launchCalls).toHaveLength(0);
      await browser.newContext();
      expect(newContextCalls).toEqual([{ viewport: null }]);
    });

    it('rejects an invalid cdpUrl with CdpConnectError without launching or connecting', async () => {
      for (const bad of ['not-a-url', 'ftp://127.0.0.1:9222']) {
        const launch = playwrightLauncher({ headless: true, cdpUrl: bad });
        await expect(launch()).rejects.toThrow(CdpConnectError);
        await expect(launch()).rejects.toThrow(/RETICLE_CDP_URL/);
      }
      expect(connectCalls).toHaveLength(0);
      expect(launchCalls).toHaveLength(0);
    });

    it('wraps an unreachable CDP endpoint in CdpConnectError with redacted URL', async () => {
      connectRejection = new Error(
        'browserType.connectOverCDP: connect ECONNREFUSED 127.0.0.1:9222\nCall log:\n  - ws',
      );
      const launch = playwrightLauncher({
        headless: true,
        cdpUrl: 'http://user:secret@127.0.0.1:9222',
      });
      const error = await launch().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CdpConnectError);
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain('RETICLE_CDP_URL');
      expect(message).toContain('127.0.0.1:9222');
      expect(message).toContain('--remote-debugging-port');
      expect(message).not.toContain('secret');
      expect(message).not.toContain('Chromium is not installed');
      expect(message).not.toContain('Call log');
      expect(launchCalls).toHaveLength(0);
    });
  });
});

describe('a live picture of a leased tab', () => {
  it("leaves Reticle's own panel out of the picture, as the visual captures do", () => {
    expect(screenshotOptions({ jpegQuality: 50 })).toEqual({
      fullPage: false,
      type: 'jpeg',
      quality: 50,
      style: HIDE_RETICLE_CHROME_CSS,
      animations: 'disabled',
    });
  });

  it('leaves it out of a plain PNG capture too, so a lease baseline shows only the app', () => {
    expect(screenshotOptions({ fullPage: true })).toEqual({
      fullPage: true,
      style: HIDE_RETICLE_CHROME_CSS,
      animations: 'disabled',
    });
  });

  it('takes a step screenshot as the page is: CSS pixels, nothing fast-forwarded or injected', () => {
    expect(screenshotOptions({ jpegQuality: 70, cssScale: true })).toEqual({
      fullPage: false,
      type: 'jpeg',
      quality: 70,
      scale: 'css',
    });
  });
});

/*
 * A step screenshot of a leased tab showed Reticle's own HUD over about a third of the page: the
 * step path injects nothing (no stylesheet, no animation fast-forward), so nothing hid it. Only our
 * own hosts are hidden, by their own inline visibility, for the one capture, and put back.
 */
describe('a step screenshot of a leased tab', () => {
  it('hides only Reticle’s own hosts for the capture, and puts them back after', async () => {
    const calls: string[] = [];
    const page = {
      evaluate: (script: string): Promise<unknown> => {
        const hide = script.includes("'hidden'");
        calls.push(hide ? 'hide' : 'restore');
        if (hide) {
          expect(script).toContain('[data-reticle-hud]');
        }
        return Promise.resolve(undefined);
      },
    };
    const shot = await captureWithChromeHidden(page, () => {
      calls.push('shot');
      return Promise.resolve(new Uint8Array([1]));
    });
    expect(calls).toEqual(['hide', 'shot', 'restore']);
    expect(shot).toEqual(new Uint8Array([1]));
  });

  it('puts them back even when the capture fails', async () => {
    const calls: string[] = [];
    const page = {
      evaluate: (script: string): Promise<unknown> => {
        calls.push(script.includes("'hidden'") ? 'hide' : 'restore');
        return Promise.resolve(undefined);
      },
    };
    await expect(
      captureWithChromeHidden(page, () => Promise.reject(new Error('gone'))),
    ).rejects.toThrow('gone');
    expect(calls).toEqual(['hide', 'restore']);
  });
});

/** A page that emits what a real one does: a request per hop, then the page or the download. */
class DownloadingPage {
  readonly #request: Array<(request: RedirectedRequest) => void> = [];
  readonly #navigated: Array<(frame: { url(): string }) => void> = [];
  readonly #download: Array<(download: { url(): string }) => void> = [];

  on(event: 'request' | 'framenavigated' | 'download', listener: (value: never) => void): void {
    if ('request' === event) {
      this.#request.push(listener as (request: RedirectedRequest) => void);
    } else if ('framenavigated' === event) {
      this.#navigated.push(listener as (frame: { url(): string }) => void);
    } else {
      this.#download.push(listener as (download: { url(): string }) => void);
    }
  }

  navigate(...hops: string[]): void {
    let from: RedirectedRequest | null = null;
    for (const url of hops) {
      const previous: RedirectedRequest | null = from;
      const request: RedirectedRequest = {
        isNavigationRequest: () => true,
        url: () => url,
        redirectedFrom: () => previous,
      };
      this.#request.forEach((listener) => listener(request));
      from = request;
    }
  }

  /** The last hop answered with a document. */
  arrive(url: string): void {
    this.#navigated.forEach((listener) => listener({ url: () => url }));
  }

  /** On its own, this is a click on `<a download>`: Chromium sends no request event for it. */
  download(url: string): void {
    this.#download.forEach((listener) => listener({ url: () => url }));
  }
}

describe('a download on a leased tab names the URL the page asked for (#2649)', () => {
  const EXPORT = 'https://app.test/export';
  const SIGNED = 'https://files.test/report.csv?signature=1';

  const watched = (): { page: DownloadingPage; requested: string[] } => {
    const page = new DownloadingPage();
    const requested: string[] = [];
    watchDownloads(page, (_download, url) => requested.push(url));
    return { page, requested };
  };

  it('follows a chain of redirects back to its first URL', () => {
    const { page, requested } = watched();
    page.navigate(EXPORT, 'https://app.test/sign', SIGNED);
    page.download(SIGNED);
    expect(requested).toEqual([EXPORT]);
  });

  it('keeps the URL of a download with no redirect', () => {
    const { page, requested } = watched();
    page.navigate(SIGNED);
    page.download(SIGNED);
    expect(requested).toEqual([SIGNED]);
  });

  it('forgets an old redirect when the page asks for the same file directly', () => {
    const { page, requested } = watched();
    page.navigate(EXPORT, SIGNED);
    page.download(SIGNED);
    page.navigate(SIGNED);
    page.download(SIGNED);
    expect(requested).toEqual([EXPORT, SIGNED]);
  });

  it('forgets a redirect once its download is reported', () => {
    const { page, requested } = watched();
    page.navigate(EXPORT, SIGNED);
    page.download(SIGNED);
    page.download(SIGNED);
    expect(requested).toEqual([EXPORT, SIGNED]);
  });

  it('forgets a redirect that ended as a page', () => {
    const { page, requested } = watched();
    page.navigate('https://app.test/', 'https://app.test/login');
    page.arrive('https://app.test/login#form');
    page.download('https://app.test/login');
    expect(requested).toEqual(['https://app.test/login']);
  });

  it('tells two redirected downloads apart when both start before either ends', () => {
    const { page, requested } = watched();
    page.navigate('https://app.test/a', 'https://files.test/a');
    page.navigate('https://app.test/b', 'https://files.test/b');
    page.download('https://files.test/a');
    page.download('https://files.test/b');
    expect(requested).toEqual(['https://app.test/a', 'https://app.test/b']);
  });
});
