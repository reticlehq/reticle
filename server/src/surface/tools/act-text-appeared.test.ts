/**
 * `act_and_wait` waits for in-flight requests, then re-reads a text check. A toast that showed
 * and hid in that window made the default check fail, while `effect.appeared` still listed the
 * text (#2328). The `appeared: true` form holds for that toast.
 */

import { describe, expect, it } from 'vitest';
import {
  EventType,
  ReticleCommand,
  ReticleTool,
  SessionState,
  Verified,
  type CommandResult,
  type ReticleEvent,
} from '@reticlehq/core';
import { LastAct } from '@/portal/session/last-act.js';
import { BaselineStore } from '@/memory/project/baselines.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { FlowStore } from '@/language/flows/flows.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import { AnnotationStore } from '@/language/flows/stores/annotation-store.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { TOOLS, type ToolDeps } from './tools.js';
import { durablePart, revertedAfterMatch } from './act/durable.js';

const NOW = 1000;
const TOAST = 'Saved';
const ROOT = '/tmp/reticle-test/.reticle';

function toastPage(matchShowsToast: () => boolean): ToolDeps {
  let acted = false;
  const events: ReticleEvent[] = [
    {
      type: EventType.DOM_ADDED,
      t: NOW,
      data: { role: 'status', name: TOAST },
    } as unknown as ReticleEvent,
    {
      type: EventType.DOM_TEXT,
      t: NOW,
      data: { text: TOAST },
    } as unknown as ReticleEvent,
    {
      type: EventType.DOM_REMOVED,
      t: NOW,
      data: { role: 'status', name: TOAST },
    } as unknown as ReticleEvent,
  ];
  const command = (name: string): Promise<CommandResult> => {
    if (ReticleCommand.MATCH === name) {
      const shown = acted && matchShowsToast();
      return Promise.resolve({
        kind: 'command_result',
        id: 'm',
        ok: true,
        result: shown
          ? {
              matched: true,
              count: 1,
              elements: [
                { ref: 'e9', role: 'status', name: TOAST, text: TOAST, states: [], visible: true },
              ],
            }
          : { matched: false, count: 0, elements: [] },
      });
    }
    if (ReticleCommand.ACT === name) {
      acted = true;
    }
    return Promise.resolve({
      kind: 'command_result',
      id: 'c',
      ok: true,
      result: {
        dispatched: true,
        settled: true,
        effect: { domMutatedWithin: 2, appeared: TOAST },
      },
    });
  };
  const stub: Partial<Session> = {
    id: 'demo',
    url: 'http://localhost:5173/form',
    elapsed: () => NOW,
    lastAct: new LastAct(),
    beginAction: () => 'a1',
    finishAction: () => undefined,
    recordAction: () => 'a1',
    command,
    queryEvents: () => Promise.resolve(acted ? events : []),
    eventsSince: () => (acted ? events : []),
    bufferHealth: () => ({ total: 10, dropped: 0 }),
    lostSince: () => false,
    blindSpots: () => ({}),
    health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
    throttled: () => false,
    getState: () => SessionState.ACTIVE,
    drainInbox: () => [],
    inboxSize: () => 0,
    onEvent: () => () => undefined,
    ambientCounts: () => ({}),
  };
  const sessions: Partial<SessionManager> = { resolve: () => stub as Session };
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

async function actAndWait(deps: ToolDeps, until: unknown): Promise<Record<string, unknown>> {
  const found = TOOLS.find((t) => t.name === ReticleTool.ACT_AND_WAIT);
  if (found === undefined) {
    throw new Error('act_and_wait is not on the surface');
  }
  return (await found.handler(deps, {
    ref: 'e1',
    action: 'click',
    until,
    timeout_ms: 400,
  })) as Record<string, unknown>;
}

describe('act_and_wait and a toast that showed and hid (#2328)', () => {
  it('the default text until does not pass after the toast hid', async () => {
    const r = await actAndWait(
      toastPage(() => false),
      { kind: 'text', contains: TOAST },
    );
    expect(r['verified']).not.toBe(Verified.YES);
    const effect = r['effect'] as { effect?: { appeared?: string } };
    expect(effect.effect?.appeared).toBe(TOAST);
  });

  it('appeared: true passes after the toast hid, and the act result listed the text', async () => {
    const r = await actAndWait(
      toastPage(() => false),
      {
        kind: 'text',
        contains: TOAST,
        appeared: true,
      },
    );
    expect(r['verified']).toBe(Verified.YES);
    const effect = r['effect'] as { effect?: { appeared?: string } };
    expect(effect.effect?.appeared).toBe(TOAST);
  });

  it('appeared: true still passes when the toast showed during the wait and hid before the re-read', async () => {
    let reads = 0;
    const r = await actAndWait(
      toastPage(() => {
        reads += 1;
        return 1 === reads;
      }),
      { kind: 'text', contains: TOAST, appeared: true },
    );
    expect(r['verified']).toBe(Verified.YES);
  });

  it('revertedAfterMatch does not treat a gone toast as a revert when the check asked for appeared', async () => {
    const session = {
      command: () =>
        Promise.resolve({
          kind: 'command_result' as const,
          id: 'm',
          ok: true,
          result: { matched: false, count: 0, elements: [] },
        }),
      eventsSince: () => [],
      onEvent: () => () => undefined,
      elapsed: () => 0,
    };
    expect(durablePart({ kind: 'text', contains: TOAST, appeared: true })).toBeUndefined();
    expect(
      await revertedAfterMatch(
        session,
        { kind: 'text', contains: TOAST, appeared: true },
        0,
        undefined,
      ),
    ).toBeUndefined();
  });
});
