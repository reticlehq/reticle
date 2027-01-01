/**
 * A click on a link to another origin (app.reticle.sh to www.reticle.sh) started a navigation that
 * never left the page: the browser cancelled it, or opened it in another window. The verdict said
 * "the page was torn down" while the tab was live. A page that is still connected did not leave.
 */
import { describe, expect, it } from 'vitest';
import { EventType, NetInitiator } from '@reticlehq/core';
import type { ReticleEvent } from '@reticlehq/core';
import { followLostObservation, NAVIGATION_FOLLOW_GRACE_MS } from './act-observation.js';
import type { Session } from '@/portal/session/session.js';

const LOGIN = 'http://app.test/login?__reticle_session=lease-1';

const DEPARTURE: ReticleEvent = {
  t: 10,
  type: EventType.NET_PENDING,
  sessionId: 'a',
  data: {
    id: 'nav-1',
    method: 'GET',
    url: 'http://other.test/terms',
    initiator: NetInitiator.NAVIGATION,
  },
};

/** A tab that started a navigation and is still connected on the same document. */
const stayed = {
  id: 'a',
  url: LOGIN,
  staleMs: () => 10,
  agentIdleMs: () => 500,
  elapsed: () => 0,
  command: () => Promise.reject(new Error('fake')),
  eventsSince: () => [DEPARTURE],
  onEvent: () => () => undefined,
  pushEvent: (_event: unknown) => undefined,
  socketOpen: () => true,
} as unknown as Session;

const clock = {
  now: (() => {
    let n = 0;
    return () => (n += 1_000);
  })(),
  sleep: () => Promise.resolve(),
};

describe('a navigation that started and did not leave the page', () => {
  it('keeps the failure, and does not call the page torn down', async () => {
    const out = await followLostObservation({
      sessions: { get: (id: string) => ('a' === id ? stayed : undefined), all: () => [stayed] },
      session: stayed,
      verdict: {
        pass: false,
        failureReason: "current route '/login', expected a route containing 'terms'",
      },
      since: 0,
      timeout: 5_000,
      predicateStarted: 0,
      failedFollowGraceMs: NAVIGATION_FOLLOW_GRACE_MS,
      reevaluate: () => Promise.resolve({ pass: true }),
      clock,
    });

    expect(out.followed).toBe(false);
    expect(out.verdict.pass).toBe(false);
    expect(out.verdict.observationLost).toBeUndefined();
    expect(out.verdict.failureReason).toContain("current route '/login'");
    expect(out.verdict.failureReason).toContain('did not leave');
  });
});
