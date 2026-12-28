import { describe, expect, it } from 'vitest';
import {
  AppRuntime,
  BlindSpotKind,
  EventType,
  MatchArg,
  ReticleCommand,
  Verified,
  VerifiedReason,
  type CommandResult,
  type ReticleEvent,
} from '@reticlehq/core';
import { TOOLS, type ToolDef, type ToolDeps } from '@/surface/tools/tools.js';
import { ReticleTool } from '@reticlehq/core';
import { BaselineStore } from '@/memory/project/baselines.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { FlowStore } from '@/language/flows/flows.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { AnnotationStore } from '@/language/flows/stores/annotation-store.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { createFakeSession } from '@/portal/session/fake-session.js';

/**
 * A green verdict must never imply more coverage than the SDK actually had.
 *
 * `reticle_act_and_wait` has always carried a coverage statement, so a cross-origin iframe or a closed
 * shadow root downgrades its verdict to `partial`. Plain `reticle_assert` did not — and assert is the
 * cheaper, more-used verdict path, the one an agent gates on. So on a page with an unobservable
 * region, a passing assert read as "the page is correct" when the only honest claim available was
 * "nothing failed in the part I could see". That is the exact false-green shape this project exists to
 * prevent, sitting on the most-travelled route.
 *
 * The field stays OMITTED at full coverage: its PRESENCE is the warning, so emitting it always would
 * make it noise on every healthy call and it would stop being read.
 */
function depsWithBlindSpots(
  blindSpots: Record<string, number>,
  runtime?: (typeof AppRuntime)[keyof typeof AppRuntime],
): ToolDeps {
  const session = createFakeSession({
    bufferHealth: () => ({ total: 5, dropped: 0 }),
    command: () =>
      Promise.resolve({
        ok: true,
        kind: 'command_result' as const,
        id: 'match-1',
        result: { matched: false, count: 0, elements: [] },
      }),
    blindSpots: () => blindSpots,
    elapsed: () => 1000,
    health: () => ({ lastSeenMs: 5, throttled: false, focused: true, hidden: false }),
    ...(runtime === undefined ? {} : { runtime }),
  });
  const sessions: Partial<SessionManager> = { resolve: () => session };
  return {
    sessions: sessions as SessionManager,
    recordings: new RecordingStore(),
  } as unknown as ToolDeps;
}

const tool = (name: string): ToolDef => {
  const found = TOOLS.find((t) => t.name === name);
  if (found === undefined) {
    throw new Error(`${name} is not on the surface`);
  }
  return found;
};

/** An absence assertion — the shape most vulnerable to an unobserved region hiding the failure. */
const absentConsole = {
  predicate: { kind: 'console', level: 'error', absent: true },
  timeout_ms: 0,
};

const absentElement = {
  predicate: {
    kind: 'element',
    query: { by: 'testid', value: 'shipment-row' },
    absent: true,
  },
  timeout_ms: 0,
};

const absentElementInScope = {
  predicate: {
    kind: 'element',
    query: { by: 'testid', value: 'shipment-row', scope: '#cross-origin-frame' },
    absent: true,
  },
  timeout_ms: 0,
};

const notWrappedAbsentElement = {
  predicate: {
    kind: 'not',
    predicate: {
      kind: 'element',
      query: { by: 'testid', value: 'shipment-row' },
    },
  },
  timeout_ms: 0,
};

