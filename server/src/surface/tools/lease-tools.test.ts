/**
 * Lease tools: acquire stamps identity into the URL and returns a correlatable sessionId; release
 * frees the slot; both fail clearly when no pool is wired. A fake pool stands in for the real one.
 */

import { describe, expect, it } from 'vitest';
import {
  LeaseNotReadyReason,
  ReticleCommand,
  RETICLE_URL_PARAM,
  Verified,
  VerifiedReason,
} from '@reticlehq/core';
import {
  LEASE_TOOLS,
  acquireLeasedSession,
  appendReticleParams,
  cleanNavError,
  evaluateSeedPrecondition,
  hasOriginLock,
  scrubSeedFromError,
} from './lease-tools.js';
import { serverAcceptedAfterTimeout } from './lease-seed.js';
import { CdpConnectError } from '@/portal/pool/playwright-launcher.js';
import {
  LEASE_READY_TIMEOUT_MS,
  awaitLeaseAnswering,
  connectOrInject,
  waitForLeasedSession,
} from './lease-readiness.js';
import { assertVerdict } from './assert/assert-verdict.js';
import {
  evaluatePredicate,
  type Predicate,
  type PredicateSession,
} from '@reticlehq/engine/question/predicate/predicate.js';
import type { Session } from '@/portal/session/session.js';
import { recoveryFor } from './error-recovery.js';
import { ReticleTool } from '@reticlehq/core';
import type { ToolDeps } from './tool-kit.js';
import { claimedArtifactRoot } from '@/memory/project/root-claims.js';
import { PoolAtCapacityError, type BrowserPool, type Lease } from '@/portal/pool/browser-pool.js';
import {
  clearConnectFailure,
  connectFailureFromConsole,
  recordConnectFailure,
} from '@/portal/pool/connect-failure.js';
import { NotHtmlDocumentError } from '@/portal/pool/zero-install.js';

function tool(name: string): (deps: ToolDeps, args: Record<string, unknown>) => Promise<unknown> {
  const def = LEASE_TOOLS.find((t) => t.name === name);
  if (def === undefined) {
    throw new Error(`no lease tool ${name}`);
  }
  // Called on its own def rather than detached. `handler` is declared method-style (see tool-kit.ts),
  // so lifting the reference out drops the receiver — harmless for these handlers today, and exactly
  // the kind of thing that stops being harmless without warning.
  return (deps, args) => def.handler(deps, args);
}

/** A pool stub that records acquire calls and tracks active count. */
function fakePool(): {
  pool: BrowserPool;
  acquired: {
    url: string;
    sessionId: string | undefined;
    seedStorage?: unknown;
    headed?: boolean;
    initScript?: unknown;
    emulate?: unknown;
  }[];
  /** Every (registeredId, leaseId) pair the lease told the pool about. */
  aliased: [string, string][];
  released: string[];
} {
  const acquired: {
    url: string;
    sessionId: string | undefined;
    seedStorage?: unknown;
    headed?: boolean;
    initScript?: unknown;
    emulate?: unknown;
  }[] = [];
  const headedIds = new Set<string>();
  const certSkipIds = new Set<string>();
  /** What each live lease's page runs, mirroring the real pool's `hostStubScript`. */
  const stubBySession = new Map<string, string>();
  let active = 0;
  const released: string[] = [];
  const aliased: [string, string][] = [];
  const byOrigin = new Map<string, string>();
  const originOf = (url: string): string | undefined => {
    try {
      return new URL(url).origin;
    } catch {
      return undefined;
    }
  };
  const owners = new Map<string, string | undefined>();
  const pool = {
    acquire(
      url: string,
      opts: {
        sessionId?: string;
        seedStorage?: unknown;
        owner?: string;
        headed?: boolean;
        ignoreHTTPSErrors?: boolean;
      } = {},
    ): Promise<Lease> {
      // The real pool takes `initScript`; this double only has to prove it arrived.
      const initScript = (opts as { initScript?: string }).initScript;
      const emulate = (opts as { emulate?: unknown }).emulate;
      acquired.push({
        ...(emulate === undefined ? {} : { emulate }),
        url,
        sessionId: opts.sessionId,
        seedStorage: opts.seedStorage,
        ...(opts.headed === undefined ? {} : { headed: opts.headed }),
        ...(initScript === undefined ? {} : { initScript }),
      });
      if (true === opts.headed && opts.sessionId !== undefined) {
        headedIds.add(opts.sessionId);
      }
      if (true === opts.ignoreHTTPSErrors && opts.sessionId !== undefined) {
        certSkipIds.add(opts.sessionId);
      }
      active += 1;
      const sessionId = opts.sessionId ?? 'gen';
      owners.set(sessionId, opts.owner);
      if ('string' === typeof initScript && initScript.length > 0) {
        stubBySession.set(sessionId, initScript);
      }
      const origin = originOf(url);
      if (origin !== undefined) {
        byOrigin.set(origin, sessionId);
      }
      return Promise.resolve({ sessionId, url, release: () => Promise.resolve() });
    },
    release(sessionId: string): Promise<void> {
      released.push(sessionId);
      active = Math.max(0, active - 1);
      stubBySession.delete(sessionId);
      for (const [origin, id] of byOrigin) {
        if (id === sessionId) {
          byOrigin.delete(origin);
        }
      }
      return Promise.resolve();
    },
    activeCount: () => active,
    queuedCount: () => 0,
    leasedSessionIds: () => [...byOrigin.values()],
    leaseUrl: (id: string) => {
      for (const [origin, leased] of byOrigin) {
        if (leased === id) {
          return origin;
        }
      }
      return undefined;
    },
    leaseTtlMs: () => 300_000,
    // The real pool's rule: only the caller that took a lease is handed it again.
    leaseIdOnOrigin: (origin: string, owner: string | undefined) => {
      const id = byOrigin.get(origin);
      return id !== undefined && owner !== undefined && owners.get(id) === owner ? id : undefined;
    },
    touch: () => undefined,
    heldBy: (id: string, owner: string | undefined) =>
      owner !== undefined && owners.get(id) === owner,
    isHeaded: (id: string) => headedIds.has(id),
    ignoresHTTPSErrors: (id: string) => certSkipIds.has(id),
    stubInstalled: (id: string) => stubBySession.has(id),
    hostStubScript: (id: string) => stubBySession.get(id),
    alias: (registeredId: string, leaseId: string) => {
      aliased.push([registeredId, leaseId]);
    },
    // No page to move: a reused lease on another page stays where it is.
    gotoLease: () => Promise.resolve(false),
  } as unknown as BrowserPool;
  return { pool, acquired, aliased, released };
}

// A sessions stub where the leased tab is already "connected", so acquire's wait-for-ready resolves
// immediately (no real polling) in the happy path.
// The clock moves one second at each read, so a wait that does not end early ends after a few polls.
let fakeTime = 0;
const baseDeps = {
  sessions: { get: () => ({ id: 'live' }) },
  attachId: 'agent-1',
  now: () => (fakeTime += 1_000),
} as unknown as ToolDeps;

describe('appendReticleParams', () => {
  it('adds the namespaced session (and project) params to a normal url', () => {
    const out = appendReticleParams('http://localhost:3000/dash', 'lease-1', 'acme');
    const u = new URL(out);
    expect(u.searchParams.get(RETICLE_URL_PARAM.SESSION)).toBe('lease-1');
    expect(u.searchParams.get(RETICLE_URL_PARAM.PROJECT)).toBe('acme');
    expect(u.pathname).toBe('/dash');
  });

  it('preserves existing query params', () => {
    const out = appendReticleParams('http://localhost:3000/?tab=2', 'lease-9');
    const u = new URL(out);
    expect(u.searchParams.get('tab')).toBe('2');
    expect(u.searchParams.get(RETICLE_URL_PARAM.SESSION)).toBe('lease-9');
    expect(u.searchParams.has(RETICLE_URL_PARAM.PROJECT)).toBe(false);
  });
});

describe('a lease the platform opens for a drive', () => {
  it('says on its address how the HUD starts, so it never paints one it was asked not to', () => {
    const u = new URL(
      appendReticleParams('http://localhost:3000/', 'lease-1', undefined, 'hidden'),
    );
    expect(u.searchParams.get(RETICLE_URL_PARAM.HUD)).toBe('hidden');
    expect(
      new URL(appendReticleParams('http://localhost:3000/', 'l')).searchParams.has(
        RETICLE_URL_PARAM.HUD,
      ),
    ).toBe(false);
  });

  it('opens a window when asked, and never hands back the headless tab on the same origin', async () => {
    const { pool, acquired } = fakePool();
    const headless = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const headed = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/', headed: true, hud: 'removed' },
    )) as { sessionId: string; reused?: boolean };
    expect(headed.sessionId).not.toBe(headless.sessionId);
    expect(headed.reused).toBeUndefined();
    expect(acquired.map((a) => a.headed)).toEqual([undefined, true]);
    expect(new URL(acquired[1]?.url ?? '').searchParams.get(RETICLE_URL_PARAM.HUD)).toBe('removed');
  });
});

/*
 * A lease opened by `reticle try` or a chat drive wrote wherever the page's project id resolved —
 * `~/.reticle/unmatched/` for an app with none — so the run never synced and try's wait timed out.
 */
describe('a lease opened for a caller’s project', () => {
  it('writes into the root the caller named, from the moment its page registers', async () => {
    const { pool, acquired } = fakePool();
    await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3100/', root: '/work/shop/.reticle' },
    );
    const leaseId = acquired[0]?.sessionId ?? '';
    expect(claimedArtifactRoot(leaseId, acquired[0]?.url)).toBe('/work/shop/.reticle');
    await tool(ReticleTool.LEASE_RELEASE)({ ...baseDeps, pool }, { sessionId: leaseId });
    expect(claimedArtifactRoot(leaseId, undefined)).toBeUndefined();
  });
});

describe('cleanNavError', () => {
  it('extracts the net:: code from a noisy Playwright goto error (ANSI + call log stripped)', () => {
    const raw = `page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:5999/?__reticle_session=lease-x\nCall log:\n\u001b[2m  - navigating\u001b[22m`;
    expect(cleanNavError(new Error(raw))).toBe('net::ERR_CONNECTION_REFUSED');
  });

  it('reports a timeout plainly', () => {
    expect(cleanNavError(new Error('page.goto: Timeout 30000ms exceeded.'))).toBe(
      'navigation timed out',
    );
  });

  it('falls back to a trimmed first line without the url tail', () => {
    expect(cleanNavError(new Error('page.goto: something odd at http://x/y?z'))).toBe(
      'something odd',
    );
  });
});

describe('reticle_lease_acquire failure surfaces a clean message', () => {
  it('a navigation failure becomes "could not open <url> — is the app running?"', async () => {
    const pool = {
      acquire: () =>
        Promise.reject(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://x/')),
      leaseIdOnOrigin: () => undefined,
      activeCount: () => 0,
      queuedCount: () => 0,
    } as unknown as BrowserPool;
    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, { url: 'http://localhost:3000/' }),
    ).rejects.toThrow(
      /could not open http:\/\/localhost:3000\/ — is the app running there\? \(net::ERR_CONNECTION_REFUSED\)/,
    );
  });

  // A cold dev server compiling a route for the first time can outlast the navigation budget. The
  // app is running; "is the app running there?" sends the agent hunting for a missing server
  // instead of retrying (#1460).
  it('a navigation timeout says the page did not finish loading, and leads with the retry', async () => {
    const pool = {
      acquire: () =>
        Promise.reject(
          new Error(
            'page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "http://localhost:3000/", waiting until "load"',
          ),
        ),
      leaseIdOnOrigin: () => undefined,
      activeCount: () => 0,
      queuedCount: () => 0,
    } as unknown as BrowserPool;
    const acquire = tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    );
    await expect(acquire).rejects.toThrow(
      /could not open http:\/\/localhost:3000\/ — the page did not finish loading within 30 s \(navigation timed out\)\. If the app is running, .*retry the acquire\. If it is not running, start it first\./,
    );
    await expect(acquire).rejects.not.toThrow(/is the app running there/);
  });

  // A Next.js dev server compiling its first route outlasts the 30 s budget while holding the
  // connection open. "Start it first" there sent agents to start a second dev server (#2005).
  const timedOutPool = {
    acquire: () => Promise.reject(new Error('page.goto: Timeout 30000ms exceeded.')),
    leaseIdOnOrigin: () => undefined,
    activeCount: () => 0,
    queuedCount: () => 0,
  } as unknown as BrowserPool;

  it('a timeout on a port that accepted the connection says the server is compiling, not to start it', async () => {
    const asked: number[] = [];
    const portAccepts = (port: number): Promise<boolean> => {
      asked.push(port);
      return Promise.resolve(true);
    };
    const acquire = tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: timedOutPool, portAccepts },
      { url: 'http://localhost:3000/' },
    );
    await expect(acquire).rejects.toThrow(
      /within 30 s \(navigation timed out\)\. The server accepted the connection, so it is running and is probably still compiling this route: wait a few seconds, then acquire the lease again\. Do not start another dev server\./,
    );
    await expect(acquire).rejects.not.toThrow(/start it first/);
    expect(asked).toEqual([3000]);
  });

  it('keeps the start-it advice when nothing accepted the connection', async () => {
    const acquire = tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: timedOutPool, portAccepts: () => Promise.resolve(false) },
      { url: 'http://localhost:3000/' },
    );
    await expect(acquire).rejects.toThrow(/If it is not running, start it first\./);
    await expect(acquire).rejects.not.toThrow(/accepted the connection/);
  });
});

