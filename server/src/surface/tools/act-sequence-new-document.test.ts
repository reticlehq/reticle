/**
 * Agent feedback on a server-rendered app (ASP.NET Core MVC): `reticle_act` with two steps stopped
 * at step 1. The click on a link loaded a full new page, and the verdict was "unknown: session
 * disconnected (the page left)". The same click with `reticle_act_and_wait` gave "yes".
 *
 * `reticle_act_and_wait` follows the page's successor and asks the expectation there
 * (`followLostObservation`). The steps path did not: it graded the departed document and stopped.
 * Here session A's page leaves during step 1, and session B is the page that the click loaded.
 */
import { describe, expect, it, vi } from 'vitest';

const { waitForPredicate } = vi.hoisted(() => ({ waitForPredicate: vi.fn() }));
vi.mock('@reticlehq/engine/question/predicate/predicate.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  waitForPredicate,
}));
vi.mock('@/features/visual/step-shots.js', () => ({
  takeStepShot: () => Promise.resolve(undefined),
}));

import { LastAct } from '@/portal/session/last-act.js';
import { ReticleTool, SessionState } from '@reticlehq/core';
import type { CommandResult } from '@reticlehq/core';
import { TOOLS, type ToolDeps } from './tools.js';
import { BaselineStore } from '@/memory/project/baselines.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { FlowStore } from '@/language/flows/flows.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { AnnotationStore } from '@/language/flows/stores/annotation-store.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';

const ROOT = '/tmp/reticle-act-sequence-new-document/.reticle';

function fakeSession(id: string, url: string, acts: string[], leavesOnAct = false): Session {
  const stub: Partial<Session> = {
    id,
    url,
    elapsed: () => 0,
    lostSince: () => false,
    lastAct: new LastAct(),
    beginAction: () => 'a1',
    finishAction: () => undefined,
    command: (name: string): Promise<CommandResult> => {
      if ('act' === name) {
        acts.push(id);
      }
      // The page unloads before it can answer the click that unloaded it.
      if ('act' === name && leavesOnAct) {
        return Promise.reject(new Error('session disconnected'));
      }
      return Promise.resolve({
        kind: 'command_result',
        id: 'c',
        ok: true,
        result: { dispatched: true, settled: true, settleReason: null },
      });
    },
    health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
    throttled: () => false,
    getState: () => SessionState.ACTIVE,
    drainInbox: () => [],
    inboxSize: () => 0,
    takeSessionLease: () => undefined,
    ageWarning: () => undefined,
    eventsSince: () => [],
    onEvent: () => () => undefined,
    pushEvent: () => undefined,
    staleMs: () => 100,
    agentIdleMs: () => 500,
  };
  return stub as Session;
}

function deps(first: Session, next: Session): ToolDeps {
  // The departed page leaves the registry; the page it loaded takes the same id, as a reconnect does.
  const sessions: Partial<SessionManager> = {
    resolve: () => first,
    get: (id: string) => (id === first.id ? next : undefined),
    all: () => [next],
    list: () => [] as ReturnType<SessionManager['list']>,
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

describe('reticle_act { steps } across a full page load', () => {
  it('follows the new document, grades the step there, and runs the next step on it', async () => {
    const acts: string[] = [];
    const a = fakeSession('tab-1', 'http://localhost:5000/', acts);
    const b = fakeSession('tab-1', 'http://localhost:5000/Orders', acts);
    waitForPredicate.mockImplementation((session: Session) =>
      Promise.resolve(
        session === a
          ? { pass: false, observationLost: true, failureReason: 'session disconnected' }
          : { pass: true },
      ),
    );
    const tool = TOOLS.find((t) => t.name === ReticleTool.ACT_SEQUENCE);
    const result = (await tool?.handler(deps(a, b), {
      steps: [
        { ref: 'e1', action: 'click', expect: { kind: 'route', path: '/Orders' } },
        // A route the click moves to: '/Orders' is already true before it, so it would prove nothing.
        { ref: 'e2', action: 'click', expect: { kind: 'route', path: '/Orders/1' } },
      ],
    })) as { verified?: string; steps?: unknown[] };
    expect(result.verified).toBe('yes');
    // Step 1 ran on the page that left, and step 2 on the page that the click loaded.
    expect(acts).toEqual(['tab-1', 'tab-1']);
    expect(waitForPredicate.mock.calls.map(([s]) => s === b)).toEqual([false, true, true]);
  });

  it('follows the new document when the page leaves before it answers the click', async () => {
    const acts: string[] = [];
    const a = fakeSession('tab-1', 'http://localhost:5000/', acts, true);
    const b = fakeSession('tab-1', 'http://localhost:5000/Orders', acts);
    waitForPredicate.mockReset();
    waitForPredicate.mockImplementation((session: Session) =>
      Promise.resolve(
        session === a
          ? { pass: false, observationLost: true, failureReason: 'session disconnected' }
          : { pass: true },
      ),
    );
    const tool = TOOLS.find((t) => t.name === ReticleTool.ACT_SEQUENCE);
    const result = (await tool?.handler(deps(a, b), {
      steps: [
        // No expect: the click only moves to the next page, and the next step runs there.
        { ref: 'e1', action: 'click' },
        { ref: 'e2', action: 'click', expect: { kind: 'route', path: '/Orders/1' } },
      ],
    })) as { verified?: string };
    expect(result.verified).toBe('yes');
    expect(waitForPredicate.mock.calls.map(([s]) => s === b)).toEqual([true]);
  });
});
