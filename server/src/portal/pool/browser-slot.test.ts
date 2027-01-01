/**
 * A headless browser that crashes while it opens a tab.
 *
 * It failed the acquire with Playwright's "Target crashed", and the next call failed with "browser
 * has been closed" against the same browser (#2276). A headed lease on the same app worked, and
 * nothing said so.
 */

import { describe, expect, it } from 'vitest';
import { BrowserPool, type PooledBrowser, type PooledContext } from './browser-pool.js';
import { HeadlessBrowserCrashedError } from './browser-slot.js';
import { navFailureMessage } from '@/surface/tools/lease-seed.js';

const CRASH = 'browserContext.newPage: Target crashed\nCall log:\n  - waiting';
const URL_UNDER_TEST = 'http://localhost:3000/';

const page = {
  goto: () => Promise.resolve(undefined),
  close: () => Promise.resolve(),
  onCrash: () => undefined,
};

/** A launcher whose first `crashes` tabs fail as a crashed renderer does. */
function launcher(crashes: number, failure: string = CRASH) {
  const browsers: { closed: boolean }[] = [];
  let failuresLeft = crashes;
  const launch = (): Promise<PooledBrowser> => {
    const state = { closed: false };
    browsers.push(state);
    const context = {
      newPage: () => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          return Promise.reject(new Error(failure));
        }
        return Promise.resolve(page);
      },
      close: () => Promise.resolve(),
    } as unknown as PooledContext;
    return Promise.resolve({
      newContext: () => Promise.resolve(context),
      isConnected: () => !state.closed,
      onDisconnected: () => undefined,
      close: () => {
        state.closed = true;
        return Promise.resolve();
      },
    } as unknown as PooledBrowser);
  };
  return { launch, browsers };
}

function poolOf(headless: ReturnType<typeof launcher>, headed?: ReturnType<typeof launcher>) {
  let next = 0;
  return new BrowserPool(headless.launch, {
    maxContexts: 2,
    genSessionId: () => `lease-${String((next += 1))}`,
    ...(headed === undefined ? {} : { launchHeaded: headed.launch }),
  });
}

describe('BrowserPool — a headless browser that crashes while it opens a tab', () => {
  it('replaces the browser and tries once more', async () => {
    const headless = launcher(1);
    const pool = poolOf(headless);

    const lease = await pool.acquire(URL_UNDER_TEST);

    expect(lease.sessionId).toBe('lease-1');
    expect(headless.browsers.map((b) => b.closed)).toEqual([true, false]);
    expect(pool.activeCount()).toBe(1);
  });

  it('refuses after the second crash, and names headed: true', async () => {
    const headless = launcher(2);
    const pool = poolOf(headless, launcher(0));

    const error = await pool.acquire(URL_UNDER_TEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HeadlessBrowserCrashedError);
    const said = navFailureMessage(URL_UNDER_TEST, error);
    expect(said).toContain('headless browser crashed');
    expect(said).toContain('headed: true');
    expect(said).toContain('Target crashed');
    expect(said).not.toContain('Call log');
    expect(headless.browsers.map((b) => b.closed)).toEqual([true, true]);
  });

  it('does not name headed: true where no window can be opened', async () => {
    const pool = poolOf(launcher(2));

    await expect(pool.acquire(URL_UNDER_TEST)).rejects.not.toThrow('headed: true');
  });

  it('gives every slot back after the refusal', async () => {
    const pool = poolOf(launcher(2));
    await pool.acquire(URL_UNDER_TEST).catch(() => undefined);

    await pool.acquire(URL_UNDER_TEST, { whenFull: 'refuse' });
    await pool.acquire(URL_UNDER_TEST, { whenFull: 'refuse' });

    expect(pool.activeCount()).toBe(2);
  });

  it('keeps a browser that another lease uses', async () => {
    const headless = launcher(0);
    let tabs = 0;
    const pool = poolOf({
      browsers: headless.browsers,
      launch: async () => {
        const browser = await headless.launch();
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async () => {
          const context = await newContext();
          tabs += 1;
          if (tabs !== 2) {
            return context;
          }
          return { ...context, newPage: () => Promise.reject(new Error(CRASH)) };
        };
        return browser;
      },
    });
    await pool.acquire(URL_UNDER_TEST);

    await pool.acquire(URL_UNDER_TEST);

    expect(headless.browsers).toEqual([{ closed: false }]);
    expect(pool.activeCount()).toBe(2);
  });

  it('does not try again when the failure is not a crash', async () => {
    const headless = launcher(1, 'browserContext.newPage: Protocol error');
    const pool = poolOf(headless);

    await expect(pool.acquire(URL_UNDER_TEST)).rejects.toThrow('Protocol error');
    expect(headless.browsers).toHaveLength(1);
  });

  it('leaves a headed browser as it was', async () => {
    const headed = launcher(1);
    const pool = poolOf(launcher(0), headed);

    await expect(pool.acquire(URL_UNDER_TEST, { headed: true })).rejects.toThrow('Target crashed');
    expect(headed.browsers).toHaveLength(1);
  });

  it('leaves a failed launch to its own message', async () => {
    let launches = 0;
    const pool = new BrowserPool(
      () => {
        launches += 1;
        return Promise.reject(new Error('browserType.launch: Target crashed'));
      },
      { maxContexts: 1, genSessionId: () => 'lease-1' },
    );

    await expect(pool.acquire(URL_UNDER_TEST)).rejects.toThrow('browserType.launch');
    expect(launches).toBe(1);
  });
});