describe('serverAcceptedAfterTimeout', () => {
  const timeout = new Error('page.goto: Timeout 30000ms exceeded.');
  const yes =
    (asked: number[]) =>
    (port: number): Promise<boolean> => {
      asked.push(port);
      return Promise.resolve(true);
    };

  it('probes the loopback port of the URL, defaulting by scheme', async () => {
    const asked: number[] = [];
    expect(
      await serverAcceptedAfterTimeout('http://127.0.0.1:5173/a', timeout, undefined, yes(asked)),
    ).toBe(true);
    expect(
      await serverAcceptedAfterTimeout('https://localhost/', timeout, undefined, yes(asked)),
    ).toBe(true);
    expect(asked).toEqual([5173, 443]);
  });

  it('does not probe a remote host, a non-timeout failure, or without a probe', async () => {
    const asked: number[] = [];
    const refused = new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/');
    expect(
      await serverAcceptedAfterTimeout('https://app.example.com/', timeout, undefined, yes(asked)),
    ).toBe(false);
    expect(
      await serverAcceptedAfterTimeout('http://localhost:3000/', refused, undefined, yes(asked)),
    ).toBe(false);
    expect(
      await serverAcceptedAfterTimeout('http://localhost:3000/', timeout, undefined, undefined),
    ).toBe(false);
    expect(asked).toEqual([]);
  });

  it('reads a failing probe as no answer', async () => {
    const failing = (): Promise<boolean> => Promise.reject(new Error('EPERM'));
    expect(
      await serverAcceptedAfterTimeout('http://localhost:3000/', timeout, undefined, failing),
    ).toBe(false);
  });
});

describe('reticle_lease_acquire at the pool cap (#1535)', () => {
  it('asks the pool to refuse rather than queue, and passes its refusal through unchanged', async () => {
    const seen: unknown[] = [];
    const pool = {
      acquire: (_url: string, opts: unknown) => {
        seen.push(opts);
        return Promise.reject(new PoolAtCapacityError(3));
      },
      leaseIdOnOrigin: () => undefined,
      activeCount: () => 3,
      queuedCount: () => 0,
    } as unknown as BrowserPool;
    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, { url: 'http://localhost:3000/' }),
    ).rejects.toThrow(
      'all 3 lease slots are in use. Release one (reticle_lease{action:"release"}, or stop a `reticle drive`), or raise RETICLE_MAX_CONTEXTS.',
    );
    expect(seen).toEqual([expect.objectContaining({ whenFull: 'refuse' })]);
  });
});

describe('reticle_lease_acquire preflights the browser (#400)', () => {
  it('refuses at the first call with the install fix when Chromium is absent, without a round trip', async () => {
    const { pool, acquired } = fakePool();
    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(
        { ...baseDeps, pool, browserProbe: () => Promise.resolve({ exists: false }) },
        { url: 'http://localhost:3000/' },
      ),
      // Carries "Chromium is not installed" so error-recovery routes it to the NO_POOL fix rather
      // than the misleading "is the app running?" a launch failure inside acquire would have produced.
    ).rejects.toThrow(/Chromium is not installed/);
    // The point of a PREflight: the pool was never asked to open anything.
    expect(acquired).toHaveLength(0);
  });

  /** The user named a browser and the name is wrong. Nothing is missing from Playwright. */
  it('names a wrong RETICLE_CHROMIUM_PATH without claiming Chromium is not installed', async () => {
    const { pool, acquired } = fakePool();
    const attempt = tool(ReticleTool.LEASE_ACQUIRE)(
      {
        ...baseDeps,
        pool,
        browserProbe: () =>
          Promise.resolve({ exists: false, executablePath: '/opt/nope/chrome', configured: true }),
      },
      { url: 'http://localhost:3000/' },
    );
    await expect(attempt).rejects.toThrow(/RETICLE_CHROMIUM_PATH points at \/opt\/nope\/chrome/);
    await expect(attempt).rejects.not.toThrow(/not installed/);
    expect(acquired).toHaveLength(0);
  });

  it('proceeds normally when the probe says Chromium is present', async () => {
    const { pool, acquired } = fakePool();
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, browserProbe: () => Promise.resolve({ exists: true }) },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    expect(result.sessionId).toMatch(/^lease-/);
    expect(acquired).toHaveLength(1);
  });

  it('skips the preflight entirely when no probe is wired (unchanged default)', async () => {
    const { pool, acquired } = fakePool();
    await tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, { url: 'http://localhost:3000/' });
    expect(acquired).toHaveLength(1);
  });

  it('surfaces CdpConnectError directly without asking whether the app is running or probing the port (#2858)', async () => {
    let probed = false;
    const cdpError = new CdpConnectError(
      'could not connect to browser at RETICLE_CDP_URL (http://127.0.0.1:9222): Timeout 30000ms exceeded. Make sure the browser is running with --remote-debugging-port, or unset RETICLE_CDP_URL.',
    );
    const { pool } = fakePool();
    pool.acquire = () => Promise.reject(cdpError);
    const attempt = tool(ReticleTool.LEASE_ACQUIRE)(
      {
        ...baseDeps,
        pool,
        portAccepts: () => {
          probed = true;
          return Promise.resolve(true);
        },
      },
      { url: 'http://localhost:3000/' },
    );
    await expect(attempt).rejects.toThrow(/RETICLE_CDP_URL/);
    await expect(attempt).rejects.not.toThrow(/is the app running/);
    await expect(attempt).rejects.not.toThrow(/compiling/);
    expect(probed).toBe(false);
  });
});

describe('waitForLeasedSession', () => {
  it('resolves true as soon as the tab is connected (no waiting)', async () => {
    const sleeper = (): Promise<void> => Promise.reject(new Error('should not sleep'));
    await expect(waitForLeasedSession(() => true, sleeper)).resolves.toBe(true);
  });

  it('polls then resolves true once the tab connects', async () => {
    let calls = 0;
    const connected = (): boolean => ++calls >= 3; // connects on the 3rd check
    const noWait = (): Promise<void> => Promise.resolve();
    await expect(waitForLeasedSession(connected, noWait, 10, 0)).resolves.toBe(true);
  });

  it('resolves false after exhausting attempts (app has no SDK)', async () => {
    const noWait = (): Promise<void> => Promise.resolve();
    await expect(waitForLeasedSession(() => false, noWait, 5, 0)).resolves.toBe(false);
  });
});

describe('awaitLeaseAnswering', () => {
  /** A clock that moves only when the wait sleeps, so the test reads polls, not wall time. */
  function steppedClock(): {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    slept: () => number;
  } {
    let t = 0;
    let sleeps = 0;
    return {
      now: () => t,
      sleep: (ms: number) => {
        t += ms;
        sleeps += 1;
        return Promise.resolve();
      },
      slept: () => sleeps,
    };
  }

  it('waits until the tab registers and answers, then says it is ready', async () => {
    const clock = steppedClock();
    let looks = 0;
    const tab = { command: () => Promise.resolve({ ok: true }) };
    const reason = await awaitLeaseAnswering(
      () => (++looks >= 4 ? tab : undefined),
      clock.now() + 10_000,
      clock.now,
      clock.sleep,
    );
    expect(reason).toBeUndefined();
    expect(clock.slept()).toBe(3);
  });

  it('waits for a tab that registered but does not answer yet', async () => {
    const clock = steppedClock();
    let probes = 0;
    const tab = {
      command: () =>
        ++probes >= 3 ? Promise.resolve({ ok: true }) : Promise.reject(new Error('timed out')),
    };
    const reason = await awaitLeaseAnswering(
      () => tab,
      clock.now() + 10_000,
      clock.now,
      clock.sleep,
    );
    expect(reason).toBeUndefined();
    expect(probes).toBe(3);
  });

  it('gives the reason at the deadline when the tab never answers', async () => {
    const clock = steppedClock();
    const tab = { command: () => Promise.reject(new Error('timed out')) };
    const reason = await awaitLeaseAnswering(
      () => tab,
      clock.now() + 1_000,
      clock.now,
      clock.sleep,
    );
    expect(reason).toBe(LeaseNotReadyReason.SDK_STOPPED_ANSWERING);
    // Bounded: it stops at the deadline, it does not poll for ever.
    expect(clock.now()).toBeGreaterThanOrEqual(1_000);
    expect(clock.slept()).toBeLessThanOrEqual(11);
  });

  it('looks once and does not sleep when the deadline has already passed', async () => {
    const clock = steppedClock();
    const reason = await awaitLeaseAnswering(() => undefined, clock.now(), clock.now, clock.sleep);
    expect(reason).toBe(LeaseNotReadyReason.SDK_STOPPED_ANSWERING);
    expect(clock.slept()).toBe(0);
  });
});

describe('reticle_lease_acquire waits until the lease is ready (#1650)', () => {
  /** A tab that registers on the given look of the sessions map, and answers from the given probe. */
  function lateTab(
    registersOnLook: number,
    answersOnProbe: number,
  ): {
    sessions: { get: (id: string) => unknown; all: () => { id: string; url?: string }[] };
    probes: () => number;
  } {
    let looks = 0;
    let probes = 0;
    const tab = {
      id: 'late',
      command: () =>
        ++probes >= answersOnProbe
          ? Promise.resolve({ ok: true })
          : Promise.reject(new Error("command 'capabilities' timed out after 1500ms")),
    };
    return {
      sessions: {
        get: () => (++looks >= registersOnLook ? tab : undefined),
        all: () => [],
        lastClosure: () => undefined,
      } as never,
      probes: () => probes,
    };
  }

  it('answers ready: true once a tab that connects late registers and answers', async () => {
    const { pool } = fakePool();
    const { sessions, probes } = lateTab(4, 1);
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; notReadyReason?: string };
    expect(result.ready).toBe(true);
    expect(result.notReadyReason).toBeUndefined();
    expect(probes()).toBeGreaterThanOrEqual(1);
  });

  it('never answers ready: true for a tab that registered and does not answer', async () => {
    // The #1650 shape: `ready: true`, then the next read timed out. Registered is not answering.
    const { pool } = fakePool();
    const { sessions } = lateTab(1, Number.POSITIVE_INFINITY);
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/', timeout_ms: 3_000 },
    )) as { ready: boolean; notReadyReason?: string };
    expect(result.ready).toBe(false);
    expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_STOPPED_ANSWERING);
  });

  it('keeps waiting for a registered tab whose first probes fail, then answers ready: true', async () => {
    const { pool } = fakePool();
    const { sessions, probes } = lateTab(1, 3);
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean };
    expect(result.ready).toBe(true);
    expect(probes()).toBe(3);
  });

  it('takes timeout_ms as the bound: 0 looks once and answers why it is not ready', async () => {
    const { pool } = fakePool();
    const { sessions } = lateTab(Number.POSITIVE_INFINITY, 1);
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/', timeout_ms: 0 },
    )) as { ready: boolean; notReadyReason?: string };
    expect(result.ready).toBe(false);
    expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_NEVER_DIALLED);
  });

  it('accepts timeout_ms on its input schema, and has a named default', () => {
    const def = LEASE_TOOLS.find((t) => t.name === ReticleTool.LEASE_ACQUIRE);
    expect(Object.keys(def?.inputSchema ?? {})).toContain('timeout_ms');
    expect(LEASE_READY_TIMEOUT_MS).toBeGreaterThan(0);
  });
});