describe('reticle_assert discloses partial coverage', () => {
  it('a PASSING assertion on a page with a cross-origin iframe reports partial coverage', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'cross-origin-iframe': 1 }),
      absentConsole,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect(result['coverage']).toBeTypeOf('string');
    expect(String(result['coverage'])).toContain('partial');
  });

  it('downgrades a passing scoped element absence when a cross-origin frame is unobserved', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'cross-origin-iframe': 1 }),
      absentElementInScope,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
    expect(String(result['because'])).toContain('cross-origin');
  });

  it('keeps an unscoped element absence green when only an unrelated cross-origin frame is unobserved', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'cross-origin-iframe': 1 }),
      absentElement,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.YES);
  });

  it('downgrades an element absence to UNKNOWN when virtualized rows are unobserved', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'virtualized-unmounted': 1 }),
      absentElement,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });

  it('downgrades an element absence to UNKNOWN when a closed shadow root is unobserved', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'closed-shadow-root': 1 }),
      absentElement,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });

  it('downgrades a not-wrapped element absence when virtualized rows are unobserved', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'virtualized-unmounted': 1 }),
      notWrappedAbsentElement,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });

  it('names which regions were unobservable, so the agent can act on it', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'cross-origin-iframe': 2 }),
      absentConsole,
    )) as Record<string, unknown>;

    const spots = result['coverage_spots'] as { kind: string; count: number }[] | undefined;
    expect(spots?.[0]).toMatchObject({ kind: 'cross-origin-iframe', count: 2 });
  });

  it('OMITS coverage entirely when the page was fully observable', async () => {
    // Silence has to keep meaning "I saw everything", or the field becomes noise and gets ignored.
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({}),
      absentConsole,
    )) as Record<string, unknown>;

    expect(result['pass']).toBe(true);
    expect('coverage' in result).toBe(false);
    expect('coverage_spots' in result).toBe(false);
  });

  it('a zero-count blind spot is not a blind spot', async () => {
    // The sensor emits on change, so a region that was unobservable and then went away reports 0.
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ 'cross-origin-iframe': 0 }),
      absentConsole,
    )) as Record<string, unknown>;

    expect('coverage' in result).toBe(false);
  });

  /**
   * A browser tab was reported as an Electron renderer with unobserved IPC because the desktop
   * kinds sit in the same coverage vocabulary. The session already knows it is web.
   */
  it('does not report Electron IPC coverage on a web session', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots(
        {
          [BlindSpotKind.UNOBSERVED_IPC]: 1,
          [BlindSpotKind.UNWATCHED_STATE]: 1,
        },
        AppRuntime.WEB,
      ),
      absentConsole,
    )) as Record<string, unknown>;

    expect(String(result['coverage'])).toContain('no subscribable store');
    expect(String(result['coverage'])).not.toContain('Electron');
    expect(String(result['coverage'])).not.toContain('ipcRenderer');
    const spots = result['coverage_spots'] as { kind: string }[] | undefined;
    expect(spots?.map((s) => s.kind)).toEqual([BlindSpotKind.UNWATCHED_STATE]);
  });

  it('still names a missing Electron preload on an Electron renderer', async () => {
    const result = (await tool(ReticleTool.ASSERT).handler(
      depsWithBlindSpots({ [BlindSpotKind.UNOBSERVED_IPC]: 1 }, AppRuntime.ELECTRON),
      absentConsole,
    )) as Record<string, unknown>;

    expect(String(result['coverage'])).toContain('@reticlehq/electron/preload');
  });
});

