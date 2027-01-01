import { describe, expect, it } from 'vitest';
import {
  EventType,
  NetInitiator,
  ROUTE_CHANGE_HOW_FIELD,
  ReticleTool,
  RouteChangeHow,
  Verified,
  VerifiedReason,
  type ReticleEvent,
} from '@reticlehq/core';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { createFakeSession } from '@/portal/session/fake-session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { TOOLS, type ToolDeps } from '@/surface/tools/tools.js';

/**
 * #2303: a write from the previous page made a check on the new page `evidence_incomplete`.
 *
 * The contradiction pass left the old write out, and reported only a read that the new page had
 * open. An open read does not stop a check that held. But the verdict then looked for an open write
 * in the full window, found the old page's POST, and answered `unknown`.
 *
 * A write that the state on screen can still depend on must keep the verdict at `unknown`.
 */
const APP = 'http://localhost';
const OLD_DOCUMENT = 'olddoc1';
const NEW_DOCUMENT = 'newdoc1';
/** When the last act started. A smaller `t` is before it. */
const LAST_ACT = 100;

function event(
  t: number,
  type: EventType,
  data: Record<string, unknown>,
  documentId = NEW_DOCUMENT,
): ReticleEvent {
  return { t, seq: t, type, sessionId: 'demo', documentId, data };
}

const openWrite = (t: number, documentId = NEW_DOCUMENT): ReticleEvent =>
  event(
    t,
    EventType.NET_PENDING,
    { id: 'write', method: 'POST', url: `${APP}/orders`, initiator: NetInitiator.FETCH },
    documentId,
  );

const openRead = event(130, EventType.NET_PENDING, {
  id: 'read',
  method: 'GET',
  url: `${APP}/api/feed`,
  initiator: NetInitiator.FETCH,
});

const dialogAdded = event(140, EventType.DOM_ADDED, { path: 'main > dialog' });

function routeChange(
  to: string,
  how: (typeof RouteChangeHow)[keyof typeof RouteChangeHow] = RouteChangeHow.PUSH,
): ReticleEvent {
  const url = new URL(to, APP);
  return event(120, EventType.ROUTE_CHANGE, {
    from: `${APP}/orders`,
    to: url.href,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    [ROUTE_CHANGE_HOW_FIELD]: how,
  });
}

/** Assert the dialog over the whole window, through the real tool. */
async function assertDialog(
  events: readonly ReticleEvent[],
  onScreen = true,
): Promise<Record<string, unknown>> {
  const session = createFakeSession({
    currentDocumentId: NEW_DOCUMENT,
    elapsed: () => 1000,
    eventsSince: (cursor) => events.filter((e) => e.t >= cursor),
    queryEvents: ({ since = 0 }) => Promise.resolve(events.filter((e) => e.t >= since)),
    command: () =>
      Promise.resolve({
        ok: true,
        kind: 'command_result' as const,
        id: 'match-1',
        result: onScreen
          ? {
              matched: true,
              count: 1,
              elements: [{ ref: 'e1', role: 'dialog', name: 'Invite', visible: true, states: [] }],
            }
          : { matched: false, count: 0, elements: [] },
      }),
  });
  session.lastAct.markActed(LAST_ACT, 'click', 1);
  const sessions: Partial<SessionManager> = { resolve: () => session };
  const assertTool = TOOLS.find((t) => t.name === ReticleTool.ASSERT);
  if (assertTool === undefined) {
    throw new Error('reticle_assert is not on the surface');
  }
  return (await assertTool.handler(
    { sessions, recordings: new RecordingStore(), now: () => 0 } as unknown as ToolDeps,
    {
      predicate: { kind: 'element', query: { by: 'role', value: 'dialog' } },
      since: 0,
      timeout_ms: 0,
    },
  )) as Record<string, unknown>;
}

describe('a request from the previous page (#2303)', () => {
  it('does not hold a check open when its document was replaced', async () => {
    const result = await assertDialog([openWrite(110, OLD_DOCUMENT), openRead, dialogAdded]);
    expect(result['verified']).toBe(Verified.YES);
    expect(result['verifiedReason']).toBe(VerifiedReason.PROVED);
  });

  it('does not hold a check open when a later act moved to a new route', async () => {
    const result = await assertDialog([
      openWrite(10),
      routeChange('/settings'),
      openRead,
      dialogAdded,
    ]);
    expect(result['verified']).toBe(Verified.YES);
    expect(result['verifiedReason']).toBe(VerifiedReason.PROVED);
  });
});

describe('a request that the current state can depend on (#2303)', () => {
  it('holds the check open when the act that changed the route sent it', async () => {
    const result = await assertDialog([
      openWrite(110),
      routeChange('/settings'),
      openRead,
      dialogAdded,
    ]);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.EVIDENCE_INCOMPLETE);
  });

  it('holds the check open when the page did not change after it', async () => {
    const result = await assertDialog([openWrite(10), openRead, dialogAdded]);
    expect(result['verified']).toBe(Verified.UNKNOWN);
  });

  it.each([
    ['an in-page anchor', routeChange('/orders#details')],
    ['a replace on the same path', routeChange('/orders?tab=2', RouteChangeHow.REPLACE)],
  ])('holds the check open after %s, which is not a new page', async (_name, change) => {
    const result = await assertDialog([openWrite(10), change, openRead, dialogAdded]);
    expect(result['verified']).toBe(Verified.UNKNOWN);
  });

  it('keeps a check that did not hold at unknown, not no', async () => {
    const result = await assertDialog(
      [openWrite(10), routeChange('/settings'), openRead, dialogAdded],
      false,
    );
    expect(result['pass']).toBe(false);
    expect(result['verified']).toBe(Verified.UNKNOWN);
    expect(result['verifiedReason']).toBe(VerifiedReason.WINDOW_CLOSED_EARLY);
  });
});