describe('reticle_lease_acquire', () => {
  it('navigates to the app url with a stamped session and returns it ready', async () => {
    const { pool, acquired } = fakePool();
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      {
        url: 'http://localhost:3000/dashboard',
        projectId: 'acme',
      },
    )) as { sessionId: string; url: string; leased: number; ready: boolean };

    expect(result.sessionId).toMatch(/^lease-/);
    expect(result.url).toBe('http://localhost:3000/dashboard'); // clean url returned to the agent
    expect(result.ready).toBe(true); // the wait-for-connect resolved
    expect(result.leased).toBe(1);

    // The pool was navigated to the identity-stamped url, correlated to the returned sessionId.
    const navUrl = new URL(acquired[0]?.url ?? '');
    expect(navUrl.searchParams.get(RETICLE_URL_PARAM.SESSION)).toBe(result.sessionId);
    expect(navUrl.searchParams.get(RETICLE_URL_PARAM.PROJECT)).toBe('acme');
    expect(acquired[0]?.sessionId).toBe(result.sessionId);
  });

  it('gives a second agent on the same origin its own tab, and never releases the first (#1226)', async () => {
    const { pool, acquired, released } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/login' },
    )) as { sessionId: string };
    const other = { ...baseDeps, pool, attachId: 'agent-2' } as ToolDeps;
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(other, {
      url: 'http://localhost:3000/login',
    })) as { sessionId: string; reused?: boolean };
    const seeded = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...other, attachId: 'agent-3' },
      { url: 'http://localhost:3000/login', seedStorage: { local: { token: 'x' } } },
    )) as { sessionId: string };

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
    expect(seeded.sessionId).not.toBe(first.sessionId);
    expect(acquired).toHaveLength(3);
    expect(released).toEqual([]);
  });

  /*
   * Sub-agents of one client share one MCP connection, so for the pool they are one owner, and a
   * second acquire on the origin returned the first one's tab. Each drove the other's page (#1932).
   */
  it('mints a separate tab on the same origin when fresh is asked, and keeps the held one', async () => {
    const { pool, acquired, released } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/dashboard' },
    )) as { sessionId: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/settings', fresh: true },
    )) as { sessionId: string; reused?: boolean };

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
    expect(acquired).toHaveLength(2);
    expect(released).toEqual([]);
  });

  it('names fresh in the hint when it hands back a held lease', async () => {
    const { pool } = fakePool();
    await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/a' },
    );
    const again = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/b' },
    )) as { hint?: string };
    expect(again.hint).toContain('fresh: true');
  });

  it('reuses a live lease on the same origin rather than minting a second tab', async () => {
    // The reported case: acquire, the page needs a reload, acquire again. A second context
    // leaves both tabs connected and every later tool requires sessionId.
    const { pool, acquired } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/dashboard' },
    )) as { sessionId: string; reused?: boolean };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/settings' },
    )) as { sessionId: string; reused?: boolean; hint?: string; leased: number };

    expect(second.sessionId).toBe(first.sessionId);
    expect(second.reused).toBe(true);
    expect(second.leased).toBe(1);
    expect(second.hint).toMatch(/already hold a lease on this origin/);
    expect(second.hint).toContain(first.sessionId);
    // Persona drive: a fresh context was asked for and the previous persona's signed-in tab came
    // back; the answer says the identity comes with it.
    expect(second.hint).toMatch(/still signed in/);
    expect(acquired).toHaveLength(1);
  });

  // A reused lease answers for the page it was asked for (#1667). Its tab is wherever the last
  // caller left it, so it is moved there first, and when it cannot be, the answer says where it is.
  const reuseOnAnotherPage = (goto: (target: string) => Promise<boolean>) => {
    const { pool } = fakePool();
    const gotos: string[] = [];
    const tab = { id: 'live', url: 'http://localhost:3000/a' };
    (pool as unknown as { gotoLease: (id: string, target: string) => Promise<boolean> }).gotoLease =
      (_id, target) => {
        gotos.push(target);
        return goto(target).then((went) => {
          if (went) {
            tab.url = target;
          }
          return went;
        });
      };
    const deps = {
      ...baseDeps,
      pool,
      sessions: { get: () => tab },
      now: () => Date.now(),
    } as unknown as ToolDeps;
    return { deps, tab, gotos };
  };

  it('moves a reused lease to the requested page when its tab is on another one', async () => {
    const { deps, tab, gotos } = reuseOnAnotherPage(() => Promise.resolve(true));
    await tool(ReticleTool.LEASE_ACQUIRE)(deps, { url: 'http://localhost:3000/a' });
    tab.url = 'http://localhost:3000/b';
    const again = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/c',
    })) as { url: string; reused?: boolean; ready: boolean; navigated?: boolean };

    expect(gotos.map((u) => new URL(u).pathname)).toEqual(['/c']);
    expect(new URL(tab.url).pathname).toBe('/c');
    expect(again).toMatchObject({ reused: true, ready: true, navigated: true });
    expect(new URL(again.url).pathname).toBe('/c');
  });

  it('leaves a reused lease in place when its tab is already on the requested page', async () => {
    const { deps, tab, gotos } = reuseOnAnotherPage(() => Promise.resolve(true));
    await tool(ReticleTool.LEASE_ACQUIRE)(deps, { url: 'http://localhost:3000/c' });
    tab.url = `http://localhost:3000/c?${RETICLE_URL_PARAM.SESSION}=gen`;
    const again = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/c',
    })) as { reused?: boolean; navigated?: boolean };

    expect(gotos).toEqual([]);
    expect(again.reused).toBe(true);
    expect(again.navigated).toBeUndefined();
  });

  it('says a moved lease is not ready when its SDK does not come back on the new page', async () => {
    const { deps, tab } = reuseOnAnotherPage(() => Promise.resolve(true));
    await tool(ReticleTool.LEASE_ACQUIRE)(deps, { url: 'http://localhost:3000/a' });
    tab.url = 'http://localhost:3000/b';
    // The tab went, but no SDK has reported from the new page; the clock runs out at once.
    let clock = 0;
    const silent = {
      ...deps,
      pool: {
        ...deps.pool,
        gotoLease: () => Promise.resolve(true),
      },
      now: () => (clock += 60_000),
    } as unknown as ToolDeps;
    const again = (await tool(ReticleTool.LEASE_ACQUIRE)(silent, {
      url: 'http://localhost:3000/c',
    })) as { ready: boolean; notReadyReason?: string; navigated?: boolean };

    expect(again).toMatchObject({
      ready: false,
      notReadyReason: LeaseNotReadyReason.SDK_NEVER_DIALLED,
      navigated: true,
    });
  });

  it('answers with the page a reused lease is on when it cannot be moved', async () => {
    const { deps, tab, gotos } = reuseOnAnotherPage(() => Promise.resolve(false));
    await tool(ReticleTool.LEASE_ACQUIRE)(deps, { url: 'http://localhost:3000/a' });
    tab.url = 'http://localhost:3000/b';
    const again = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/c',
    })) as { url: string; reused?: boolean; navigated?: boolean };

    expect(gotos).toHaveLength(1);
    expect(again).toMatchObject({ reused: true, navigated: false, url: 'http://localhost:3000/b' });
  });

  it('replaces a held lease asked for with the other certificate setting, and reuses it otherwise', async () => {
    // A context's ignoreHTTPSErrors is fixed when it is made, so `false` after `true` must not get
    // the same context back with certificate checks still off (#1255).
    const { pool, acquired, released } = fakePool();
    const acquire = (
      args: Record<string, unknown>,
    ): Promise<{ sessionId: string; reused?: boolean }> =>
      tool(ReticleTool.LEASE_ACQUIRE)(
        { ...baseDeps, pool },
        { url: 'https://localhost:5173/', ...args },
      ) as Promise<{ sessionId: string; reused?: boolean }>;

    const opted = await acquire({ ignoreHTTPSErrors: true });
    const same = await acquire({});
    const sameExplicit = await acquire({ ignoreHTTPSErrors: true });
    const checked = await acquire({ ignoreHTTPSErrors: false });

    expect(same.reused).toBe(true);
    expect(sameExplicit.reused).toBe(true);
    expect(checked.reused).toBeUndefined();
    expect(checked.sessionId).not.toBe(opted.sessionId);
    expect(released).toEqual([opted.sessionId]);
    expect(acquired).toHaveLength(2);
  });

  it('mints a second lease when the first is on a different origin', async () => {
    const { pool, acquired } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3001/' },
    )) as { sessionId: string; reused?: boolean };

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
    expect(acquired).toHaveLength(2);
    expect(pool.activeCount()).toBe(2);
  });

  it('releases a dead lease on this origin and mints a fresh one', async () => {
    // The tab is gone: the person closed it, or its context died. Its page will not go anywhere
    // and cannot be asked anything, so there is nothing to load again and nothing worth keeping.
    const fake = fakePool();
    const { acquired, released } = fake;
    const pool = {
      ...fake.pool,
      gotoLease: () => Promise.resolve(false),
      viewportOfLease: () => Promise.resolve(undefined),
    } as unknown as BrowserPool;
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const sessions = {
      get: (id: string) => (id === first.sessionId ? undefined : { id }),
      all: () => [],
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string; reused?: boolean };

    expect(released).toEqual([first.sessionId]);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
    expect(acquired).toHaveLength(2);
    expect(pool.activeCount()).toBe(1);
  });

  // A tab that never registered is the first acquire's `ready: false`. Its context can hold a
  // sign-in, and a new context has no cookies, so a retry used to come back signed out (#1924).
  it('keeps a held lease that loads again but does not connect, and mints no signed-out context', async () => {
    const fake = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: fake.pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const gone: string[] = [];
    const pool = {
      ...fake.pool,
      gotoLease: (_id: string, to: string) => {
        gone.push(to);
        return Promise.resolve(true);
      },
    } as unknown as BrowserPool;
    const sessions = {
      get: (id: string) => (id === first.sessionId ? undefined : { id }),
      all: () => [],
      lastClosure: () => undefined,
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/', timeout_ms: 0 },
    )) as {
      sessionId: string;
      ready: boolean;
      notReadyReason?: string;
      reused?: boolean;
      hint?: string;
    };

    expect(gone).toHaveLength(1);
    expect(fake.released).toEqual([]);
    expect(fake.acquired).toHaveLength(1);
    expect(pool.activeCount()).toBe(1);
    expect(second).toMatchObject({
      sessionId: first.sessionId,
      ready: false,
      notReadyReason: LeaseNotReadyReason.SDK_NEVER_DIALLED,
      reused: true,
    });
    expect(second.hint).toContain('sign-in are kept');
    expect(second.hint).toContain('seedStorage');
  });

  it('names a refused dial on a held lease that loads again (#1842)', async () => {
    const fake = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: fake.pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const pool = {
      ...fake.pool,
      gotoLease: () => Promise.resolve(true),
    } as unknown as BrowserPool;
    const cause = 'the pairing token does not match';
    const sessions = {
      get: (id: string) => (id === first.sessionId ? undefined : { id }),
      all: () => [],
      lastClosure: () => ({ at: fakeTime + 60_000, reason: cause }),
      connectedSinceLastClosure: () => false,
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/', timeout_ms: 0 },
    )) as { notReadyReason?: string; hint?: string };

    expect(second.notReadyReason).toBe(LeaseNotReadyReason.SDK_DIAL_REFUSED);
    expect(second.hint).toContain(cause);
  });

  // A dev server that restarts during the retry refuses the navigation, but the tab and its
  // context are still open. Releasing it then threw the sign-in away, and the mint failed too.
  it('keeps a held lease whose page is open but did not load, and says the app did not answer', async () => {
    const fake = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: fake.pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const pool = {
      ...fake.pool,
      gotoLease: () => Promise.resolve(false),
      viewportOfLease: () => Promise.resolve({ width: 1440, height: 900 }),
    } as unknown as BrowserPool;
    const sessions = {
      get: (id: string) => (id === first.sessionId ? undefined : { id }),
      all: () => [],
    };
    const probed: number[] = [];
    const portAccepts = (port: number): Promise<boolean> => {
      probed.push(port);
      return Promise.resolve(false);
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions, portAccepts } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string; ready: boolean; reused?: boolean; hint?: string };

    expect(fake.released).toEqual([]);
    expect(fake.acquired).toHaveLength(1);
    expect(second).toMatchObject({ sessionId: first.sessionId, ready: false, reused: true });
    expect(probed).toEqual([3000]);
    expect(second.hint).toContain('could not load http://localhost:3000/');
    expect(second.hint).toContain('nothing accepts connections on port 3000');
    expect(second.hint).toContain('sign-in are kept');
  });

  // A frozen page (a script in an endless loop) answers neither the navigation nor any question.
  // Without bounds the second acquire waited on it with no limit; it must answer, and the
  // unresponsive tab is treated as gone, as before this change.
  it('answers when the held page never settles, and treats the frozen tab as gone', async () => {
    const fake = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: fake.pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const never = (): Promise<never> => new Promise<never>(() => undefined);
    const gotoBudgets: (number | undefined)[] = [];
    const pool = {
      ...fake.pool,
      gotoLease: (_id: string, _to: string, timeoutMs?: number) => {
        gotoBudgets.push(timeoutMs);
        return never();
      },
      viewportOfLease: never,
      leaseLoading: never,
    } as unknown as BrowserPool;
    const sessions = {
      get: (id: string) => (id === first.sessionId ? undefined : { id }),
      all: () => [],
    };
    const clock = 0;

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions, now: () => clock } as unknown as ToolDeps,
      { url: 'http://localhost:3000/', timeout_ms: 500 },
    )) as { sessionId: string; reused?: boolean };

    // The navigation was given the acquire's own budget, not Playwright's default.
    expect(gotoBudgets).toEqual([500]);
    expect(fake.released).toEqual([first.sessionId]);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
  }, 10_000);

  it('loads a held lease that never connected again in its own context, and answers ready', async () => {
    const fake = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool: fake.pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const gone: string[] = [];
    let registered = false;
    const pool = {
      ...fake.pool,
      leaseUrl: () => `http://localhost:3000/?${RETICLE_URL_PARAM.SESSION}=${first.sessionId}`,
      // The page loads again in the same context, and its SDK dials in on the new document.
      gotoLease: (_id: string, to: string) => {
        gone.push(to);
        registered = true;
        return Promise.resolve(true);
      },
    } as unknown as BrowserPool;
    const sessions = {
      get: (id: string) => (registered && id === first.sessionId ? { id } : undefined),
      all: () => [],
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/dashboard' },
    )) as { sessionId: string; ready: boolean; reused?: boolean };

    expect(fake.released).toEqual([]);
    expect(fake.acquired).toHaveLength(1);
    expect(second).toMatchObject({ sessionId: first.sessionId, ready: true, reused: true });
    // To the page asked for, still carrying the lease's own id.
    expect(gone).toHaveLength(1);
    const to = new URL(gone[0] ?? '');
    expect(to.pathname).toBe('/dashboard');
    expect(to.searchParams.get(RETICLE_URL_PARAM.SESSION)).toBe(first.sessionId);
  });

  it('reuses a live lease whose app registered under its own name', async () => {
    // The asymmetry: the MINT path resolves the id through `resolveLeasedSessionId` — because "an
    // app that names its own session registers under that name, and the id we hand back has to be
    // the one the agent can actually drive" — and the reuse branch looked the lease id up directly
    // instead. The two paths disagreed about what a session id is.
    //
    // It bites when the first acquire returned `ready: false`: the mint path only aliases when its
    // wait resolved, so nothing records the app's own name. If the app connects a moment later,
    // `leaseIdOnOrigin` hands back the raw lease id, the direct lookup misses, and a LIVE lease is
    // released to mint a second context — the tab-poisoning this branch exists to prevent.
    const { pool, acquired } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const appNamed = {
      id: 'my-app',
      url: `http://localhost:3000/?${RETICLE_URL_PARAM.SESSION}=${first.sessionId}`,
    };
    const sessions = {
      get: (id: string) => (id === appNamed.id ? appNamed : undefined),
      all: () => [appNamed],
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/checkout' },
    )) as { sessionId: string; reused?: boolean; leased: number };

    // The id handed back is the one the agent can drive, as on the mint path.
    expect(second.sessionId).toBe(appNamed.id);
    expect(second.reused).toBe(true);
    // The live lease was kept: no second context, and the slot count did not move.
    expect(acquired).toHaveLength(1);
    expect(second.leased).toBe(1);
    expect(pool.activeCount()).toBe(1);
  });

  it('tells the pool the other name a reused lease answers to', async () => {
    // Half a fix without this. Every later touch and release arrives under the id just handed back;
    // the pool is keyed by the id it navigated with, so without the alias the touches miss, the
    // lease ages out despite continuous activity, and the reaper closes the context mid-flow.
    const { pool, acquired, aliased } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const appNamed = {
      id: 'my-app',
      url: `http://localhost:3000/?${RETICLE_URL_PARAM.SESSION}=${first.sessionId}`,
    };
    const sessions = {
      get: (id: string) => (id === appNamed.id ? appNamed : undefined),
      all: () => [appNamed],
    };

    await tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool, sessions } as unknown as ToolDeps, {
      url: 'http://localhost:3000/',
    });

    expect(aliased).toContainEqual([appNamed.id, first.sessionId]);
    expect(acquired).toHaveLength(1);
  });

  /**
   * A sessions stub whose tab answers, or does not, when probed.
   *
   * `answers: 'error'` is the interesting one: a reply saying the command failed still PROVES the
   * SDK is alive, which is the whole question a liveness probe asks.
   */
  function sessionsThatAnswer(
    id: string,
    answers: 'ok' | 'error' | 'never',
  ): {
    deps: { get: (i: string) => unknown; all: () => { id: string; url?: string }[] };
    probes: string[];
  } {
    const probes: string[] = [];
    const session = {
      id,
      command: (name: string) => {
        probes.push(name);
        if ('never' === answers) {
          return Promise.reject(new Error('command timed out after 1500ms'));
        }
        return Promise.resolve({
          ok: 'ok' === answers,
          error: 'error' === answers ? 'nope' : undefined,
        });
      },
    };
    // Answers for ANY id on purpose: the mint path's readiness wait then resolves on its first
    // look, so a test about the mint path costs milliseconds instead of the full 10s wait.
    return {
      deps: { get: (i: string) => (i === id || 'any' === id ? session : undefined), all: () => [] },
      probes,
    };
  }

  it('probes a reused lease and reports a tab that has stopped answering', async () => {
    // `ready: true` used to mean "a row is in the sessions map", which is why a lease could come back
    // ready and then be rejected by snapshot, state and console. Presence is not liveness: the map
    // still holds a tab that is attached, streaming events, and answering nothing.
    const { pool, acquired } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const { deps: sessions, probes } = sessionsThatAnswer(first.sessionId, 'never');

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string; ready: boolean; reused?: boolean; notReadyReason?: string };

    expect(probes).toEqual([ReticleCommand.CAPABILITIES]);
    expect(second.ready).toBe(false);
    expect(second.notReadyReason).toBe(LeaseNotReadyReason.SDK_STOPPED_ANSWERING);
    // Still the lease it found. A wedged tab is reported, not silently swapped for a second context.
    expect(second.sessionId).toBe(first.sessionId);
    expect(acquired).toHaveLength(1);
  });

  it('counts any reply as alive, including one that says the command failed', async () => {
    // The probe asks whether the SDK answers AT ALL, not what it says. An SDK too old to know the
    // command replies `unknown command '...'` — which is an answer, and so is proof.
    const { pool } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const { deps: sessions } = sessionsThatAnswer(first.sessionId, 'error');

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; reused?: boolean; notReadyReason?: string };

    expect(second.ready).toBe(true);
    expect(second.reused).toBe(true);
    expect(second.notReadyReason).toBeUndefined();
  });

  it('probes on the mint path too, because a registered tab is not proof that it answers (#1650)', async () => {
    // The connect wait sees only that a row is in the sessions map. A lease answered `ready: true`
    // from that row, and the next read timed out. One probe is the proof that the next call works.
    const { pool } = fakePool();
    const { deps: sessions, probes } = sessionsThatAnswer('any', 'ok');

    await tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool, sessions } as unknown as ToolDeps, {
      url: 'http://localhost:3000/',
    });

    expect(probes).toEqual([ReticleCommand.CAPABILITIES]);
  });

  describe('a refused dial (#1842)', () => {
    const cause = 'the pairing token does not match';
    const acquire = async (
      closure: { at: number; reason: string } | undefined,
      connectedSinceLastClosure = false,
    ) => {
      const { pool } = fakePool();
      const sessions = {
        get: () => undefined,
        all: () => [],
        lastClosure: () => closure,
        connectedSinceLastClosure: () => connectedSinceLastClosure,
      };
      return (await tool(ReticleTool.LEASE_ACQUIRE)(
        { ...baseDeps, pool, sessions } as unknown as ToolDeps,
        { url: 'http://localhost:3000/', timeout_ms: 0 },
      )) as { ready: boolean; notReadyReason?: string; hint?: string };
    };

    it('is named, and the hint carries the cause', async () => {
      const result = await acquire({ at: fakeTime + 60_000, reason: cause });

      expect(result.ready).toBe(false);
      expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_DIAL_REFUSED);
      expect(result.hint).toContain(cause);
    }, 20_000);

    it('is not named for a refusal from before this call', async () => {
      const result = await acquire({ at: 1, reason: cause });

      expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_NEVER_DIALLED);
      expect(result.hint).not.toContain(cause);
    }, 20_000);

    it('is not named when a page connected after the refusal', async () => {
      const result = await acquire({ at: fakeTime + 60_000, reason: cause }, true);

      expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_NEVER_DIALLED);
    }, 20_000);
  });

  it('names the other reason when no SDK ever dialled in', async () => {
    // The two `ready: false` situations are opposite, and they used to share a bare `false`: check
    // the install, versus recover a tab that is wedged.
    const { pool } = fakePool();
    // `lastClosure` is present because the not-connected hint reads it on this branch — the stub is
    // matching the registry's real shape, not widening the code under test.
    const sessions = { get: () => undefined, all: () => [], lastClosure: () => undefined };

    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; notReadyReason?: string };

    expect(result.ready).toBe(false);
    expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_NEVER_DIALLED);
    // A generous per-test budget, not a duration assertion: this is the ONLY case that pays the
    // real readiness wait, because proving "no SDK ever dialled in" means letting it run out.
  }, 20_000);

  it('does not report a freshly minted lease ready while its tab is hidden (#1351)', async () => {
    // A hidden tab throttles timers and rAF: the SDK dialled in, yet nothing on the page can be
    // verified. Neither existing reason fits — the install is fine and the tab is answering.
    const { pool } = fakePool();
    const hiddenTab = {
      info: () => ({ hidden: true }),
      command: () => Promise.resolve({ ok: true }),
    };
    const sessions = { get: () => hiddenTab, all: () => [] };

    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; notReadyReason?: string };

    expect(result.ready).toBe(false);
    expect(result.notReadyReason).toBe(LeaseNotReadyReason.TAB_HIDDEN);
  });

  it('does not report a reused lease ready while its tab is hidden', async () => {
    const { pool } = fakePool();
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { sessionId: string };
    const hiddenTab = {
      info: () => ({ hidden: true }),
      command: () => Promise.resolve({ ok: true }),
    };
    const sessions = {
      get: (i: string) => (i === first.sessionId ? hiddenTab : undefined),
      all: () => [],
    };

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; reused?: boolean; notReadyReason?: string };

    expect(second.reused).toBe(true);
    expect(second.ready).toBe(false);
    expect(second.notReadyReason).toBe(LeaseNotReadyReason.TAB_HIDDEN);
  });

  it('treats a session it cannot probe as alive, rather than failing a working lease', async () => {
    // Fail OPEN. A registry entry with no `command` is a shape this code did not put there, and
    // turning a lease that works into a refusal over a probe that could not run would be a worse
    // failure than the one being fixed.
    const { pool, acquired } = fakePool();
    await tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, { url: 'http://localhost:3000/' });

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; reused?: boolean; notReadyReason?: string };

    expect(second.ready).toBe(true);
    expect(second.reused).toBe(true);
    expect(second.notReadyReason).toBeUndefined();
    expect(acquired).toHaveLength(1);
  });

  it('returns expiresInMs so the agent knows when the lease will die', async () => {
    const { pool } = fakePool();
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      { url: 'http://localhost:3000/' },
    )) as { expiresInMs: number };
    expect(result.expiresInMs).toBe(300_000);
  });

  it('carries versionSkew on a ready lease whose tab is skewed (#688)', async () => {
    const SKEW = 'version skew: the page is 2.2.1; this daemon is 2.4.1. run reticle update';
    const { pool } = fakePool();
    const sessions = {
      get: () => ({ id: 'live', versionSkew: SKEW }),
      all: () => [],
    };
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { sessions, pool, now: () => Date.now() } as unknown as ToolDeps,
      { url: 'http://localhost:3000/' },
    )) as { ready: boolean; versionSkew?: string };
    expect(result.ready).toBe(true);
    expect(result.versionSkew).toBe(SKEW);
  });

  it('throws a clear error when no pool is available', async () => {
    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(baseDeps, { url: 'http://localhost:3000/' }),
    ).rejects.toThrow(/pool unavailable/i);
  });

  it('requires a url when no dev server runs in the project', async () => {
    const { pool } = fakePool();
    await expect(tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, {})).rejects.toThrow(/url/);
    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(
        { ...baseDeps, pool, projectAppUrl: () => Promise.resolve(undefined) },
        {},
      ),
    ).rejects.toThrow(/url/);
  });

  // An agent that leased with no url was refused, guessed a port, and started a second dev server.
  it('leases the dev server that runs in the project folder when the url is omitted', async () => {
    const { pool, acquired } = fakePool();
    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, projectAppUrl: () => Promise.resolve('http://localhost:5173') },
      {},
    )) as { sessionId: string };
    expect(result.sessionId).toBeDefined();
    expect(acquired.map((a) => new URL(a.url).origin)).toEqual(['http://localhost:5173']);
  });
});

