/**
 * A tool call returns by a total deadline (#2301).
 *
 * `reticle_lease { action: "acquire", timeout_ms: 15000 }` did not return for minutes while a dev
 * server compiled: `timeout_ms` bounded only the readiness wait AFTER the page loaded, and the load
 * itself waited for the pool's own navigation timeout. The agent host had to stop the call.
 *
 * The issue's test: point a lease at a server that accepts the connection and never answers, call
 * acquire with `timeout_ms: 2000`, expect an answer in a few seconds. Here the pool's `acquire`
 * never settles, which is what a page load against that server looks like from the handler.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import {
  CALL_DEADLINE_MARGIN_MS,
  CallDeadlineError,
  UNNAMED_STEP,
  callAbandoned,
  callSignal,
  callStep,
  withCallDeadline,
} from '@/portal/session/timing/call-deadline.js';
import { runTool } from './invoke-tool.js';
import { LEASE_ACQUIRE_TOOL } from './lease-tools.js';
import type { ToolDef, ToolDeps } from './tool-kit.js';
import type { BrowserPool, Lease } from '@/portal/pool/browser-pool.js';

/** A promise that never settles: a server that took the connection and never answered. */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('withCallDeadline', () => {
  it('answers with a refusal that names the waiting step, at timeout_ms plus the margin', async () => {
    let seen: AbortSignal | undefined;
    const call = withCallDeadline('reticle_lease', 2_000, () =>
      callStep('the page to load', () => {
        seen = callSignal();
        return never<string>();
      }),
    );
    const settled = call.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(2_000 + CALL_DEADLINE_MARGIN_MS - 1);
    expect(seen?.aborted, 'one millisecond before the deadline nothing has given up').toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const error = await settled;
    expect(error).toBeInstanceOf(CallDeadlineError);
    expect((error as CallDeadlineError).step).toBe('the page to load');
    expect((error as Error).message).toContain('It was still waiting for: the page to load.');
    expect((error as Error).message).toContain('7000 ms');
    expect(seen?.aborted, 'a step that takes the signal is told to stop').toBe(true);
  });

  it('names the handler itself when no step was marked', async () => {
    const settled = withCallDeadline('reticle_navigate', 0, never).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MARGIN_MS);
    expect((await settled) as CallDeadlineError).toMatchObject({ step: UNNAMED_STEP });
  });

  it('gives back the outer label when an inner step ends', async () => {
    const settled = withCallDeadline('reticle_lease', 1_000, async () => {
      await callStep('outer', async () => {
        await callStep('inner', () => Promise.resolve());
        await never();
      });
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000 + CALL_DEADLINE_MARGIN_MS);
    expect((await settled) as CallDeadlineError).toMatchObject({ step: 'outer' });
  });

  it('leaves a quick call alone, and leaves no timer behind', async () => {
    await expect(withCallDeadline('reticle_lease', 2_000, () => Promise.resolve(42))).resolves.toBe(
      42,
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('puts no deadline on a call that gave no timeout_ms', async () => {
    let signal: AbortSignal | undefined = new AbortController().signal;
    await withCallDeadline('reticle_lease', undefined, () => {
      signal = callSignal();
      return Promise.resolve();
    });
    expect(signal).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not let a handler that fails after the deadline end the daemon', async () => {
    let fail: (error: Error) => void = () => undefined;
    const late = new Promise<never>((_resolve, reject) => {
      fail = reject;
    });
    const settled = withCallDeadline('reticle_lease', 0, () => late).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MARGIN_MS);
    expect(await settled).toBeInstanceOf(CallDeadlineError);
    // An unhandled rejection here fails the vitest run.
    fail(new Error('the page load failed after the agent had its answer'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('says a step is abandoned only after the deadline passed', async () => {
    const flags: boolean[] = [];
    let finish: () => void = () => undefined;
    const settled = withCallDeadline('reticle_lease', 0, async () => {
      flags.push(callAbandoned());
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      flags.push(callAbandoned());
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MARGIN_MS);
    await settled;
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(flags).toEqual([false, true]);
  });
});

/** A pool whose page load never ends until the test lets it. Records what was released. */
function stuckPool(): {
  pool: BrowserPool;
  load: (sessionId: string) => void;
  loading: string[];
  released: string[];
} {
  const released: string[] = [];
  const loading: string[] = [];
  const pending = new Map<string, (lease: Lease) => void>();
  const pool = {
    acquire(url: string, opts: { sessionId?: string } = {}): Promise<Lease> {
      const sessionId = opts.sessionId ?? 'gen';
      loading.push(sessionId);
      return new Promise<Lease>((resolve) => {
        pending.set(sessionId, () => {
          resolve({ sessionId, url, release: () => Promise.resolve() });
        });
      });
    },
    release(sessionId: string): Promise<void> {
      released.push(sessionId);
      return Promise.resolve();
    },
    leaseIdOnOrigin: () => undefined,
    leasedSessionIds: () => [],
    activeCount: () => 0,
    queuedCount: () => 0,
    leaseTtlMs: () => 300_000,
    touch: () => undefined,
  } as unknown as BrowserPool;
  const load = (sessionId: string): void => {
    pending.get(sessionId)?.({} as Lease);
  };
  return { pool, load, loading, released };
}

const leaseDeps = (pool: BrowserPool): ToolDeps =>
  ({
    pool,
    sessions: {
      get: () => undefined,
      list: () => [],
      all: () => [],
      count: () => 0,
      resolve: () => {
        throw new Error('no session');
      },
    },
    reticleRoot: '/tmp/reticle-call-deadline-test/.reticle',
    now: () => 0,
  }) as unknown as ToolDeps;

describe('reticle_lease_acquire against a server that never answers (#2301)', () => {
  it('answers by timeout_ms plus the margin, and names the page load as the step', async () => {
    const { pool } = stuckPool();
    const settled = runTool(LEASE_ACQUIRE_TOOL, leaseDeps(pool), {
      url: 'http://localhost:5999/',
      timeout_ms: 2_000,
    }).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(2_000 + CALL_DEADLINE_MARGIN_MS);

    const error = await settled;
    expect(error).toBeInstanceOf(CallDeadlineError);
    expect((error as Error).message).toContain('the page to load (http://localhost:5999/)');
  });

  it('releases a tab that finishes loading after the agent had its refusal', async () => {
    const { pool, load, loading, released } = stuckPool();
    const settled = runTool(LEASE_ACQUIRE_TOOL, leaseDeps(pool), {
      url: 'http://localhost:5998/',
      timeout_ms: 2_000,
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000 + CALL_DEADLINE_MARGIN_MS);
    await settled;

    const sessionId = loading[0] ?? '';
    expect(sessionId).not.toBe('');
    load(sessionId);
    await vi.advanceTimersByTimeAsync(0);

    expect(released, 'no slot is held until the reaper finds it').toEqual([sessionId]);
  });
});

describe('the page load inside a lease call with a deadline (#2301)', () => {
  it('is bounded by the same deadline, so the tab does not outlive the call', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const { pool } = stuckPool();
    const acquire = pool.acquire.bind(pool);
    pool.acquire = (url, opts = {}) => {
      seen.push({ ...opts });
      return acquire(url, opts);
    };
    const settled = runTool(LEASE_ACQUIRE_TOOL, leaseDeps(pool), {
      url: 'http://localhost:5996/',
      timeout_ms: 2_000,
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000 + CALL_DEADLINE_MARGIN_MS);
    await settled;
    expect(seen[0]?.['navTimeoutMs']).toBe(2_000 + CALL_DEADLINE_MARGIN_MS);
  });
});

describe('a deadline that passes after the page loaded (#2301)', () => {
  it('releases the tab when the SDK wait ends after the agent had its refusal', async () => {
    const released: string[] = [];
    let readerAnswer: (injected: boolean) => void = () => undefined;
    const lease: Lease = {
      sessionId: 'lease-1',
      url: 'http://localhost:5995/',
      release: () => Promise.resolve(),
      // A busy page does not answer the reader for a long time.
      injectReader: () =>
        new Promise<boolean>((resolve) => {
          readerAnswer = resolve;
        }),
      isLoading: () => Promise.resolve(false),
    };
    const pool = {
      ...stuckPool().pool,
      acquire: () => Promise.resolve(lease),
      release: (sessionId: string) => {
        released.push(sessionId);
        return Promise.resolve();
      },
      dialFailureUrl: () => undefined,
    } as unknown as BrowserPool;
    const settled = runTool(LEASE_ACQUIRE_TOOL, leaseDeps(pool), {
      url: 'http://localhost:5995/',
      timeout_ms: 0,
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MARGIN_MS);
    const error = await settled;
    expect(error).toBeInstanceOf(CallDeadlineError);
    expect((error as CallDeadlineError).step).toBe('the Reticle SDK in the page to connect');
    expect(released, 'the call is still waiting, so nothing is released yet').toEqual([]);

    readerAnswer(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(released, 'nobody will learn this lease id, so its slot is freed').toEqual(['lease-1']);
  });
});

describe('a retry behind an acquire that passed its deadline (#2301)', () => {
  it('names the earlier acquire it waits for, and opens no tab once nobody waits', async () => {
    const { pool, load, loading, released } = stuckPool();
    const deps = leaseDeps(pool);
    const args = { url: 'http://localhost:5997/', timeout_ms: 2_000 };
    const first = runTool(LEASE_ACQUIRE_TOOL, deps, args).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000 + CALL_DEADLINE_MARGIN_MS);
    expect(await first).toBeInstanceOf(CallDeadlineError);

    // The agent tries again. The first handler still holds the lock on this origin.
    const retry = runTool(LEASE_ACQUIRE_TOOL, deps, args).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000 + CALL_DEADLINE_MARGIN_MS);
    expect(((await retry) as Error).message).toContain(
      'an earlier acquire on http://localhost:5997 to finish',
    );

    // The first page load ends at last: its tab is released, and the retry opens none.
    load(loading[0] ?? '');
    await vi.advanceTimersByTimeAsync(0);
    expect(loading).toHaveLength(1);
    expect(released).toEqual([loading[0]]);
  });
});

describe('a tool whose timeout_ms is not the whole call', () => {
  it('gets no total deadline', async () => {
    const slow: ToolDef = {
      name: ReticleTool.ACT_SEQUENCE,
      description: '',
      inputSchema: {},
      handler: never,
    };
    let done = false;
    void runTool(slow, leaseDeps(stuckPool().pool), { timeout_ms: 0 })
      .catch(() => undefined)
      .finally(() => {
        done = true;
      });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(done).toBe(false);
  });
});
