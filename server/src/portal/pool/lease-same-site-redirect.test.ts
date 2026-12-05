/**
 * A lease whose first load lands on the same site under another origin.
 *
 * `https://reticle.sh` answers 308 to `https://www.reticle.sh`. The lease marker and the reader's
 * nonce were for the first origin, so the page on www never connected: "sdk_never_dialled".
 */
import { describe, expect, it } from 'vitest';
import { BrowserPool } from './browser-pool.js';
import type { Launcher, PooledPage } from './browser-pool.js';

interface Widening {
  origin: string;
  onWidened: () => void;
}

function recordingLauncher(
  seen: unknown[],
  evaluated: string[],
  widened: Widening[] = [],
  landsOn?: (url: string) => string,
): Launcher {
  const page = {
    goto: (url: string) =>
      Promise.resolve(landsOn === undefined ? undefined : { url: () => landsOn(url) }),
    close: () => Promise.resolve(),
    onCrash: () => undefined,
    evaluate: (script: string) => {
      evaluated.push(script);
      return Promise.resolve(undefined);
    },
    addInitScript: () => Promise.resolve({ dispose: () => Promise.resolve() }),
  } as unknown as PooledPage;
  return () =>
    Promise.resolve({
      newContext: (opts?: unknown) => {
        seen.push(opts);
        return Promise.resolve({
          newPage: () => Promise.resolve(page),
          close: () => Promise.resolve(),
          widenCsp: (origin: string, onWidened: () => void) => {
            widened.push({ origin, onWidened });
            return Promise.resolve();
          },
        });
      },
      close: () => Promise.resolve(),
      onDisconnected: (): void => undefined,
      isConnected: (): boolean => true,
    });
}

// `https://reticle.sh` answers 308 to `https://www.reticle.sh`. The marker and the reader's nonce
// were for the first origin, so the page on www never connected: "sdk_never_dialled".
describe('a lease whose page redirects to the www name of its own site', () => {
  it('starts again on the landed origin, once', async () => {
    const asked: (string | undefined)[] = [];
    const pool = new BrowserPool(
      recordingLauncher([], [], [], (url) => url.replace('://example.com', '://www.example.com')),
      {
        maxContexts: 1,
        genSessionId: () => 'lease-1',
        zeroInstallScript: (url) => {
          asked.push(url);
          return '/* reader */';
        },
      },
    );

    const lease = await pool.acquire('https://example.com/?__reticle_session=lease-1');
    await lease.injectReader?.();

    expect(lease.url).toBe('https://www.example.com/?__reticle_session=lease-1');
    expect(asked).toEqual(['https://www.example.com/?__reticle_session=lease-1']);
    await pool.shutdown();
  });

  it('does not follow a redirect to another site', async () => {
    const pool = new BrowserPool(
      recordingLauncher([], [], [], () => 'https://accounts.example.org/signin'),
      { maxContexts: 1, genSessionId: () => 'lease-1' },
    );

    const lease = await pool.acquire('https://example.com/');

    expect(lease.url).toBe('https://example.com/');
    await pool.shutdown();
  });
});
