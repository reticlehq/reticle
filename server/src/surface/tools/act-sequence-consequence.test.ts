/**
 * A batch step gets the same consequence checks `reticle_act_and_wait` runs after one action (#2198).
 *
 * A step used to hand the contradiction hunter only the page origin and its own `expect`. The rules
 * that need the action verb, the target's own mutation count, the earlier events of the session, the
 * current document or the proof a held declaration gives were silent in `reticle_act { steps }`:
 * a dead click reported no finding, a declared route that held beside no render was accused of
 * `route-rendered-nothing`, and a background read that already failed before the step was blamed on
 * the step. The opt-in screen/request advisory did not run on the step either.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  EventType,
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

const ROOT = '/tmp/reticle-act-sequence-consequence/.reticle';
const APP_URL = 'http://localhost:4312/compose';

interface FakePage {
  session: Session;
  push: (type: EventType, data: Record<string, unknown>) => ReticleEvent;
  advance: (ms: number) => void;
}

/** A session whose `act` command runs `onAct`, with one app origin and a controllable clock. */
function fakePage(
  onAct: (push: FakePage['push'], page: FakePage) => void,
  options: {
    initial?: ReticleEvent[];
    command?: (name: string, args: Record<string, unknown>) => Promise<CommandResult>;
    /** Extra fields merged into the `act` command result, such as a measured effect block. */
    result?: Record<string, unknown>;
  } = {},
): FakePage {
  let clock = 100;
  const events: ReticleEvent[] = [...(options.initial ?? [])];
  const listeners = new Set<(event: ReticleEvent) => void>();
  const page: FakePage = {
    session: undefined as unknown as Session,
    push: (type, data) => {
      const event = { t: clock, type, sessionId: 's1', data } as ReticleEvent;
      events.push(event);
      for (const listener of listeners) {
        listener(event);
      }
      return event;
    },
    advance: (ms) => {
      clock += ms;
    },
  };
  const command = (name: string, args: Record<string, unknown> = {}): Promise<CommandResult> => {
    if (ReticleCommand.ACT === name) {
      page.advance(10);
      onAct(page.push, page);
      return Promise.resolve({
        kind: 'command_result',
        id: 'c',
        ok: true,
        result: {
          ref: 'e1',
          action: 'click',
          dispatched: true,
          settled: true,
          settleReason: null,
          ...options.result,
        },
      });
    }
    if (ReticleCommand.MATCH === name) {
      const query = (args['query'] ?? {}) as Record<string, unknown>;
      const role = query['role'];
      const elements =
        'textbox' === role
          ? [{ ref: 'e9', attrs: { name: 'email' }, value: 'shown@example.com' }]
          : [];
      return Promise.resolve({
        kind: 'command_result',
        id: 'c',
        ok: true,
        result: { elements },
      });
    }
    return options.command
      ? options.command(name, args)
      : Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result: {} });
  };
  const stub: Partial<Session> = {
    id: 's1',
    url: APP_URL,
    elapsed: () => clock,
    lastAct: new LastAct(),
    beginAction: () => 'a0',
    finishAction: () => undefined,
    recordAction: () => 'a1',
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
  page.session = stub as Session;
  return page;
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

type Answer = {
  verified: string;
  steps: { held?: boolean; contradictions?: { kind: string }[] }[];
};

async function run(session: Session, steps: Record<string, unknown>[]): Promise<Answer> {
  if (sequence === undefined) {
    throw new Error('no act_sequence tool');
  }
  return (await sequence.handler(depsFor(session), { steps, timeout_ms: 2000 })) as Answer;
}

const kindsOf = (answer: Answer, index = 0): string[] =>
  answer.steps[index]?.contradictions?.map((c) => c.kind) ?? [];

describe('consequence checks on a batch step (#2198)', () => {
  afterEach(() => {
    delete process.env['RETICLE_SCREEN_REQUEST_CHECK'];
  });

  it('reports a click step that moved no channel as action-had-no-effect', async () => {
    const page = fakePage(() => undefined);
    const answer = await run(page.session, [{ ref: 'e1', action: 'click' }]);
    expect(kindsOf(answer)).toContain('action-had-no-effect');
  });

  it('measures the target subtree instead of the whole page when the window moved elsewhere', async () => {
    const page = fakePage(
      (push) => {
        // Ambient churn outside the target, and no change measured inside it.
        push(EventType.DOM_TEXT, { text: 'background ticker' });
      },
      { result: { effect: { domMutatedWithin: 0 } } },
    );
    const answer = await run(page.session, [{ ref: 'e1', action: 'click' }]);
    expect(kindsOf(answer)).toContain('action-had-no-effect');
  });

  it('leaves a poll that already failed before the step out of read-server-fault', async () => {
    const pollUrl = 'http://localhost:4312/api/poll';
    const before: ReticleEvent[] = [
      {
        t: 5,
        type: EventType.NET_REQUEST,
        sessionId: 's1',
        data: { id: 'old', method: 'GET', url: pollUrl, status: 500, ok: false },
      },
    ];
    const page = fakePage(
      (push) => {
        push(EventType.NET_REQUEST, {
          id: 'new',
          method: 'GET',
          url: pollUrl,
          status: 500,
          ok: false,
        });
        push(EventType.SIGNAL, { name: 'refreshed' });
      },
      { initial: before },
    );
    const answer = await run(page.session, [
      { ref: 'e1', action: 'click', expect: { kind: 'signal', name: 'refreshed' } },
    ]);
    expect(answer.steps[0]?.held).toBe(true);
    expect(kindsOf(answer)).not.toContain('read-server-fault');
  });

  it('runs the opt-in screen/request advisory on a batch step', async () => {
    process.env['RETICLE_SCREEN_REQUEST_CHECK'] = '1';
    const page = fakePage((push) => {
      push(EventType.DOM_TEXT, { text: 'Saved' });
      push(EventType.SIGNAL, { name: 'saved' });
      push(EventType.NET_REQUEST, {
        id: 'r1',
        method: 'POST',
        url: 'http://localhost:4312/api/save',
        status: 200,
        ok: true,
        requestBody: JSON.stringify({ email: 'typed@example.com' }),
      });
    });
    const answer = await run(page.session, [
      { ref: 'e1', action: 'click', expect: { kind: 'signal', name: 'saved' } },
    ]);
    expect(kindsOf(answer)).toContain('screen-request-mismatch');
    expect(answer.verified).toBe('yes');
  });
});