describe('reticle_assert carries the verdict, not just pass', () => {
  // Measured on a shipments console: a dispatch answered 202 Accepted, the row rendered "dispatched"
  // optimistically, and an assert taken right after returned a bare `pass: true`. The server reverted
  // the write 1.2s later. The 202 machinery that exists to report this as `verified: "unknown"` lived
  // only in act_and_wait — the tool an agent actually calls never consulted it.
  /** A console-absence assertion over a window we control, so only the WRITE varies. */
  const runAssert = async (
    events: ReticleEvent[],
    args: Record<string, unknown> = absentConsole,
  ): Promise<unknown> => {
    const session = createFakeSession({
      bufferHealth: () => ({ total: 5, dropped: 0 }),
      eventsSince: () => events,
      queryEvents: (query) => Promise.resolve(events.filter((e) => e.t >= (query?.since ?? 0))),
      elapsed: () => 1000,
      health: () => ({ lastSeenMs: 5, throttled: false, focused: true, hidden: false }),
    });
    const sessions: Partial<SessionManager> = { resolve: () => session };
    const deps = {
      sessions: sessions as SessionManager,
      recordings: new RecordingStore(),
    } as unknown as ToolDeps;
    return tool(ReticleTool.ASSERT).handler(deps, args);
  };

  // The real shape: the row rendered "dispatched" optimistically AND the write came back 202. A 202
  // with no UI movement is a different finding (`response-ignored`) and would mask what is tested here.
  const acceptedWrite = [
    { type: EventType.DOM_TEXT, t: 5, data: { text: 'dispatched', old: 'draft' } },
    {
      type: EventType.NET_REQUEST,
      t: 10,
      data: { method: 'POST', url: '/api/dispatch', status: 202, ok: true },
    },
  ] as unknown as ReticleEvent[];

  it('reports unknown when a write was only ACCEPTED, even though the assertion passed', async () => {
    const result = (await runAssert(acceptedWrite)) as Record<string, unknown>;
    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(String(result['because'])).toContain('202');
  });

  it('is not held by a 202 that came before the `since` cursor (#1657)', async () => {
    const result = (await runAssert(acceptedWrite, { ...absentConsole, since: 11 })) as Record<
      string,
      unknown
    >;
    expect(result['verified']).toBe(Verified.YES);
  });

  it('is still held when `since` equals the time of the 202 (#1657)', async () => {
    const result = (await runAssert(acceptedWrite, { ...absentConsole, since: 10 })) as Record<
      string,
      unknown
    >;
    expect(result['verifiedReason']).toBe(VerifiedReason.OUTCOME_PENDING);
  });

  it('reports yes on a clean window', async () => {
    const result = (await runAssert([])) as Record<string, unknown>;
    expect(result['verified']).toBe(Verified.YES);
  });

  // #1120: the rule that protects the optimistic-UI case was deciding for the WHOLE window. Only
  // the write the claim depends on may hold the verdict open; everything else that answered 202 is
  // somebody else's outcome, a read's, or the claim's own.
  it('grades yes when the only 202 is third-party traffic', async () => {
    const result = (await runAssert([
      {
        type: EventType.NET_REQUEST,
        sessionId: 's',
        t: 10,
        data: {
          method: 'POST',
          url: 'https://analytics.other.test/collect',
          status: 202,
          ok: true,
        },
      },
    ])) as Record<string, unknown>;
    expect(result['verified']).toBe(Verified.YES);
  });

  it('grades yes when the only 202 is a read', async () => {
    const result = (await runAssert([
      {
        type: EventType.NET_REQUEST,
        sessionId: 's',
        t: 10,
        data: { method: 'GET', url: '/api/status', status: 202, ok: true },
      },
    ])) as Record<string, unknown>;
    expect(result['verified']).toBe(Verified.YES);
  });

  it('grades yes when the claim itself asserted the acceptance', async () => {
    // A claim about acceptance: the POST returned 202 and the app accepted it. The proven link
    // names this request with status 202, so the global rule does not override the claim's own.
    const result = (await runAssert(acceptedWrite, {
      predicate: { kind: 'net', method: 'POST', urlContains: '/api/dispatch', status: 202 },
      timeout_ms: 0,
    })) as Record<string, unknown>;
    expect(result['pass']).toBe(true);
    expect(result['verified']).toBe(Verified.YES);
    expect(String(result['because'])).not.toContain('re-check');
  });
});