describe('reticle_lease_release', () => {
  it('releases by sessionId and reports the new leased count', async () => {
    const { pool } = fakePool();
    await tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, { url: 'http://localhost:3000/' });
    const acq = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool },
      {
        url: 'http://localhost:3001/',
      },
    )) as { sessionId: string };
    expect(pool.activeCount()).toBe(2);

    const result = (await tool(ReticleTool.LEASE_RELEASE)(
      { ...baseDeps, pool },
      {
        sessionId: acq.sessionId,
      },
    )) as { released: boolean; leased: number };

    expect(result.released).toBe(true);
    expect(result.leased).toBe(1);
  });

  // A release after the lease aged out was refused as "did not match the tool's schema". The call
  // was right: the lease was closed already. Say so, and do not throw.
  it('answers an expired lease as closed already, not as a wrong call', async () => {
    const { pool } = fakePool();
    const aged = Object.assign(pool, { wasReapedLease: (id: string) => 'lease-aged' === id });
    const result = (await tool(ReticleTool.LEASE_RELEASE)(
      { ...baseDeps, pool: aged },
      { sessionId: 'lease-aged' },
    )) as { released: boolean; note?: string };
    expect(result.released).toBe(false);
    expect(result.note).toMatch(/expired/);
  });

  it('refuses an id that holds no lease, instead of answering released: true', async () => {
    const { pool, released } = fakePool();
    await tool(ReticleTool.LEASE_ACQUIRE)({ ...baseDeps, pool }, { url: 'http://localhost:3000/' });
    await expect(
      tool(ReticleTool.LEASE_RELEASE)({ ...baseDeps, pool }, { sessionId: 'lease-never' }),
    ).rejects.toThrow(/no lease 'lease-never'.*nothing was released/i);
    const refusal = await tool(ReticleTool.LEASE_RELEASE)(
      { ...baseDeps, pool },
      { sessionId: 'lease-never' },
    ).catch((e: unknown) => (e instanceof Error ? e.message : ''));
    // Our own refusal about the caller's argument, never "may be a defect in Reticle".
    expect(recoveryFor(String(refusal))).toMatch(/did not match the tool's schema/);
    expect(released).toEqual([]);
    expect(pool.activeCount()).toBe(1);
  });

  it('throws when no pool is available', async () => {
    await expect(
      tool(ReticleTool.LEASE_RELEASE)(baseDeps, { sessionId: 'lease-x' }),
    ).rejects.toThrow(/pool unavailable/i);
  });
});

