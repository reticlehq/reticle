/**
 * Agent feedback on a server-rendered app (ASP.NET Core MVC): a saved flow did not replay when its
 * step loaded a new document. The live `reticle_act_and_wait` gave verified yes with durable true,
 * and the replay of the same flow gave `unverifiable` in 0.2 s: "the page connection was replaced
 * while step 0 was running". The step had an `expect`, which the reason told the agent to add.
 *
 * Replay now does what act_and_wait does: it follows the document the step loaded, checks the
 * step's `expect` there, and goes on with the next step on that document.
 */
import { describe, expect, it } from 'vitest';
import type { FlowStepResult } from '@reticlehq/core';
import { DocumentLostDuringReplay } from './flow-replay.js';
import { replayAcrossDocuments } from './flow-replay-run.js';

const passed = (step: number): FlowStepResult => ({ step, anchor: `s${String(step)}`, ok: true });

describe('replayAcrossDocuments', () => {
  it('follows the new document, checks the step there, and goes on from the next step', async () => {
    const runs: { driver: string; at: number | undefined }[] = [];
    const out = await replayAcrossDocuments<string>({
      first: 'page-1',
      stepCount: 3,
      run: (driver, at) => {
        runs.push({ driver, at });
        if ('page-1' === driver) {
          // Step 0 passed; step 1 loaded a new page.
          return Promise.reject(new DocumentLostDuringReplay([passed(0)], 1));
        }
        return Promise.resolve([passed(2)]);
      },
      findNext: () => Promise.resolve('page-2'),
      gradeStep: (driver, step) => Promise.resolve({ ...passed(step), page: driver }),
    });
    expect(runs).toEqual([
      { driver: 'page-1', at: undefined },
      { driver: 'page-2', at: 2 },
    ]);
    expect('steps' in out && out.steps.map((s) => [s.step, s.ok])).toEqual([
      [0, true],
      [1, true],
      [2, true],
    ]);
  });

  it('stops at a step whose expect does not hold on the new document', async () => {
    const out = await replayAcrossDocuments<string>({
      first: 'page-1',
      stepCount: 3,
      run: () => Promise.reject(new DocumentLostDuringReplay([], 0)),
      findNext: () => Promise.resolve('page-2'),
      gradeStep: (_driver, step) => Promise.resolve({ ...passed(step), ok: false }),
    });
    expect('steps' in out && out.steps.map((s) => [s.step, s.ok])).toEqual([[0, false]]);
  });

  it('is still a lost document when no new page connects', async () => {
    const out = await replayAcrossDocuments<string>({
      first: 'page-1',
      stepCount: 2,
      run: () => Promise.reject(new DocumentLostDuringReplay([passed(0)], 1)),
      findNext: () => Promise.resolve(null),
      gradeStep: () => Promise.reject(new Error('never graded')),
    });
    expect('lost' in out && [out.lost.atStep, out.lost.steps.length]).toEqual([1, 1]);
  });
});
