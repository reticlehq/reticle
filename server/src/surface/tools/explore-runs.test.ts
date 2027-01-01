import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDeps } from './tool-kit.js';
// The tool table first, as the daemon loads it: the explore module sits on an import cycle with it.
import './tools.js';
import {
  MSG_ALREADY_DRIVING,
  answerExplore,
  exploreReport,
  fixRequest,
  type ExploreDrive,
} from './explore-tools.js';
import {
  DriveStatus,
  forgetDrives,
  noteDriveStep,
  type DriveControl,
} from '@/features/harness/drive-runs.js';

/*
 * A drive awaited inside the tool call outlived a 60s client timeout: the agent got no run id, the
 * daemon kept driving and spending, and a retry paid for a second drive. Now the call starts the
 * drive, waits a while, and answers `running` with the id to poll.
 */

const ROOT = '/project/.reticle';

function deps(files = new Map<string, string>()): ToolDeps {
  return {
    reticleRoot: ROOT,
    now: () => 1000,
    linkedCloud: () => Promise.resolve({ apiKey: 'rk_live_x', url: 'https://p.test' }),
    fs: {
      mkdir: () => Promise.resolve(),
      writeFile: (path: string, data: string) => {
        files.set(path, data);
        return Promise.resolve();
      },
      readFile: (path: string) => {
        const data = files.get(path);
        return data === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(data);
      },
    },
  } as unknown as ToolDeps;
}

/** A drive the test ends by hand. */
function held() {
  const controls: DriveControl[] = [];
  const harnesses: string[] = [];
  let end: (result: Record<string, unknown>) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const drive: ExploreDrive = (_deps, _env, _args, harness, control) => {
    controls.push(control);
    harnesses.push(harness);
    return new Promise((resolve, reject) => {
      end = (result) => resolve({ status: DriveStatus.DONE, result });
      fail = reject;
    });
  };
  return {
    drive,
    /** Resolves once the call has started the drive. */
    started: () => vi.waitFor(() => expect(harnesses.length).toBeGreaterThan(0)),
    controls,
    harnesses,
    end: (r: Record<string, unknown>) => end(r),
    fail: (e: Error) => fail(e),
  };
}

const record = (v: unknown): Record<string, unknown> => v as Record<string, unknown>;

afterEach(() => forgetDrives());

