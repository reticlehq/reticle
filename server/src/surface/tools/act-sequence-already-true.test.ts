/**
 * A step whose `expect` was already true before its action proves nothing about it.
 *
 * Driven on Atlas: a search step expected the row "ATL-100003", which the filter step had already
 * put on the page. `reticle_act { steps }` answered `verified: "yes"`, while the same step in
 * `reticle_act_and_wait` answered `no-fault`, `already_true`. A sequence never read the page
 * before a step, so it graded a consequence that the step did not cause.
 */
import { describe, expect, it } from 'vitest';
import {
  ReticleCommand,
  ReticleTool,
  SessionState,
  type CommandResult,
  type ReticleEvent,
} from '@reticlehq/core';
import { LastAct } from '@/portal/session/last-act.js';
import { TOOLS, type ToolDeps } from './tools.js';
import { BaselineStore } from '@/memory/project/baselines.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { FlowStore } from '@/language/flows/flows.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { AnnotationStore } from '@/language/flows/stores/annotation-store.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';

const ROOT = '/tmp/reticle-act-sequence-already-true/.reticle';

/** A page that already shows the row, and a click that changes nothing. */
/** What each step journaled: the run report reads these, not the tool's answer. */
const journaled: unknown[] = [];

function rowAlreadyShownSession(): Session {
  const start = Date.now();
  const clock = (): number => Date.now() - start;
  const events: ReticleEvent[] = [];
  const listeners = new Set<(event: ReticleEvent) => void>();
  const command = (name: string): Promise<CommandResult> => {
    if (ReticleCommand.MATCH === name) {
      const row = { ref: 'e45', role: 'generic', name: '', visible: true, states: ['visible'] };
      return Promise.resolve({
        kind: 'command_result',
        id: 'm',
        ok: true,
        result: { matched: true, count: 1, elements: [row] },
      });
    }
    return Promise.resolve({
      kind: 'command_result',
      id: 'c',
      ok: true,
      result: { ref: 'e1', action: 'click', dispatched: true, settled: true, settleReason: null },
    });
  };
  const stub: Partial<Session> = {
    id: 's1',
    url: 'http://localhost:4312/compose',
    elapsed: clock,
    lastAct: new LastAct(),
    beginAction: () => 'a0',
    finishAction: () => undefined,
    recordAction: (_tool: string, _args: unknown, effect: unknown) => {
      journaled.push(effect);
      return 'a1';
    },
    readJournalActions: () => Promise.resolve([]),
    setState: () => undefined,
    command,
    queryEvents: () => Promise.resolve(events),
    eventsSince: (since: number) => events.filter((e) => e.t >= since),
    bufferHealth: () => ({ total: events.length, dropped: 0 }),
    lostSince: () => false,
    blindSpots: () => ({}),
    health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
    throttled: () => false,
    getState: () => SessionState.ACTIVE,
    drainInbox: () => [],
    inboxSize: () => 0,
    onEvent: (listener: (event: ReticleEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return stub as Session;
}

function depsFor(session: Session): ToolDeps {
  const sessions: Partial<SessionManager> = {
    resolve: () => session,
    get: () => session,
    count: () => 1,
    departed: () => undefined,
  };
  return {
    sessions: sessions as SessionManager,
    baselines: new BaselineStore(),
    recordings: new RecordingStore(),
    flows: new FlowStore(createNodeFileSystem(), ROOT, { now: () => 0 }),
    project: new ProjectStore(createNodeFileSystem(), ROOT, { now: () => 0 }),
    annotations: new AnnotationStore(),
    fs: createNodeFileSystem(),
    reticleRoot: ROOT,
    now: () => 0,
  };
}

const sequence = TOOLS.find((t) => t.name === ReticleTool.ACT_SEQUENCE);

type Answer = { verified: string; steps: { held?: boolean }[] };

describe('a journey step whose expect was already true', () => {
  it('is not graded yes', async () => {
    if (sequence === undefined) {
      throw new Error('no act_sequence tool');
    }
    const result = (await sequence.handler(depsFor(rowAlreadyShownSession()), {
      steps: [{ ref: 'e1', action: 'click', expect: { kind: 'text', contains: 'ATL-100003' } }],
      timeout_ms: 2000,
    })) as Answer;
    expect(result.verified).not.toBe('yes');
    // The run report said "proved · 2 of 2 checks held" from the journal after the tool said unknown.
    expect(journaled).toEqual([
      expect.objectContaining({ verified: 'no-fault', reason: 'already_true' }),
    ]);
  });
});
