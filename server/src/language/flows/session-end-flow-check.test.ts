/**
 * A passed `act_and_wait` beside a failed suite ended "proved", and `claim: "pass"` agreed (#1772):
 * a failed replay was never recorded, and a parallel suite recorded on its leased tabs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FlowErrorCode,
  ReplayStatus,
  ReticleTool,
  Verified,
  type FlowReplayResult,
} from '@reticlehq/core';
import type { JournalAction } from '@reticlehq/core/artifacts';
import type { ToolDeps } from '@/surface/tools/tools.js';

let replayed: Partial<FlowReplayResult> = {};
/** Set to keep a replay running. */
let held: Promise<void> | undefined;
let saved: string[] = [];
let tabs = 0;
/** The tab is between two page loads: nothing resolves. */
let reloading = false;

vi.mock('@/judgement/runs/verification-sync.js', () => ({
  persistAndSyncVerificationRun: () => Promise.resolve('run-1'),
}));
vi.mock('./flow-replay-run.js', () => ({
  replayNamedFlow: async (_deps: unknown, args: Record<string, unknown>) => {
    await held;
    return { name: args['flowName'], status: ReplayStatus.OK, steps: [], ...replayed };
  },
}));
vi.mock('./suite/server-verify.js', () => ({ runServerVerify: () => Promise.resolve(null) }));
vi.mock('@/memory/cloud/cloud-config.js', () => ({
  resolveProjectCloud: () =>
    Promise.resolve({ config: null, policy: { memory: false, runs: false } }),
}));

const { FLOW_TOOLS } = await import('./flow-tools.js');
const { LIVE_CONTROL_TOOLS } = await import('@/portal/session/live-control-tools.js');
const { VERIFY_CHANGE_TOOLS } = await import('./verify-change-tools.js');

const failedStep = { step: 0, tool: 'act', anchor: 'send', ok: false, error: 'act failed' };