describe('telling the human that the agent went somewhere invisible', () => {
  /**
   * Sessions stub with a watcher tab and a leased one, recording every narration posted.
   *
   * The selector is unit-tested next door; what is proved HERE is the wiring — that acquire and
   * release actually reach `pushNarration`. The reported bug was fifteen invisible tool calls, and a
   * correct selector nobody called would reproduce it exactly.
   */
  function depsWithWatcher(leasedIds: string[]): {
    deps: ToolDeps;
    narrations: { id: string; text: string }[];
  } {
    const narrations: { id: string; text: string }[] = [];
    const make = (id: string, projectId: string): unknown => ({
      id,
      projectId,
      pushNarration: (text: string) => narrations.push({ id, text }),
    });
    const watcher = make('s-human', 'acme');
    const leased = make('lease-1', 'acme');
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: {
        all: () => [watcher, leased],
        get: (id: string) => ('s-human' === id ? watcher : leased),
      },
      pool: {
        ...pool,
        leasedSessionIds: () => leasedIds,
        leaseUrl: (id: string) => (leasedIds.includes(id) ? 'http://localhost:3000/' : undefined),
      },
    } as unknown as ToolDeps;
    return { deps, narrations };
  }

  it("narrates into the human's tab on acquire, and not into the leased one", async () => {
    const { deps, narrations } = depsWithWatcher(['lease-1']);
    await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      projectId: 'acme',
    });
    expect(narrations.map((n) => n.id)).toEqual(['s-human']);
    expect(narrations[0]?.text).toContain('will not appear in this tab');
  });

  it('tells the tab it is live again once the LAST lease is released', async () => {
    const { deps, narrations } = depsWithWatcher(['lease-1']);
    await tool(ReticleTool.LEASE_RELEASE)(deps, { sessionId: 'lease-1' });
    expect(narrations.map((n) => n.text).join()).toContain('live again');
  });

  it('a narration that throws cannot fail the lease', async () => {
    // A courtesy to a person must never turn a working lease into a reported failure.
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: {
        all: () => [{ id: 's-human', projectId: 'acme' }],
        get: () => ({
          id: 's-human',
          pushNarration: () => {
            throw new Error('socket gone');
          },
        }),
      },
      pool,
    } as unknown as ToolDeps;
    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
    })) as Record<string, unknown>;
    expect(out['sessionId']).toBeDefined();
  });
});

describe('prioritising a tab that is already open', () => {
  it('names the live non-leased tab so the agent can switch to the one a human can see', async () => {
    // Informing after the fact is not prioritising. The agent is told AT THE POINT OF CHOICE that a
    // visible tab already exists, because that is the only moment the choice is still open.
    const narrations: string[] = [];
    const watcher = {
      id: 's-human',
      projectId: 'acme',
      // Same origin as the lease below: steering is scoped to the app being leased, so a fake
      // without a url is a tab belonging to no app and is correctly not recommended.
      url: 'http://localhost:3000/',
      pushNarration: (t: string) => narrations.push(t),
    };
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: { all: () => [watcher], get: () => watcher },
      pool,
    } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      projectId: 'acme',
    })) as Record<string, unknown>;

    const prefer = out['preferExisting'] as { sessionId: string; note: string } | undefined;
    expect(prefer?.sessionId).toBe('s-human');
    expect(prefer?.note).toContain('release this lease');
  });

  it('stays silent when no tab was open — a lease is simply correct then', async () => {
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: { all: () => [], get: () => ({ id: 'live' }) },
      pool,
    } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      projectId: 'acme',
    })) as Record<string, unknown>;

    expect('preferExisting' in out).toBe(false);
  });

  it('does NOT name a tab from a different app when no projectId was passed', async () => {
    // `projectId` is an OPTIONAL argument, and an agent acquiring a lease has no reason to pass it —
    // every other test here does, which is why this was green while the tool was naming the wrong
    // app. Without it the watcher filter admits EVERY non-leased session and `[0]` is whatever the
    // map yields first. Measured against a real daemon: leasing http://localhost:4312/ answered
    // `preferExisting` with a Phanpy tab on :5173, a different app and a different project — and the
    // note tells the agent to release the lease and drive THAT instead. An agent that complies
    // verifies the wrong application and reports a verdict about it.
    const other = {
      id: 's-other-app',
      projectId: 'phanpy',
      url: 'http://localhost:5173/',
      pushNarration: () => undefined,
    };
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: { all: () => [other], get: () => other },
      pool,
    } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:4312/',
    })) as Record<string, unknown>;

    expect('preferExisting' in out).toBe(false);
  });

  it('names a tab on the SAME origin even when no projectId was passed', async () => {
    // The origin is what the lease actually knows. Steering must still work without the argument,
    // or the fix above would simply delete the feature for every caller that omits it.
    const same = {
      id: 's-same-app',
      projectId: 'bench',
      url: 'http://localhost:4312/checkout',
      pushNarration: () => undefined,
    };
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: { all: () => [same], get: () => same },
      pool,
    } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:4312/',
    })) as Record<string, unknown>;

    expect((out['preferExisting'] as { sessionId: string } | undefined)?.sessionId).toBe(
      's-same-app',
    );
  });

  // A tab last heard from 105s earlier was named as the one to drive instead of the lease — a frozen
  // page that answers nothing, which is exactly when a lease is the right call.
  it('does not name a tab the SDK has gone silent in', async () => {
    const { SESSION_HEALTH } = await import('@reticlehq/core');
    const frozen = {
      id: 's-frozen',
      projectId: 'bench',
      url: 'http://localhost:4312/',
      lastSeenMs: () => SESSION_HEALTH.STALE_THRESHOLD_MS + 1,
      pushNarration: () => undefined,
    };
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: { all: () => [frozen], get: () => frozen },
      pool,
    } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:4312/',
    })) as Record<string, unknown>;

    expect('preferExisting' in out).toBe(false);
  });

  it('never REFUSES the lease — isolation is a legitimate need', async () => {
    // The fix must not break agents that genuinely want a clean context. It steers; it does not veto.
    const watcher = { id: 's-human', projectId: 'acme', pushNarration: () => undefined };
    const { pool } = fakePool();
    const deps = {
      now: () => Date.now(),
      sessions: { all: () => [watcher], get: () => watcher },
      pool,
    } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      projectId: 'acme',
    })) as Record<string, unknown>;

    expect(out['sessionId']).toBeDefined();
    expect(out['url']).toBe('http://localhost:3000/');
  });
});

/**
 * A desktop shell injects bindings its views call on mount (`window.go`, `window.runtime`, an
 * Electron preload object). A leased tab has none of them, so such a view throws before it can be
 * verified. `initScript` is the stub: installed before any page script runs, for this lease only.
 */