describe('reticle_act_and_wait downgrades absence when blind spots hide the target', () => {
  function actSessionWithBlindSpots(blindSpots: Record<string, number>): ToolDeps {
    const noEvents: ReticleEvent[] = [];
    const command = (name: string): Promise<CommandResult> => {
      if (name === ReticleCommand.MATCH) {
        return Promise.resolve({
          kind: 'command_result',
          id: 'q1',
          ok: true,
          result: { matched: false, count: 0, elements: [] },
        });
      }
      return Promise.resolve({
        kind: 'command_result',
        id: 'c1',
        ok: true,
        result: { dispatched: true, settled: true, effect: { domMutatedWithin: 1 } },
      });
    };
    const session = createFakeSession(
      {
        elapsed: () => 1000,
        command,
        queryEvents: () => Promise.resolve(noEvents),
        eventsSince: () => noEvents,
        bufferHealth: () => ({ total: 10, dropped: 0 }),
        blindSpots: () => blindSpots,
        health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
      },
      { url: 'http://localhost:5173/app' },
    );
    const sessions: Partial<SessionManager> = { resolve: () => session };
    return {
      sessions: sessions as SessionManager,
      baselines: new BaselineStore(),
      recordings: new RecordingStore(),
      flows: new FlowStore(createNodeFileSystem(), '/tmp/reticle-test/.reticle', { now: () => 0 }),
      project: new ProjectStore(createNodeFileSystem(), '/tmp/reticle-test/.reticle', {
        now: () => 0,
      }),
      annotations: new AnnotationStore(),
      fs: createNodeFileSystem(),
      reticleRoot: '/tmp/reticle-test/.reticle',
      now: () => 0,
    };
  }

  const ACT_ABSENT = {
    ref: 'e1',
    action: 'click',
    until: { kind: 'element', query: { by: 'testid', value: 'shipment-row' }, absent: true },
  };

  it('downgrades to UNKNOWN when virtualized rows hide where the element could be', async () => {
    const deps = actSessionWithBlindSpots({ [BlindSpotKind.VIRTUALIZED_UNMOUNTED]: 1 });
    const r = (await tool(ReticleTool.ACT_AND_WAIT).handler(deps, ACT_ABSENT)) as Record<
      string,
      unknown
    >;
    expect(r['verified']).toBe(Verified.UNKNOWN);
    expect(r['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });

  it('downgrades to UNKNOWN when a closed shadow root hides subtrees', async () => {
    const deps = actSessionWithBlindSpots({ [BlindSpotKind.CLOSED_SHADOW_ROOT]: 1 });
    const r = (await tool(ReticleTool.ACT_AND_WAIT).handler(deps, ACT_ABSENT)) as Record<
      string,
      unknown
    >;
    expect(r['verified']).toBe(Verified.UNKNOWN);
    expect(r['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });

  it('does NOT cite ABSENCE_BLIND_SPOT when no blind spot is present', async () => {
    const deps = actSessionWithBlindSpots({});
    const r = (await tool(ReticleTool.ACT_AND_WAIT).handler(deps, ACT_ABSENT)) as Record<
      string,
      unknown
    >;
    expect(r['verifiedReason']).not.toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });
});

/**
 * A state negation on one mounted checkbox beside virtualized rows (#2298).
 *
 * One mounted unchecked box does not prove that no unmounted row holds a checked one: a virtual
 * list repeats the control in each row. The verdict is `yes` only when the query has a ref `scope`
 * and the page proves that the scope is outside each virtualized list.
 */
describe('a state negation on one mounted checkbox beside virtualized rows (#2298)', () => {
  /** A ref to a settings panel beside the list. */
  const PANEL = 'e2';

  /**
   * A page with one mounted "Notify me" box and 12 unmounted virtual rows. `proves` is whether the
   * page answers `outsideVirtualized` when asked: a current page whose scope is clear of the list
   * does, and an older page, or a scope inside the list, does not.
   */
  function mountedCheckboxDeps(proves: boolean, startsChecked: boolean): ToolDeps {
    let checked = startsChecked;
    const checkbox = (isChecked: boolean) => ({
      ref: 'e4',
      role: 'checkbox',
      name: 'Notify me',
      states: isChecked ? ['visible', 'enabled', 'checked'] : ['visible', 'enabled'],
      visible: true,
    });
    const command = (name: string, args?: unknown): Promise<CommandResult> => {
      if (name === ReticleCommand.MATCH) {
        const payload = (args ?? {}) as Record<string, unknown>;
        const matched = 'checked' === payload['state'] ? checked : true;
        const asked = true === payload[MatchArg.OUTSIDE_VIRTUALIZED];
        return Promise.resolve({
          kind: 'command_result',
          id: 'q1',
          ok: true,
          result: {
            matched,
            count: matched ? 1 : 0,
            elements: matched ? [checkbox(checked)] : [],
            ...(proves && asked ? { outsideVirtualized: true } : {}),
          },
        });
      }
      checked = false;
      return Promise.resolve({
        kind: 'command_result',
        id: 'c1',
        ok: true,
        result: { dispatched: true, settled: true, effect: { domMutatedWithin: 1 } },
      });
    };
    const noEvents: ReticleEvent[] = [];
    const session = createFakeSession(
      {
        elapsed: () => 1000,
        command,
        queryEvents: () => Promise.resolve(noEvents),
        eventsSince: () => noEvents,
        bufferHealth: () => ({ total: 10, dropped: 0 }),
        blindSpots: () => ({ [BlindSpotKind.VIRTUALIZED_UNMOUNTED]: 12 }),
        health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
      },
      { url: 'http://localhost:5173/app' },
    );
    const sessions: Partial<SessionManager> = { resolve: () => session };
    return {
      sessions: sessions as SessionManager,
      baselines: new BaselineStore(),
      recordings: new RecordingStore(),
      flows: new FlowStore(createNodeFileSystem(), '/tmp/reticle-test/.reticle', { now: () => 0 }),
      project: new ProjectStore(createNodeFileSystem(), '/tmp/reticle-test/.reticle', {
        now: () => 0,
      }),
      annotations: new AnnotationStore(),
      fs: createNodeFileSystem(),
      reticleRoot: '/tmp/reticle-test/.reticle',
      now: () => 0,
    };
  }

  /** "No element matching `query` is checked", in both spellings. */
  const spellings = (query: Record<string, unknown>): Record<string, unknown>[] => [
    { kind: 'not', predicate: { kind: 'element', query, state: 'checked' } },
    { kind: 'element', query, state: 'checked', absent: true },
  ];

  const UNSCOPED = [{ testid: 'x' }, { role: 'checkbox', name: 'Notify me' }];
  const SCOPED = UNSCOPED.map((query) => ({ ...query, scope: PANEL }));

  /** The verdict of `reticle_act_and_wait`: the click clears the box, then `until` is judged. */
  const actVerdict = async (
    proves: boolean,
    until: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    (await tool(ReticleTool.ACT_AND_WAIT).handler(mountedCheckboxDeps(proves, true), {
      ref: 'e4',
      action: 'click',
      until,
    })) as Record<string, unknown>;

  /** The verdict of `reticle_assert` on a page where the box is already unchecked. */
  const assertVerdict = async (
    proves: boolean,
    predicate: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    (await tool(ReticleTool.ASSERT).handler(mountedCheckboxDeps(proves, false), {
      predicate,
      timeout_ms: 0,
    })) as Record<string, unknown>;

  /**
   * Both tools on each predicate. Each call has its own session, and the act calls run together:
   * an act waits for the page to settle, and one after another they would take many seconds.
   */
  const verdicts = async (
    proves: boolean,
    predicates: Record<string, unknown>[],
  ): Promise<{ acted: Record<string, unknown>; asserted: Record<string, unknown> }[]> =>
    Promise.all(
      predicates.map(async (predicate) => ({
        acted: await actVerdict(proves, predicate),
        asserted: await assertVerdict(proves, predicate),
      })),
    );

  const expectUnknown = (result: Record<string, unknown>): void => {
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  };

  const expectYes = (result: Record<string, unknown>): void => {
    expect(result['verified']).toBe(Verified.YES);
    expect(result['verifiedReason']).not.toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  };

  it.each([
    { page: 'gives no proof', proves: false },
    { page: 'would give the proof', proves: true },
  ])('keeps unknown for an unscoped query when the page $page', async ({ proves }) => {
    for (const { acted, asserted } of await verdicts(proves, UNSCOPED.flatMap(spellings))) {
      expectUnknown(acted);
      expect(asserted['pass']).toBe(true);
      expectUnknown(asserted);
    }
  });

  it('verifies a query scoped by ref when the page proves the scope is outside each list', async () => {
    for (const { acted, asserted } of await verdicts(true, SCOPED.flatMap(spellings))) {
      expectYes(acted);
      expect(asserted['pass']).toBe(true);
      expectYes(asserted);
    }
  });

  it('keeps unknown for a scoped query when the page gives no proof', async () => {
    // An older SDK does not know the argument. A current SDK does not answer for a scope inside
    // the list. The two look the same from here, and neither is a proof.
    for (const { acted, asserted } of await verdicts(false, SCOPED.flatMap(spellings))) {
      expectUnknown(acted);
      expect(asserted['pass']).toBe(true);
      expectUnknown(asserted);
    }
  });
});

/**
 * A count reads only the rows in the DOM, so a virtualized list can hold more (#1780). `count: 0`
 * answered `yes` where the same question spelled `absent: true` answered `unknown`.
 */
describe('a count beside rows that are not in the DOM', () => {
  const VIRTUALIZED = { [BlindSpotKind.VIRTUALIZED_UNMOUNTED]: 90 };

  async function verdictOf(
    found: number,
    count: unknown,
    options: { spots?: Record<string, number>; query?: object; proof?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const elements = Array.from({ length: found }, (_, i) => ({
      ref: `e${String(i)}`,
      role: 'row',
      name: 'Order',
      states: ['visible'],
      visible: true,
    }));
    const session = createFakeSession({
      bufferHealth: () => ({ total: 5, dropped: 0 }),
      command: (_name, args) =>
        Promise.resolve({
          ok: true,
          kind: 'command_result' as const,
          id: 'match-1',
          result: {
            matched: found > 0,
            count: found,
            elements,
            ...(true === options.proof && true === args?.['outsideVirtualized']
              ? { outsideVirtualized: true }
              : {}),
          },
        }),
      blindSpots: () => options.spots ?? VIRTUALIZED,
      elapsed: () => 1000,
      health: () => ({ lastSeenMs: 5, throttled: false, focused: true, hidden: false }),
    });
    const sessions: Partial<SessionManager> = { resolve: () => session };
    const deps = {
      sessions: sessions as SessionManager,
      recordings: new RecordingStore(),
    } as unknown as ToolDeps;
    const query = { role: 'row', name: 'Order', ...options.query };
    return (await tool(ReticleTool.ASSERT).handler(deps, {
      predicate: { kind: 'element', query, count },
      timeout_ms: 0,
    })) as Record<string, unknown>;
  }

  it.each([
    ['exactly as many as asked', 3, 3],
    ['none, asked as zero', 0, 0],
    ['none, asked as a maximum of zero', 0, { max: 0 }],
    ['inside a range', 3, { min: 2, max: 5 }],
    ['under a maximum', 3, { max: 5 }],
    ['fewer than asked', 3, 10],
    ['fewer than a minimum', 3, { min: 10 }],
  ])('is unknown when it found %s', async (_label, found, count) => {
    const result = await verdictOf(found, count);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.ABSENCE_BLIND_SPOT);
  });

  it('is no when it found too many: a hidden row cannot make the number smaller', async () => {
    for (const count of [2, 0, { max: 2 }, { min: 1, max: 2 }]) {
      expect((await verdictOf(3, count))['verified']).toBe(Verified.NO);
    }
  });

  it('is yes when the minimum is met and there is no maximum', async () => {
    expect((await verdictOf(3, { min: 2 }))['verified']).toBe(Verified.YES);
  });

  it('is decided when the page has no unseen rows', async () => {
    expect((await verdictOf(3, 3, { spots: {} }))['verified']).toBe(Verified.YES);
    expect((await verdictOf(3, 10, { spots: {} }))['verified']).toBe(Verified.NO);
  });

  it('is decided when the page proves the scope is outside every virtualized list', async () => {
    const options = { query: { scope: 'e9' }, proof: true };
    expect((await verdictOf(3, 3, options))['verified']).toBe(Verified.YES);
    expect((await verdictOf(3, 10, options))['verified']).toBe(Verified.NO);
    const unproved = await verdictOf(3, 3, { query: { scope: 'e9' } });
    expect(unproved['verified']).toBe(Verified.UNKNOWN);
  });
});