describe('a flow replay, in the end block of the session that asked for it', () => {
  let journal: JournalAction[];
  let deps: ToolDeps;

  const record = (tool: string, args: Record<string, unknown>, effect: unknown): string => {
    const at = journal.length + 1;
    const actionId = `c${String(at)}`;
    journal.push({ v: 1, actionId, tool, args, effect, at, tRange: { from: at, to: at } });
    return actionId;
  };

  const call = async (name: string, args: Record<string, unknown>): Promise<void> => {
    await FLOW_TOOLS.find((t) => t.name === name)?.handler(deps, args);
  };
  // The end tool itself: it waits for pending verdicts, then grades the tab's journal.
  const end = async (): Promise<{ block: string; claim: { agrees: boolean } }> => {
    const tool = LIVE_CONTROL_TOOLS.find((t) => t.name === ReticleTool.END_SESSION);
    const answer = await tool?.handler(deps, { claim: 'pass' });
    const ended = answer as { reticleResult: string; claim: { agrees: boolean } };
    return { block: ended.reticleResult, claim: ended.claim };
  };

  beforeEach(() => {
    replayed = {};
    reloading = false;
    held = undefined;
    saved = ['checkout'];
    journal = [];
    // A new id each time: an end is remembered per tab, and the next one counts from it.
    tabs += 1;
    const tab = {
      id: `tab-${String(tabs)}`,
      url: 'http://localhost:3000/app',
      projectId: 'p',
      recordAction: record,
      readJournalActions: () => Promise.resolve([...journal]),
      elapsed: () => journal.length + 1,
      setState: () => undefined,
    };
    deps = {
      pool: {
        acquire: (_url: string, opts: { sessionId: string }) =>
          Promise.resolve({ sessionId: opts.sessionId, release: () => Promise.resolve() }),
        capacity: () => 4,
        activeCount: () => 0,
        queuedCount: () => 0,
        heldBy: () => [],
        release: () => Promise.resolve(),
      },
      now: () => 1000,
      fs: { readFile: () => Promise.reject(new Error('no')), writeFile: () => Promise.resolve() },
      reticleRoot: '/tmp/reticle-end-check/.reticle',
      sessions: {
        resolve: () => {
          if (reloading) {
            throw new Error('no connected session');
          }
          return tab;
        },
        get: (id: string) => (id === tab.id ? tab : undefined),
        successorId: () => undefined,
        count: () => 1,
      },
      flows: {
        list: () => Promise.resolve(saved),
        load: () => Promise.resolve({ ok: true, value: { steps: [] } }),
      },
      project: { recordRun: () => Promise.resolve() },
    } as unknown as ToolDeps;
    record(ReticleTool.ACT_AND_WAIT, {}, { claim: 'sent', verified: Verified.YES });
  });

  it.each([{ parallel: 1 }, {}])('counts a failed suite (%o)', async (mode) => {
    replayed = { status: ReplayStatus.ERROR, steps: [failedStep] };
    await call(ReticleTool.FLOW_VERIFY, mode);

    expect(journal).toHaveLength(2);
    const { block, claim } = await end();
    expect(block).toContain('failed');
    expect(block).toContain('the flow suite passes (checkout)');
    expect(claim.agrees).toBe(false);
  });

  it.each([
    {
      why: 'could not be graded',
      result: { status: ReplayStatus.UNVERIFIABLE, unverifiable: { reason: 'r' } },
    },
    {
      why: 'passed with a channel that disagreed',
      result: { crossStep: [{ kind: 'k' }] } as unknown as Partial<FlowReplayResult>,
    },
  ])('names a suite that $why as not decided', async ({ result }) => {
    replayed = result;
    await call(ReticleTool.FLOW_VERIFY, {});

    const { block, claim } = await end();
    expect(block).toContain('Not decided: the flow suite passes (checkout)');
    expect(claim.agrees).toBe(false);
  });

  it('counts a failed single replay', async () => {
    replayed = { status: ReplayStatus.ERROR, steps: [failedStep] };
    await call(ReticleTool.FLOW_REPLAY, { flowName: 'checkout' });

    expect((await end()).claim.agrees).toBe(false);
  });

  it('counts a suite with no flow to run as not decided', async () => {
    saved = [];
    await call(ReticleTool.FLOW_VERIFY, {});

    expect((await end()).claim.agrees).toBe(false);
  });

  it('waits for a suite that is still running when the session ends', async () => {
    replayed = { status: ReplayStatus.ERROR, steps: [failedStep] };
    const running = call(ReticleTool.FLOW_VERIFY, {});

    expect((await end()).claim.agrees).toBe(false);
    await running;
  });

  it('counts a suite that returns while its tab is still reloading', async () => {
    replayed = { status: ReplayStatus.ERROR, steps: [failedStep] };
    const running = call(ReticleTool.FLOW_VERIFY, {});
    reloading = true;
    await running;
    reloading = false;

    expect((await end()).claim.agrees).toBe(false);
  });

  it('waits for a suite whose tab was replaced under a new id', async () => {
    replayed = { status: ReplayStatus.ERROR, steps: [failedStep] };
    let release = (): void => undefined;
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = call(ReticleTool.FLOW_VERIFY, {});
    const old = deps.sessions.resolve(undefined);
    const next = Object.assign(Object.create(old) as typeof old, { id: `next-${String(tabs)}` });
    deps.sessions.resolve = () => next;
    deps.sessions.get = () => undefined;
    deps.sessions.successorId = () => next.id;

    const ending = end();
    setTimeout(release, 20);

    expect((await ending).claim.agrees).toBe(false);
    await running;
  });

  it('does not make the end of one tab wait for a suite on another', async () => {
    const other = { ...deps, sessions: { resolve: () => ({ id: 'other' }), count: () => 1 } };
    const mine = deps.sessions.resolve(undefined);
    const theirs = { id: 'other' } as typeof mine;
    const byId = (id?: string) => ('other' === id ? theirs : mine);
    const resolve = vi.fn(byId);
    deps.sessions.resolve = resolve;
    deps.sessions.get = byId;
    let release = (): void => undefined;
    held = new Promise<void>((done) => {
      release = done;
    });
    const running = FLOW_TOOLS.find((t) => t.name === ReticleTool.FLOW_REPLAY)?.handler(
      other as unknown as ToolDeps,
      { flowName: 'checkout' },
    );

    expect((await end()).claim.agrees).toBe(true);
    // Asking about their call must not resolve their tab: that would mark it active again.
    expect(resolve.mock.calls.filter(([id]) => 'other' === id)).toEqual([]);
    release();
    await running;
  });

  it('records the verdict of verify change once, not the suite inside it', async () => {
    await VERIFY_CHANGE_TOOLS[0]?.handler(deps, { files: ['src/checkout.tsx'] });

    expect(journal.map((a) => a.tool)).toEqual([
      ReticleTool.ACT_AND_WAIT,
      ReticleTool.VERIFY_CHANGE,
    ]);
  });

  it.each([
    { why: 'a failed part of a flow', args: { to: 1 }, result: { status: ReplayStatus.ERROR } },
    { why: 'a passed part of a flow', args: { to: 1 }, result: {} },
    {
      why: 'an argument that names no step',
      args: { from: 'nope' },
      result: {
        status: ReplayStatus.ERROR,
        error: { code: FlowErrorCode.STEP_NOT_FOUND, message: 'no step' },
      },
    },
  ])('does not count $why', async ({ args, result }) => {
    replayed = result;
    await call(ReticleTool.FLOW_REPLAY, { flowName: 'checkout', ...args });

    expect(journal).toHaveLength(1);
  });
});