describe('reticle_lease with an initScript stub', () => {
  const STUB = 'window.go = { main: { App: { ListBooks: async () => [] } } };';

  it('describes initScript once, on the argument, not again on the tool description', () => {
    // Two copies of the same paragraph cost tokens on EVERY tool listing, so the argument is the
    // one place that says what the option is for — that is where a caller reads it.
    const definition = LEASE_TOOLS.find((entry) => entry.name === ReticleTool.LEASE_ACQUIRE);

    expect(definition?.inputSchema['initScript']?.description).toMatch(/test double/i);
    expect(definition?.inputSchema['initScript']?.description).toMatch(/Wails/);
    expect(definition?.description).not.toMatch(/test double/i);
    expect(definition?.description).not.toMatch(/initScript/);
  });

  it('propagates initScript to pool.acquire and reports the stub on the result', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/books',
      initScript: STUB,
    })) as Record<string, unknown>;

    expect(acquired).toHaveLength(1);
    expect(acquired[0]?.initScript).toBe(STUB);
    expect(String(out['hostStub'])).toMatch(/stub/i);
  });

  it('opens the lease with the media and the width it was asked for, before the first paint', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      emulate: { reducedMotion: 'reduce', colorScheme: 'dark', width: 390 },
    });

    expect(acquired[0]?.emulate).toEqual({
      reducedMotion: 'reduce',
      colorScheme: 'dark',
      viewport: { width: 390, height: 900 },
    });
  });

  it('refuses an emulation value it does not know, rather than opening a lease without it', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:3000/',
        emulate: { colorScheme: 'sepia' },
      }),
    ).rejects.toThrow(/colorScheme/);
    expect(acquired).toHaveLength(0);
  });

  it('sends no initScript when none was asked for, so an untouched lease injects nothing', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
    })) as Record<string, unknown>;

    expect(acquired[0]?.initScript).toBeUndefined();
    expect('hostStub' in out).toBe(false);
  });

  it('releases a held lease when a stub is asked for: a loaded page cannot take an init script', async () => {
    const { pool, acquired, released } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
    })) as { sessionId: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/books',
      initScript: STUB,
    })) as { sessionId: string; reused?: boolean };

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
    expect(released).toEqual([first.sessionId]);
    expect(acquired).toHaveLength(2);
    expect(acquired[1]?.initScript).toBe(STUB);
  });

  it('reuses the held lease when the same stub is asked for again, so the tab and its state survive', async () => {
    const { pool, acquired, released } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      initScript: STUB,
    })) as { sessionId: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/books',
      initScript: STUB,
    })) as { sessionId: string; reused?: boolean; hostStub?: string };

    expect(second.sessionId).toBe(first.sessionId);
    expect(second.reused).toBe(true);
    expect(released).toEqual([]);
    expect(acquired).toHaveLength(1);
    expect(String(second.hostStub)).toMatch(/stub/i);
  });

  it('replaces the held lease when a DIFFERENT stub is asked for: a loaded page cannot take a new one', async () => {
    const { pool, acquired, released } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;
    const otherStub = 'window.runtime = { invoke: async () => [] };';

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      initScript: STUB,
    })) as { sessionId: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/books',
      initScript: otherStub,
    })) as { sessionId: string; reused?: boolean; hostStub?: string };

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).toBeUndefined();
    expect(released).toEqual([first.sessionId]);
    expect(acquired).toHaveLength(2);
    expect(acquired[1]?.initScript).toBe(otherStub);
    expect(String(second.hostStub)).toMatch(/stub/i);
  });

  it('reuses a held lease when no initScript is asked for, and still reports that it runs a stub', async () => {
    // The stub belongs to the LEASE, not to the call that opened it. A later acquire that omits
    // initScript must not mint a second tab, and must say the tab it hands back runs a stub.
    const { pool, acquired, released } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      initScript: STUB,
    })) as { sessionId: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/books',
    })) as { sessionId: string; reused?: boolean; hostStub?: string };

    expect(second.sessionId).toBe(first.sessionId);
    expect(second.reused).toBe(true);
    expect(released).toEqual([]);
    expect(acquired).toHaveLength(1);
    expect(String(second.hostStub)).toMatch(/stub/i);
  });
});

describe('reticle_lease on a page whose CSP the lease widened (#2016)', () => {
  const DAEMON = 'ws://localhost:14466';
  function widenedPool(widened: string | undefined): BrowserPool {
    const { pool } = fakePool();
    Object.assign(pool, { cspWidenedFor: () => widened });
    return pool;
  }

  it('says cspWidenedFor on a new lease and on a reused one', async () => {
    const deps = { ...baseDeps, pool: widenedPool(DAEMON) } as unknown as ToolDeps;

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'https://nextjs.org/',
    })) as { cspWidenedFor?: string };
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'https://nextjs.org/docs',
    })) as { cspWidenedFor?: string; reused?: boolean };

    expect(first.cspWidenedFor).toBe(DAEMON);
    expect(second.reused).toBe(true);
    expect(second.cspWidenedFor).toBe(DAEMON);
  });

  it('says nothing when no page CSP was changed', async () => {
    const deps = { ...baseDeps, pool: widenedPool(undefined) } as unknown as ToolDeps;

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'https://example.com/',
    })) as Record<string, unknown>;

    expect('cspWidenedFor' in out).toBe(false);
  });

  it('describes cspWidenedFor in the output schema', () => {
    const definition = LEASE_TOOLS.find((entry) => entry.name === ReticleTool.LEASE_ACQUIRE);
    expect(definition?.outputSchema?.['cspWidenedFor']).toBeDefined();
  });
});