describe('a Harness drive, started then polled', () => {
  it('answers running with the run id when the drive outlasts the wait', async () => {
    const d = held();
    const out = record(await answerExplore(deps(), { wait: 0 }, undefined, d.drive));
    expect(out['status']).toBe(DriveStatus.RUNNING);
    expect(out['runId']).toBe(`harness-${String(d.harnesses[0])}`);
    expect(out['next']).toEqual({ action: 'explore', runId: out['runId'] });
  });

  it('while running, says how far it got and tells the agent to poll again rather than leave', async () => {
    const d = held();
    let now = 1000;
    const clocked = { ...deps(), now: () => now } as ToolDeps;
    const { runId } = record(await answerExplore(clocked, { wait: 0 }, undefined, d.drive));
    noteDriveStep(String(d.harnesses[0]), 'reticle_act');
    now = 13_400;
    const out = record(await answerExplore(clocked, { runId, wait: 0 }, undefined, d.drive));
    expect(out).toMatchObject({ status: DriveStatus.RUNNING, steps: 1, elapsedS: 12 });
    expect(out['lastLine']).toContain('reticle_act');
    expect(out['instruction']).toContain(
      `reticle_verify {action:"explore", runId:"${String(runId)}"}`,
    );
    expect(out['instruction']).toContain('keeps running');
  });

  it('waits the default bound when no wait is given, below a 60s client timeout', async () => {
    vi.useFakeTimers();
    try {
      const d = held();
      const pending = answerExplore(deps(), {}, undefined, d.drive);
      await vi.advanceTimersByTimeAsync(49_000);
      let settled = false;
      void pending.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(record(await pending)['status']).toBe(DriveStatus.RUNNING);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers the full result when the drive ends inside the wait', async () => {
    const d = held();
    const pending = answerExplore(deps(), { wait: 30 }, undefined, d.drive);
    await d.started();
    d.end({ summary: 'drove checkout' });
    const out = record(await pending);
    expect(out).toMatchObject({ status: DriveStatus.DONE, summary: 'drove checkout' });
  });

  it('asks the agent to fix and re-verify when the drive found a failed check', async () => {
    const d = held();
    const pending = answerExplore(deps(), { wait: 30 }, undefined, d.drive);
    await d.started();
    d.end({
      summary: 'order sent without the promo',
      checks: { held: 1, failed: 1, undecided: 0 },
    });
    const out = record(await pending);
    expect(out['instruction']).toContain('1 check failed');
    expect(out['instruction']).toContain('Fix the code');
    expect(out['instruction']).toContain('start the same drive again');
  });

  // From the final headless run: the broken checkout's drive held 2 checks, failed none, and ended
  // "NOT PROVED … the goal was not reached". The agent got no instruction to fix and re-run.
  it('asks for a look, a fix and a re-run when the drive finished without reaching its goal', async () => {
    const d = held();
    const pending = answerExplore(deps(), { wait: 30 }, undefined, d.drive);
    await d.started();
    d.end({
      stopReason: 'finished',
      goalMet: false,
      summary: 'NOT PROVED',
      checks: { held: 2, failed: 0, undecided: 0 },
    });
    const out = record(await pending);
    expect(out['instruction']).toContain('did not reach its goal');
    expect(out['instruction']).toContain('start the same drive again');
  });

  it('adds no fix request when every check held', async () => {
    const d = held();
    const pending = answerExplore(deps(), { wait: 30 }, undefined, d.drive);
    await d.started();
    d.end({ summary: 'ok', checks: { held: 2, failed: 0, undecided: 0 } });
    expect(record(await pending)['instruction']).toBeUndefined();
  });

  it('never pays for a second drive while one is running: a second start returns the first', async () => {
    const d = held();
    const first = record(await answerExplore(deps(), { wait: 0 }, undefined, d.drive));
    const second = record(await answerExplore(deps(), { wait: 0 }, undefined, d.drive));
    expect(second['runId']).toBe(first['runId']);
    expect(second['note']).toBe(MSG_ALREADY_DRIVING);
    expect(d.harnesses).toHaveLength(1);
  });

  it('polls by run id to the end, and stops or speaks to the drive on the way', async () => {
    const d = held();
    const { runId } = record(await answerExplore(deps(), { wait: 0 }, undefined, d.drive));
    await answerExplore(deps(), { runId, wait: 0, say: 'try the refund page' }, undefined, d.drive);
    expect(d.controls[0]?.takeSaid()).toEqual(['try the refund page']);
    await answerExplore(deps(), { runId, wait: 0, stop: true }, undefined, d.drive);
    expect(d.controls[0]?.stopped()).toBe(true);
    d.end({ summary: 'stopped early' });
    const out = record(await answerExplore(deps(), { runId, wait: 30 }, undefined, d.drive));
    expect(out).toMatchObject({ status: DriveStatus.DONE, summary: 'stopped early' });
  });

  it('reports each step as progress while the call waits', async () => {
    const d = held();
    const seen: number[] = [];
    const pending = answerExplore(deps(), { wait: 30 }, { progress: (n) => seen.push(n) }, d.drive);
    await d.started();
    noteDriveStep(String(d.harnesses[0]), 'reticle_act');
    d.end({});
    await pending;
    expect(seen[0]).toBe(1);
  });

  it('stops waiting when the request goes away, and leaves the drive running', async () => {
    const d = held();
    const gone = new AbortController();
    const pending = answerExplore(deps(), { wait: 240 }, { signal: gone.signal }, d.drive);
    gone.abort();
    expect(record(await pending)['status']).toBe(DriveStatus.RUNNING);
  });

  it('reads a finished drive back from disk once this daemon no longer holds it', async () => {
    const files = new Map<string, string>();
    const d = held();
    const pending = answerExplore(deps(files), { wait: 30 }, undefined, d.drive);
    await d.started();
    d.end({ summary: 'kept' });
    const { runId } = record(await pending);
    await Promise.resolve();
    forgetDrives();
    const out = record(await answerExplore(deps(files), { runId, wait: 0 }, undefined, d.drive));
    expect(out).toMatchObject({ status: DriveStatus.DONE, summary: 'kept' });
    expect([...files.keys()]).toEqual([join(ROOT, 'runs', `${String(runId)}.drive.json`)]);
  });

  it('reads a drive a dead daemon left running as broken, not as running forever', async () => {
    const files = new Map<string, string>();
    const d = held();
    const { runId } = record(await answerExplore(deps(files), { wait: 0 }, undefined, d.drive));
    forgetDrives();
    const out = record(await answerExplore(deps(files), { runId, wait: 0 }, undefined, d.drive));
    expect(out['status']).toBe(DriveStatus.BROKEN);
    expect(String(out['error'])).toContain('stopped before it finished');
  });

  it('keeps a refusal a refusal: a drive refused before it began throws to the caller', async () => {
    const d = held();
    const pending = answerExplore(deps(), { wait: 30 }, undefined, d.drive);
    await d.started();
    d.fail(new Error('The Reticle Harness is off for this project'));
    await expect(pending).rejects.toThrow('is off for this project');
  });
});

/*
 * Persona drives ran the platform's plan and the answer still embedded a second, local plan of
 * fifteen replays of other people's flows, and a driver account saying "saved 3 flow(s)" beside
 * `savedFlows` listing one.
 */
describe('the answer of a drive that ran the platform plan', () => {
  const drive = {
    stopReason: 'finished' as const,
    summary: 'Drove 2 actions and saved 3 flow(s): a, b, c.',
    steps: 2,
    toolCalls: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    proved: false,
  };
  const base = {
    drive,
    plan: { summary: '15 replays', steps: [{ kind: 'replay', target: 'other', why: 'x' }] },
    savedFlows: ['a'],
    rewroteFlows: [],
    unverifiedFlows: [],
    goals: [],
    driverName: 'server',
  } as unknown as Parameters<typeof exploreReport>[0];

  it('carries that plan alone, and one count of the flows it saved', () => {
    const out = exploreReport({
      ...base,
      journeys: [{ title: 'Team', status: 'passed' }],
    } as never);
    expect(out['plan']).toBeUndefined();
    expect(out['driverAccount']).toBeUndefined();
    expect(out['savedFlows']).toEqual(['a']);
  });

  /** One verdict: "0 of 1 journeys passed … PROVED" was the run's last line beside a Failed run. */
  it("says the journeys' verdict, in `proved` and in the summary's first line", () => {
    const held = {
      id: 'c1',
      name: 'reticle_act_and_wait',
      args: { ref: 'e1', action: 'click', until: { kind: 'signal', name: 'x' } },
      result: { verified: 'yes' },
      isError: false,
    };
    const out = exploreReport({
      ...base,
      drive: { ...drive, toolCalls: [held] },
      journeys: [{ title: 'Team', status: 'failed' }],
    } as never);
    expect(out['proved']).toBe(false);
    expect(String(out['summary'])).toContain('NOT PROVED — 1 of 1 journey(s) failed');
  });

  /** "Give it a persona" was advice to a persona drive, printed under a plan run on the plan page. */
  it('does not tell a plan run to give it a persona', () => {
    const out = exploreReport({
      ...base,
      savedFlows: [],
      journeys: [{ title: 'Team', status: 'failed' }],
    } as never);
    expect(out['note']).toBeUndefined();
  });

  /*
   * The platform's run summary from a live drive of the broken SAVE20 checkout, verbatim. The
   * dashboard showed "totalCents 16700, the claim says 13360"; the agent's answer said only
   * "NOT PROVED", because a plan run's driver account is left out of the answer.
   */
  const PLATFORM_VERDICT =
    'Drove 7 actions and saved 2 flow(s): harness-on-checkout--checkout, harness-on-checkout--home. ' +
    'No end-state check: the journey names no text the page should show when it is done, so nothing ' +
    'checked where it ended. Learned 1 thing(s) about this app for the next drive. Not proved: ' +
    'claim-outcome-unmet: POST /api/orders sent promoCode missing, the claim says SAVE20; totalCents ' +
    '16700, the claim says 13360.';
  const FINDING =
    'claim-outcome-unmet: POST /api/orders sent promoCode missing, the claim says SAVE20; totalCents 16700, the claim says 13360.';

  it("carries the platform's failed check verbatim, in the answer and in the fix request", () => {
    const out = exploreReport({
      ...base,
      drive: { ...drive, summary: PLATFORM_VERDICT, goalMet: false },
      journeys: [{ title: 'On /checkout', status: 'failed' }],
    } as never);
    expect(out['findings']).toEqual([FINDING]);
    expect(String(out['summary'])).toContain(FINDING);
    expect(fixRequest(out)).toContain(FINDING);
  });

  it('keeps the local plan and the driver account when nothing else planned it', () => {
    const out = exploreReport(base);
    expect(out['plan']).toEqual({ summary: '15 replays', steps: base.plan.steps });
    expect(out['driverAccount']).toBe(drive.summary);
  });

  it('carries a verified answer with its proof and withholds an unproved reading (#2862)', () => {
    const verified = exploreReport({
      ...base,
      drive: { ...drive, goalMet: true },
      goals: [{ kind: 'answer', text: 'Show HN: Proof', verified: 'yes' }],
      answer: {
        text: 'Show HN: Proof',
        proof: {
          tool: 'reticle_assert',
          kind: 'text',
          contains: 'Show HN: Proof',
          verified: 'yes',
        },
      },
    });
    expect(verified['answer']).toEqual({
      text: 'Show HN: Proof',
      proof: {
        tool: 'reticle_assert',
        kind: 'text',
        contains: 'Show HN: Proof',
        verified: 'yes',
      },
    });
    expect(String(verified['summary'])).toContain('Answer: Show HN: Proof');

    const unproved = exploreReport({
      ...base,
      drive: { ...drive, goalMet: false },
      goals: [
        {
          kind: 'answer',
          text: 'the title of the top story',
          verified: 'unknown',
          reason: 'Reticle could not show the answer on the page; unproved reading: "Guess"',
        },
      ],
    });
    expect(unproved['answer']).toBeUndefined();
    expect(String(unproved['summary'])).toContain(
      'Not proved: Reticle could not show the answer on the page; unproved reading: "Guess"',
    );
  });
});

/*
 * From a headless run: asked to "verify this with the Reticle Harness", the agent loaded
 * reticle_verify, read a description that opened on "What is proved" and named the Harness only
 * deep inside, for "a project with NO saved flows", and drove the app itself.
 */
describe('the Harness is findable by its name', () => {
  it('reticle_verify names the Reticle Harness and its action in its first sentence', async () => {
    const { MERGED_TOOLS } = await import('./tools.js');
    const verify = MERGED_TOOLS.find((tool) => 'reticle_verify' === tool.name);
    const first = (verify?.description ?? '').split('. ')[0] ?? '';
    expect(first).toContain('Reticle Harness');
    expect(first).toContain('"explore"');
  });
});
