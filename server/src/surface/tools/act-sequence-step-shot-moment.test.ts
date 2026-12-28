/**
 * A step's screenshot shows the page when that step ended, not after the next step ran (#2479).
 *
 * The first capture of a tab is waited for. Later ones answered with a path while the page was
 * still being drawn, so the next step could change the page first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ReticleCommand,
  ReticleTool,
  SessionState,
  type CommandResult,
  type ReticleEvent,
} from '@reticlehq/core';
import { shotsLanded } from '@/judgement/runs/artifact/run-store.js';
import { driveRunId } from '@/judgement/runs/drive-run.js';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { LastAct } from '@/portal/session/last-act.js';
import { removeTempDir } from '@/machine/temp-dir.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { takeStepShot } from '@/features/visual/step-shots.js';
import { TOOLS, type ToolDeps } from './tools.js';

/** The real capture, watched: a burst is checked by what it asks for, not by which click wins. */
vi.mock('@/features/visual/step-shots.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/features/visual/step-shots.js')>();
  return { ...real, takeStepShot: vi.fn(real.takeStepShot) };
});

/** How long the page takes to draw itself: longer than a step's own work. */
const DRAW_MS = 150;

/** A tab of its own per test: what a tab's last capture did is remembered by session id. */
let tabs = 0;
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => removeTempDir(d)));
});

/** The smallest JPEG the capture accepts, with the page's state in its last component byte. */
function pictureOf(state: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    0,
    6,
    0,
    8,
    0x03,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    state,
    0xff,
    0xd9,
  ]);
}

const stateIn = (bytes: Uint8Array): number | undefined => bytes[20];

/** A page whose state is the number of clicks so far, and which takes time to draw itself. */
function countingSession(root: string): Session {
  const start = Date.now();
  let clicks = 0;
  tabs += 1;
  const answer = (result: unknown): CommandResult => ({
    kind: 'command_result',
    id: 'c',
    ok: true,
    result,
  });
  const command = async (name: string): Promise<CommandResult> => {
    if (ReticleCommand.RENDER === name) {
      await new Promise((r) => setTimeout(r, DRAW_MS));
      const chunk = Buffer.from(pictureOf(clicks)).toString('base64');
      return answer({ ok: true, width: 8, height: 6, chunks: [chunk] });
    }
    if (ReticleCommand.ACT === name) {
      clicks += 1;
    }
    return answer({ ref: 'e1', action: 'click', dispatched: true, settled: true });
  };
  const events: ReticleEvent[] = [];
  const stub: Partial<Session> = {
    id: `shot-moment-${String(tabs)}`,
    url: 'http://localhost:4312/compose',
    artifactRoot: root,
    isEnded: () => false,
    elapsed: () => Date.now() - start,
    lastAct: new LastAct(),
    beginAction: () => 'a0',
    finishAction: () => undefined,
    recordAction: () => 'a1',
    readJournalActions: () => Promise.resolve([]),
    setState: () => undefined,
    command,
    queryEvents: () => Promise.resolve(events),
    eventsSince: () => events,
    bufferHealth: () => ({ total: 0, dropped: 0 }),
    lostSince: () => false,
    blindSpots: () => ({}),
    health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
    throttled: () => false,
    getState: () => SessionState.ACTIVE,
    drainInbox: () => [],
    inboxSize: () => 0,
    onEvent: () => () => undefined,
  };
  return stub as Session;
}

describe('the screenshot of a step in a sequence', () => {
  beforeEach(() => {
    vi.mocked(takeStepShot).mockClear();
  });

  /** For each step's screenshot, whether the step was told to wait until it is taken. */
  const waits = (): (boolean | undefined)[] =>
    vi.mocked(takeStepShot).mock.calls.map(([, , , opts]) => opts?.untilTaken);

  /** Three clicks in one call: which click each step's picture shows. */
  async function clicksShown(args: Record<string, unknown>): Promise<(number | undefined)[]> {
    const sequence = TOOLS.find((t) => t.name === ReticleTool.ACT_SEQUENCE);
    if (sequence === undefined) {
      throw new Error('no act_sequence tool');
    }
    const root = await mkdtemp(join(tmpdir(), 'shot-moment-'));
    dirs.push(root);
    const session = countingSession(root);
    const sessions: Partial<SessionManager> = {
      resolve: () => session,
      get: () => session,
      count: () => 1,
      departed: () => undefined,
    };
    const deps = {
      sessions,
      fs: createNodeFileSystem(),
      recordings: new RecordingStore(),
      reticleRoot: root,
      now: () => 0,
    } as unknown as ToolDeps;

    const click = { ref: 'e1', action: 'click' };
    const result = (await sequence.handler(deps, { steps: [click, click, click], ...args })) as {
      steps: { screenshot: { path: string } }[];
    };
    await shotsLanded(root, driveRunId(session.id));

    return Promise.all(
      result.steps.map(async (s) => stateIn(new Uint8Array(await readFile(s.screenshot.path)))),
    );
  }

  it('shows the page before the next step changed it', async () => {
    expect(await clicksShown({})).toEqual([1, 2, 3]);
    // No step follows the last one, so nothing can change the page under its picture.
    expect(waits()).toEqual([true, true, false]);
  });

  it('does not hold back a burst, whose steps overlap on purpose', async () => {
    await clicksShown({ burst: 0 });
    expect(waits()).toEqual([false, false, false]);
  });
});