describe('reticle_lease with seedStorage', () => {
  it('describes the accepted seedStorage keys and an example', () => {
    const definition = LEASE_TOOLS.find((entry) => entry.name === ReticleTool.LEASE_ACQUIRE);

    expect(definition?.inputSchema['seedStorage']?.description).toContain(
      'local, session and cookies',
    );
    expect(definition?.inputSchema['seedStorage']?.description).toContain(
      'seedStorage: { local: { token: "..." } }',
    );
  });

  it('propagates seedStorage to pool.acquire and never echoes seeded values in the tool result', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;
    const seedStorage = {
      local: { auth_token: 'secret-auth-token-12345' },
      session: { user_session: 'secret-session-abcde' },
      cookies: { session: 'secret-cookie-xyz99' },
    };

    const out = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/app',
      seedStorage,
    })) as Record<string, unknown>;

    // seedStorage reached pool.acquire intact
    expect(acquired).toHaveLength(1);
    expect(acquired[0]?.seedStorage).toEqual(seedStorage);

    // Tool output must NEVER echo the seeded values or the seedStorage object
    expect('seedStorage' in out).toBe(false);
    expect(JSON.stringify(out)).not.toContain('secret-auth-token-12345');
    expect(JSON.stringify(out)).not.toContain('secret-session-abcde');
    expect(JSON.stringify(out)).not.toContain('secret-cookie-xyz99');
    expect(out['ready']).toBe(true);
    expect(out['sessionId']).toBeDefined();
  });

  it('rejects malformed seedStorage without echoing raw values in the error', async () => {
    const { pool } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:3000/',
        seedStorage: { local: 12345 as unknown as Record<string, string> },
      }),
    ).rejects.toThrow(
      /seedStorage is invalid: local: Invalid input: expected record, received number/,
    );
  });

  it('rejects an unrecognised seedStorage key instead of silently stripping it (#1142)', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    try {
      await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:3000/',
        seedStorage: { localStorage: { a: '1' } },
      });
      expect.unreachable('should have thrown');
    } catch (err: unknown) {
      const msg = (err as Error).message;
      // Names the offending key, not just the accepted shape.
      expect(msg).toContain('localStorage');
      expect(msg).toMatch(/seedStorage is invalid:.*\blocal\b/);
    }
    // Never silently reaches pool.acquire seeding nothing.
    expect(acquired).toHaveLength(0);
  });

  it('rejects a Playwright storageState shape passed as seedStorage (#1142)', async () => {
    const { pool, acquired } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    try {
      await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:3000/',
        seedStorage: { origins: [] },
      });
      expect.unreachable('should have thrown');
    } catch (err: unknown) {
      const msg = (err as Error).message;
      // Names the offending key and points at the Playwright hint...
      expect(msg).toContain('origins');
      expect(msg).toMatch(/storageState\(\)/);
      // ...worded as a statement, never as "Expected a Playwright...".
      expect(msg).not.toMatch(/Expected a Playwright/);
    }
    expect(acquired).toHaveLength(0);
  });

  it('releases an existing lease on the origin and mints fresh when seedStorage is provided', async () => {
    const { pool, released } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    // First acquire without seedStorage
    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
    })) as Record<string, unknown>;
    const firstId = first['sessionId'] as string;

    // Second acquire with seedStorage on same origin must NOT reuse firstId; it must release firstId
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      seedStorage: { local: { token: 'new-token' } },
    })) as Record<string, unknown>;
    const secondId = second['sessionId'] as string;

    expect(secondId).not.toBe(firstId);
    expect(released).toContain(firstId);
    expect(second['reused']).toBeUndefined();
  });

  it('acquireLeasedSession propagates seedStorage to pool.acquire', async () => {
    const { pool, acquired } = fakePool();
    const sessions = { get: () => ({ id: 'live' }), all: () => [] };
    const seedStorage = { local: { token: 'auth-jwt' } };

    await acquireLeasedSession(
      pool,
      sessions,
      'http://localhost:3000/test',
      undefined,
      seedStorage,
    );

    expect(acquired).toHaveLength(1);
    expect(acquired[0]?.seedStorage).toEqual(seedStorage);
  });

  it('preserves explicit empty seedStorage ({}) semantics by releasing existing lease', async () => {
    const { pool, released } = fakePool();
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
    })) as Record<string, unknown>;
    const firstId = first['sessionId'] as string;

    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      seedStorage: {},
    })) as Record<string, unknown>;
    const secondId = second['sessionId'] as string;

    expect(secondId).not.toBe(firstId);
    expect(released).toContain(firstId);
  });

  it('re-throws sanitized Storage seeding failed error without masking as could not open', async () => {
    const { pool } = fakePool();
    pool.acquire = () =>
      Promise.reject(
        new Error('Storage seeding failed: localStorage write failed: QuotaExceededError'),
      );
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:3000/',
        seedStorage: { local: { token: 'val' } },
      }),
    ).rejects.toThrow('Storage seeding failed: localStorage write failed: QuotaExceededError');
  });

  it('serializes concurrent seeded acquisitions on the same origin and cleans up lock', async () => {
    const { pool, acquired } = fakePool();
    const trace: string[] = [];
    const origin = 'http://localhost:3000';
    const originalAcquire = pool.acquire.bind(pool);
    pool.acquire = async (url, opts) => {
      const tag = url.includes('app1') ? 'req1' : 'req2';
      trace.push(`${tag}:acquire-start`);
      // Hold the lock for a moment to ensure concurrency contention
      await new Promise((r) => setTimeout(r, 20));
      const res = await originalAcquire(url, opts);
      trace.push(`${tag}:acquire-end`);
      return res;
    };
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    expect(hasOriginLock(origin)).toBe(false);

    // Launch two concurrent seeded acquire calls for the same origin
    const p1 = tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: `${origin}/app1`,
      seedStorage: { local: { k: '1' } },
    });
    const p2 = tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: `${origin}/app2`,
      seedStorage: { local: { k: '2' } },
    });

    // While in flight, the origin lock must be held
    expect(hasOriginLock(origin)).toBe(true);

    const [res1, res2] = await Promise.all([p1, p2]);

    expect(acquired).toHaveLength(2);
    expect(res1).toBeDefined();
    expect(res2).toBeDefined();

    // Critical assertion: req1 must have finished acquiring before req2 began acquiring!
    expect(trace).toEqual([
      'req1:acquire-start',
      'req1:acquire-end',
      'req2:acquire-start',
      'req2:acquire-end',
    ]);

    // After completion, the origin lock must be completely cleaned up
    expect(hasOriginLock(origin)).toBe(false);
  });

  it('cleans up origin lock and allows subsequent acquires when an acquire fails', async () => {
    const { pool } = fakePool();
    const origin = 'http://localhost:3000';
    let failFirst = true;
    const originalAcquire = pool.acquire.bind(pool);
    pool.acquire = async (url, opts) => {
      if (failFirst) {
        failFirst = false;
        throw new Error('Storage seeding failed: test failure');
      }
      return originalAcquire(url, opts);
    };
    const deps = { ...baseDeps, pool } as unknown as ToolDeps;

    // First acquire fails
    await expect(
      tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: `${origin}/app`,
        seedStorage: { local: { token: 'fail' } },
      }),
    ).rejects.toThrow('Storage seeding failed: test failure');

    // Lock must be cleaned up despite the failure
    expect(hasOriginLock(origin)).toBe(false);

    // Second acquire on the same origin succeeds without being blocked or deadlocked
    const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: `${origin}/app`,
      seedStorage: { local: { token: 'success' } },
    })) as Record<string, unknown>;

    expect(second['sessionId']).toBeDefined();
    expect(hasOriginLock(origin)).toBe(false);
  });

  describe('credential redaction & seed precondition semantics', () => {
    it('scrubSeedFromError redacts raw secret values and known secret patterns', () => {
      const jwt =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
      const customSecret = 'SUPER_SECRET_COOKIE_VAL_123';
      const seed = {
        cookies: { session: customSecret },
        local: { token: 'LOCAL_TOKEN_999' },
      };

      const errorMsg = `Error: failed to write cookie ${customSecret} with payload ${jwt} and local LOCAL_TOKEN_999`;
      const scrubbed = scrubSeedFromError(errorMsg, seed);

      expect(scrubbed).not.toContain(customSecret);
      expect(scrubbed).not.toContain(jwt);
      expect(scrubbed).not.toContain('LOCAL_TOKEN_999');
      expect(scrubbed).toContain('[REDACTED]');
    });

    it('reticle_lease acquire scrubs secret values when cookie injection fails', async () => {
      const secretToken = 'SECRET_TEST_TOKEN_AB12';
      const { pool } = fakePool();
      pool.acquire = () =>
        Promise.reject(
          new Error(
            `Storage seeding failed: cookie injection failed (invalid cookie: ${secretToken})`,
          ),
        );
      const deps = { ...baseDeps, pool } as unknown as ToolDeps;

      try {
        await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
          url: 'http://localhost:3000/',
          seedStorage: { cookies: { auth: secretToken } },
        });
        expect.unreachable('should have thrown');
      } catch (err: unknown) {
        const msg = (err as Error).message;
        expect(msg).toContain('Storage seeding failed');
        expect(msg).not.toContain(secretToken);
        expect(msg).toContain('[REDACTED]');
      }
    });

    it('evaluateSeedPrecondition detects 401/403 status codes', () => {
      const failure401 = evaluateSeedPrecondition(
        'http://localhost:3000/dashboard',
        'http://localhost:3000/dashboard',
        { cookies: { token: 't' } },
        401,
      );
      expect(failure401).toContain('HTTP 401');

      const failure403 = evaluateSeedPrecondition(
        'http://localhost:3000/dashboard',
        'http://localhost:3000/dashboard',
        { cookies: { token: 't' } },
        403,
      );
      expect(failure403).toContain('HTTP 403');
    });

    it('evaluateSeedPrecondition detects cross-origin redirects when storage was seeded', () => {
      const failure = evaluateSeedPrecondition(
        'http://localhost:3000/app',
        'https://auth.external.com/login',
        { local: { key: 'val' } },
        200,
      );
      expect(failure).toContain('cross-origin redirect');
      expect(failure).toContain('skipped origin-scoped storage injection');
    });

    it('evaluateSeedPrecondition detects redirect to login endpoint when requested URL was not login', () => {
      const failure = evaluateSeedPrecondition(
        'http://localhost:3000/dashboard',
        'http://localhost:3000/login',
        { cookies: { auth: 'session' } },
        200,
      );
      expect(failure).toContain('redirected from /dashboard to login page (/login)');
    });

    it('evaluateSeedPrecondition accepts normal application redirects (e.g. / -> /dashboard)', () => {
      const ok = evaluateSeedPrecondition(
        'http://localhost:3000/',
        'http://localhost:3000/dashboard',
        { cookies: { auth: 'session' } },
        200,
      );
      expect(ok).toBeUndefined();
    });

    it('sets precondition failure on session and propagates to assertVerdict as UNKNOWN / INCONCLUSIVE', async () => {
      let preconditionFailure: string | undefined;
      const fakeSession = {
        id: 'lease-test-1',
        url: 'http://localhost:3000/login', // redirected to login!
        setPreconditionFailure: (reason: string) => {
          preconditionFailure = reason;
        },
        preconditionFailure: () => preconditionFailure,
        blindSpots: () => ({}),
        queryEvents: () => Promise.resolve([]),
        lostSince: () => false,
        lastAct: {
          cursor: () => 0,
          source: () => undefined,
          actionStarts: () => undefined,
          actionActs: () => undefined,
        },
        hasCapabilities: true,
        command: () =>
          Promise.resolve({ ok: true, result: { matched: false, count: 0, elements: [] } }),
        eventsSince: () => [],
        onEvent: () => () => {},
        elapsed: () => 100,
      };

      const { pool } = fakePool();
      const deps = {
        now: () => Date.now(),
        sessions: {
          get: () => fakeSession,
        },
        pool,
      } as unknown as ToolDeps;

      // Acquire with seedStorage requested for /dashboard
      const acquireResult = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:3000/dashboard',
        seedStorage: { cookies: { auth: 'cookie-val' } },
      })) as { sessionId: string };

      expect(acquireResult.sessionId).toBeDefined();
      expect(fakeSession.preconditionFailure()).toContain(
        'redirected from /dashboard to login page (/login)',
      );

      // Evaluate an assertion on this session that fails
      const predicate: Predicate = { kind: 'element', query: { text: 'Dashboard Welcome' } };
      const evalRes = await evaluatePredicate(
        fakeSession as unknown as PredicateSession,
        predicate,
      );
      expect(evalRes.pass).toBe(false);
      expect(evalRes.inconclusive).toContain('seeded authentication precondition not established');

      const verdict = await assertVerdict(
        fakeSession as unknown as Session,
        predicate,
        evalRes.pass,
        evalRes.evidence,
        0,
        evalRes.inconclusive,
      );

      expect(verdict.decision['verified']).toBe(Verified.UNKNOWN);
      expect(verdict.decision['verifiedReason']).toBe(VerifiedReason.INCONCLUSIVE);
      expect(verdict.decision['because']).toContain(
        'seeded authentication precondition not established',
      );
    });

    it('genuine workflow failure on authenticated session produces normal FAIL (NO / ASSERTION_FAILED)', async () => {
      const fakeSession = {
        id: 'lease-test-2',
        url: 'http://localhost:3000/dashboard', // stays on dashboard!
        setPreconditionFailure: () => {},
        preconditionFailure: () => undefined, // Precondition succeeded
        blindSpots: () => ({}),
        queryEvents: () => Promise.resolve([]),
        lostSince: () => false,
        lastAct: {
          cursor: () => 0,
          source: () => undefined,
          actionStarts: () => undefined,
          actionActs: () => undefined,
        },
        hasCapabilities: true,
        command: () =>
          Promise.resolve({ ok: true, result: { matched: false, count: 0, elements: [] } }),
        eventsSince: () => [],
        onEvent: () => () => {},
        elapsed: () => 100,
      };

      const predicate: Predicate = { kind: 'element', query: { text: 'Missing Button' } };
      const evalRes = await evaluatePredicate(
        fakeSession as unknown as PredicateSession,
        predicate,
      );
      expect(evalRes.pass).toBe(false);
      expect(evalRes.inconclusive).toBeUndefined();

      const verdict = await assertVerdict(
        fakeSession as unknown as Session,
        predicate,
        evalRes.pass,
        evalRes.evidence,
        0,
        evalRes.inconclusive,
      );

      expect(verdict.decision['verified']).toBe(Verified.NO);
      expect(verdict.decision['verifiedReason']).toBe(VerifiedReason.ASSERTION_FAILED);
      expect(verdict.decision['because']).toBe('the declared consequence did not hold');
    });
  });
});

// A verdict with no `init`. A page whose app never connected is handed the zero-install reader
// and waited on once more; an app that connected itself is never touched.
describe('connectOrInject — the lease supplies an SDK only when the page never dialled in', () => {
  const instant = (): Promise<void> => Promise.resolve();
  const wait = (isConnected: () => boolean): Promise<boolean> =>
    waitForLeasedSession(isConnected, instant, 2, 0);

  it('leaves a page that connected on its own alone', async () => {
    let injected = false;
    const lease = { injectReader: () => ((injected = true), Promise.resolve(true)) };
    expect(await connectOrInject(lease, () => true, wait)).toEqual({
      ready: true,
      zeroInstall: false,
    });
    expect(injected).toBe(false);
  });

  it('injects into a silent page, and reports the session it produced as zero-install', async () => {
    let connected = false;
    const lease = { injectReader: () => ((connected = true), Promise.resolve(true)) };
    expect(await connectOrInject(lease, () => connected, wait)).toEqual({
      ready: true,
      zeroInstall: true,
    });
  });

  it('stays not-ready when there was no reader to give', async () => {
    const lease = { injectReader: () => Promise.resolve(false) };
    expect(await connectOrInject(lease, () => false, wait)).toEqual({
      ready: false,
      zeroInstall: false,
    });
  });

  // #1701: an error from the reader reached the agent as a raw Playwright error. Now it is a named
  // reason with a short cause, and the lease is released, because nothing can connect to that tab.
  it('names a reader that failed on a closed tab, and releases the lease', async () => {
    let released = false;
    const lease = {
      injectReader: () =>
        Promise.reject(
          new Error(
            'page.addInitScript: Target page, context or browser has been closed\nCall log:\n  - waiting',
          ),
        ),
      release: () => ((released = true), Promise.resolve()),
    };
    expect(await connectOrInject(lease, () => false, wait)).toEqual({
      ready: false,
      zeroInstall: false,
      readerFailure: {
        reason: LeaseNotReadyReason.READER_FAILED,
        cause: 'page.addInitScript: Target page, context or browser has been closed',
      },
    });
    expect(released).toBe(true);
  });

  it('names a page that is not an HTML document, and releases the lease', async () => {
    let released = false;
    const lease = {
      injectReader: () => Promise.reject(new NotHtmlDocumentError()),
      release: () => ((released = true), Promise.resolve()),
    };
    expect(await connectOrInject(lease, () => false, wait)).toEqual({
      ready: false,
      zeroInstall: false,
      readerFailure: {
        reason: LeaseNotReadyReason.NOT_HTML_DOCUMENT,
        cause: new NotHtmlDocumentError().message,
      },
    });
    expect(released).toBe(true);
  });

  // #1555: a slow first dev compile holds the document past the fixed window, and the app's SDK
  // dials in a moment later. A clock the waits advance stands in for the real 100 ms polls.
  const clockedWait = (clock: { now: number }) => (isConnected: () => boolean) =>
    waitForLeasedSession(
      isConnected,
      (ms) => {
        clock.now += ms;
        return Promise.resolve();
      },
      100,
      100,
    );

  it('keeps waiting while the page is still loading, so an app that connects at 20.5 s is ready', async () => {
    const clock = { now: 0 };
    const connectsAt = 20_500;
    const lease = {
      injectReader: () => Promise.resolve(false),
      isLoading: () => Promise.resolve(clock.now < connectsAt),
    };
    expect(await connectOrInject(lease, () => clock.now >= connectsAt, clockedWait(clock))).toEqual(
      { ready: true, zeroInstall: false },
    );
  });

  it('still waits after an injected reader when the page has not finished loading', async () => {
    const clock = { now: 0 };
    const connectsAt = 20_500;
    const lease = {
      injectReader: () => Promise.resolve(true),
      isLoading: () => Promise.resolve(clock.now < connectsAt),
    };
    expect(await connectOrInject(lease, () => clock.now >= connectsAt, clockedWait(clock))).toEqual(
      { ready: true, zeroInstall: true },
    );
  });

  it('says the page is still loading instead of never dialled, and gives up within its bound', async () => {
    const clock = { now: 0 };
    const lease = {
      injectReader: () => Promise.resolve(false),
      isLoading: () => Promise.resolve(true),
    };
    expect(await connectOrInject(lease, () => false, clockedWait(clock), 3)).toEqual({
      ready: false,
      zeroInstall: false,
      stillLoading: true,
    });
    // The first readiness wait plus three loading rounds, each ~10 s.
    expect(clock.now).toBe(40_000);
  });

  it('does not wait longer for a page that finished loading', async () => {
    const clock = { now: 0 };
    const lease = {
      injectReader: () => Promise.resolve(false),
      isLoading: () => Promise.resolve(false),
    };
    expect(await connectOrInject(lease, () => false, clockedWait(clock))).toEqual({
      ready: false,
      zeroInstall: false,
    });
    expect(clock.now).toBe(10_000);
  });

  it('treats a page whose load state cannot be read as loaded', async () => {
    const clock = { now: 0 };
    const lease = {
      injectReader: () => Promise.resolve(false),
      isLoading: () => Promise.reject(new Error('page closed')),
    };
    expect(await connectOrInject(lease, () => false, clockedWait(clock))).toEqual({
      ready: false,
      zeroInstall: false,
    });
  });
});

/*
 * `reticle_lease { action: "release" }` with no sessionId was refused, though the agent held one
 * lease and nothing else could be meant. Agents sent it often: a refusal, then a second call.
 */
describe('reticle_lease release with no sessionId', () => {
  const acquire = (deps: ToolDeps, url: string) =>
    tool(ReticleTool.LEASE_ACQUIRE)(deps, { url }) as Promise<{ sessionId: string }>;

  it("releases the caller's only lease, and never another agent's", async () => {
    const { pool, released } = fakePool();
    const mine = { ...baseDeps, pool } as ToolDeps;
    const theirs = { ...baseDeps, pool, attachId: 'agent-2' } as ToolDeps;
    const own = await acquire(mine, 'http://localhost:3000/');
    await acquire(theirs, 'http://localhost:4000/');
    const result = (await tool(ReticleTool.LEASE_RELEASE)(mine, {})) as { released: boolean };
    expect(result.released).toBe(true);
    expect(released).toEqual([own.sessionId]);
  });

  it('refuses, and names them, when the caller holds more than one lease', async () => {
    const { pool, released } = fakePool();
    const mine = { ...baseDeps, pool } as ToolDeps;
    await acquire(mine, 'http://localhost:3000/');
    await acquire(mine, 'http://localhost:4000/');
    await expect(tool(ReticleTool.LEASE_RELEASE)(mine, {})).rejects.toThrow(/2 leases/);
    expect(released).toEqual([]);
  });

  /*
   * `reticle_session { action: "end" }` releases the lease of the session it ends. An agent that then
   * sends the release it was told to send got a refusal, though nothing was left to do.
   */
  it('answers released: false, and does not refuse, when the caller holds no lease', async () => {
    const { pool, released } = fakePool();
    const mine = { ...baseDeps, pool } as ToolDeps;
    const theirs = { ...baseDeps, pool, attachId: 'agent-2' } as ToolDeps;
    await acquire(theirs, 'http://localhost:4000/');
    const result = (await tool(ReticleTool.LEASE_RELEASE)(mine, {})) as {
      released: boolean;
      leased: number;
      note?: string;
    };
    expect(result.released).toBe(false);
    expect(result.leased).toBe(1);
    expect(result.note).toMatch(/holds no lease/);
    expect(released).toEqual([]);
  });
});

// #1241: a connect module that fails to import must be named on acquire, whether the lease fell
// back to zero-install or never connected.
describe('a connect module that failed to load (#1241)', () => {
  const brokenUrl = 'http://localhost:5173/src/reticle-dev.ts';
  const detail =
    'Failed to load resource: the server responded with a status of 500 (Internal Server Error)';

  it('names the failed connect module when acquire falls back to zero-install', async () => {
    let injectedId: string | undefined;
    const { pool } = fakePool();
    const baseAcquire = pool.acquire.bind(pool);
    pool.acquire = async (url, opts) => {
      const lease = await baseAcquire(url, opts);
      recordConnectFailure(lease.sessionId, connectFailureFromConsole(detail, brokenUrl));
      return {
        ...lease,
        injectReader: () => {
          injectedId = lease.sessionId;
          return Promise.resolve(true);
        },
      };
    };
    const sessions = {
      get: (id: string) =>
        id === injectedId
          ? { info: () => ({ hidden: false }), command: () => Promise.resolve({ ok: true }) }
          : undefined,
      all: () => (injectedId === undefined ? [] : [{ id: injectedId }]),
    };

    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:5173/', timeout_ms: 0 },
    )) as { sessionId: string; ready: boolean; zeroInstall?: boolean; hint?: string };
    try {
      expect(result.ready).toBe(true);
      expect(result.zeroInstall).toBe(true);
      expect(result.hint).toContain("app's Reticle connect module failed to load");
      expect(result.hint).toContain(brokenUrl);
      expect(result.hint).toContain('zero-install reader');
    } finally {
      clearConnectFailure(result.sessionId);
    }
  });

  it('reports connect_module_failed and names the URL when the lease never connects', async () => {
    const { pool } = fakePool();
    const baseAcquire = pool.acquire.bind(pool);
    pool.acquire = async (url, opts) => {
      const lease = await baseAcquire(url, opts);
      recordConnectFailure(lease.sessionId, connectFailureFromConsole(detail, brokenUrl));
      return lease;
    };
    const sessions = { get: () => undefined, all: () => [], lastClosure: () => undefined };

    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:5173/', timeout_ms: 0 },
    )) as { sessionId: string; ready: boolean; notReadyReason?: string; hint?: string };
    try {
      expect(result.ready).toBe(false);
      expect(result.notReadyReason).toBe(LeaseNotReadyReason.CONNECT_MODULE_FAILED);
      expect(result.hint).toContain("app's Reticle connect module failed to load");
      expect(result.hint).toContain(brokenUrl);
    } finally {
      clearConnectFailure(result.sessionId);
    }
  });

  it('reports connect_module_failed when a reused held lease reloads and fails again', async () => {
    const fake = fakePool();
    const baseAcquire = fake.pool.acquire.bind(fake.pool);
    fake.pool.acquire = async (url, opts) => {
      const lease = await baseAcquire(url, opts);
      recordConnectFailure(lease.sessionId, connectFailureFromConsole(detail, brokenUrl));
      return lease;
    };
    const pool = {
      ...fake.pool,
      gotoLease: () => Promise.resolve(true),
    } as unknown as BrowserPool;
    const sessions = { get: () => undefined, all: () => [], lastClosure: () => undefined };
    const deps = { ...baseDeps, pool, sessions } as unknown as ToolDeps;

    const first = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:5173/',
      timeout_ms: 0,
    })) as { sessionId: string };
    try {
      const second = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
        url: 'http://localhost:5173/',
        timeout_ms: 0,
      })) as { ready: boolean; reused?: boolean; notReadyReason?: string; hint?: string };
      expect(second.ready).toBe(false);
      expect(second.reused).toBe(true);
      expect(second.notReadyReason).toBe(LeaseNotReadyReason.CONNECT_MODULE_FAILED);
      expect(second.hint).toContain(brokenUrl);
    } finally {
      clearConnectFailure(first.sessionId);
    }
  });

  it('does not blame the connect module on a connected lease after a clean reload', async () => {
    let liveId: string | undefined;
    const { pool } = fakePool();
    const baseAcquire = pool.acquire.bind(pool);
    pool.acquire = async (url, opts) => {
      const lease = await baseAcquire(url, opts);
      // Initial load failed, then the page reloaded cleanly (clearing the failure) and connected.
      recordConnectFailure(lease.sessionId, connectFailureFromConsole(detail, brokenUrl));
      clearConnectFailure(lease.sessionId);
      liveId = lease.sessionId;
      return lease;
    };
    const sessions = {
      get: (id: string) =>
        id === liveId
          ? { info: () => ({ hidden: false }), command: () => Promise.resolve({ ok: true }) }
          : undefined,
      all: () => (liveId === undefined ? [] : [{ id: liveId }]),
    };

    const result = (await tool(ReticleTool.LEASE_ACQUIRE)(
      { ...baseDeps, pool, sessions } as unknown as ToolDeps,
      { url: 'http://localhost:5173/', timeout_ms: 0 },
    )) as { sessionId: string; ready: boolean; hint?: string };
    expect(result.ready).toBe(true);
    expect(result.hint).toBeUndefined();
  });

  // Rule 11: the hint keeps the first line of the error, so each answer that prints it says so.
  describe('connectFailureTruncated', () => {
    const longDetail = `Failed to fetch dynamically imported module: ${brokenUrl}\nCaused by: a 500`;

    interface Answer {
      sessionId: string;
      ready: boolean;
      reused?: boolean;
      hint?: string;
      connectFailureTruncated?: boolean;
    }

    /** Acquire `times` on a lease whose connect module failed with `text`; `live` says if it connects. */
    async function acquireWith(
      text: string,
      { live, times = 1, dialled }: { live: boolean; times?: number; dialled?: string },
    ): Promise<Answer> {
      let liveId: string | undefined;
      const fake = fakePool();
      const baseAcquire = fake.pool.acquire.bind(fake.pool);
      fake.pool.acquire = async (url, opts) => {
        const lease = await baseAcquire(url, opts);
        recordConnectFailure(lease.sessionId, connectFailureFromConsole(text, brokenUrl));
        liveId = lease.sessionId;
        return lease;
      };
      const pool = {
        ...fake.pool,
        gotoLease: () => Promise.resolve(true),
        dialFailureUrl: () => dialled,
      } as unknown as BrowserPool;
      const session = {
        url: 'http://localhost:5173/',
        info: () => ({ hidden: false }),
        command: () => Promise.resolve({ ok: true }),
      };
      const isLive = (id: string | undefined): boolean => live && id !== undefined && id === liveId;
      const sessions = {
        get: (id: string) => (isLive(id) ? session : undefined),
        all: () => (isLive(liveId) ? [{ id: liveId }] : []),
        lastClosure: () => undefined,
      };
      const deps = { ...baseDeps, pool, sessions } as unknown as ToolDeps;
      let answer: Answer | undefined;
      try {
        for (let i = 0; i < times; i += 1) {
          answer = (await tool(ReticleTool.LEASE_ACQUIRE)(deps, {
            url: 'http://localhost:5173/',
            timeout_ms: 0,
          })) as Answer;
        }
      } finally {
        if (liveId !== undefined) {
          clearConnectFailure(liveId);
        }
      }
      if (answer === undefined) {
        throw new Error('acquire did not run');
      }
      return answer;
    }

    it.each([
      { path: 'a new lease that connected', live: true, times: 1, reused: undefined },
      { path: 'a new lease that never connected', live: false, times: 1, reused: undefined },
      { path: 'a held lease that is connected', live: true, times: 2, reused: true },
      { path: 'a held lease that reloaded and failed', live: false, times: 2, reused: true },
    ])('is true for $path when the error had more lines', async ({ live, times, reused }) => {
      const answer = await acquireWith(longDetail, { live, times });
      expect(answer.ready).toBe(live);
      expect(answer.reused).toBe(reused);
      expect(answer.hint).toContain(brokenUrl);
      expect(answer.hint).not.toContain('Caused by');
      expect(answer.connectFailureTruncated).toBe(true);
    });

    it.each([
      { live: true, times: 1 },
      { live: false, times: 1 },
      { live: true, times: 2 },
      { live: false, times: 2 },
    ])('is absent for a one-line error (live $live, acquires $times)', async (options) => {
      const answer = await acquireWith(detail, options);
      expect(answer.hint).toContain(brokenUrl);
      expect(answer).not.toHaveProperty('connectFailureTruncated');
    });

    it('is absent when the hint gives another cause and does not print the error', async () => {
      const dialled = 'ws://localhost:4999/reticle';
      const answer = await acquireWith(longDetail, { live: false, dialled });
      expect(answer.hint).toContain(dialled);
      expect(answer.hint).not.toContain(brokenUrl);
      expect(answer).not.toHaveProperty('connectFailureTruncated');
    });
  });
});
