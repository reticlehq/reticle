/**
 * A request that has been in flight for a long time is a session-health fact.
 *
 * Both reporters on the hung-server issue said the same thing: a pending-request age in
 * `reticle_sessions` health would have been enough on its own. One sat on an RSC fetch stuck at
 * `status: "pending"` for 170+ seconds across many `act_and_wait`/`observe` calls, with
 * `routeChanges: 0` every time; the other had a Next dev server that accepted connections and never
 * sent a body. In both, Reticle held the evidence and never surfaced it, and the truth was
 * eventually established with `curl`.
 *
 * The verdict-level fix (route.server-pending) answers the caller who ASKED about a route. This
 * answers the caller who has not asked anything yet — it rides on the health envelope, so it reaches
 * an agent listing sessions before it drives at all.
 *
 * Omitted when there is nothing to say, like every other field on this envelope: a healthy session
 * costs zero extra bytes.
 */

import { describe, expect, it } from 'vitest';
import { EventType, HealthReason, NetInitiator, SESSION_HEALTH } from '@reticlehq/core';
import type { ReticleEvent } from '@reticlehq/core';
import { pendingNavigationMs, PENDING_NAVIGATION_NOTICE_MS } from './session-health.js';

const pending = (
  id: string,
  t: number,
  initiator?: NetInitiator,
  sessionId?: string,
  documentId?: string,
): ReticleEvent =>
  ({
    type: EventType.NET_PENDING,
    t,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(documentId === undefined ? {} : { documentId }),
    data: {
      id,
      url: '/dashboard?_rsc=abc',
      method: 'GET',
      ...(initiator === undefined ? {} : { initiator }),
    },
  }) as unknown as ReticleEvent;

const settled = (id: string, t: number): ReticleEvent =>
  ({ type: EventType.NET_REQUEST, t, data: { id, status: 200 } }) as unknown as ReticleEvent;

const heartbeat = (
  t: number,
  sessionId?: string,
  documentId?: string,
  reason: HealthReason | undefined = HealthReason.HEARTBEAT,
): ReticleEvent =>
  ({
    type: EventType.PAGE_HEALTH,
    t,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(documentId === undefined ? {} : { documentId }),
    data: {
      hidden: false,
      focused: true,
      ...(reason === undefined ? {} : { reason }),
    },
  }) as unknown as ReticleEvent;

const domActivity = (t: number, sessionId?: string, documentId?: string): ReticleEvent =>
  ({
    type: EventType.DOM_ADDED,
    t,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(documentId === undefined ? {} : { documentId }),
    data: { count: 1 },
  }) as unknown as ReticleEvent;

const routeChange = (t: number, sessionId?: string, documentId?: string): ReticleEvent =>
  ({
    type: EventType.ROUTE_CHANGE,
    t,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(documentId === undefined ? {} : { documentId }),
    data: { from: '/home', to: '/settings' },
  }) as unknown as ReticleEvent;

describe('a long-pending request is reported on session health', () => {
  it('reports the age of the OLDEST unsettled request', () => {
    const now = 20_000;
    const age = pendingNavigationMs([pending('a', 500), pending('b', 9_000)], now);
    expect(age, 'the oldest is the one that says the server is not answering').toBe(19_500);
  });

  it('says nothing when every request settled', () => {
    expect(pendingNavigationMs([pending('a', 500), settled('a', 800)], 20_000)).toBeUndefined();
  });

  /**
   * A deliberately slow endpoint is not a wedge, and this repo has one: the e2e battery runs its API
   * with `REFLECT_MS=6000`. At the 5s this shipped with, a healthy app with one slow route was
   * permanently non-nominal and carried a scary number on every result.
   */
  it('does not fire on an app with a legitimately slow endpoint', () => {
    expect(pendingNavigationMs([pending('slow', 0)], 6_000)).toBeUndefined();
  });

  it('still catches both cases it was built for', () => {
    // The two the reporters measured: 10.4s and 170s+. The first clears the bar by 400ms, which is
    // thin on purpose — the alternative is a bar low enough to fire on every slow endpoint, and a
    // field that fires on healthy sessions is a field agents learn to skip.
    expect(pendingNavigationMs([pending('a', 0)], 10_400)).toBe(10_400);
    expect(pendingNavigationMs([pending('a', 0)], 172_000)).toBe(172_000);
  });

  it('says nothing about a request that is merely in flight right now', () => {
    // A drive always has requests in the air. Reporting those would put a scary number on every
    // healthy session and train agents to ignore the field.
    const now = 1_000;
    expect(pendingNavigationMs([pending('a', 900)], now)).toBeUndefined();
    expect(PENDING_NAVIGATION_NOTICE_MS).toBeGreaterThan(0);
  });

  it('reports it the moment it crosses the threshold, not a tick later', () => {
    const start = 100;
    const now = start + PENDING_NAVIGATION_NOTICE_MS;
    expect(pendingNavigationMs([pending('a', start)], now)).toBe(PENDING_NAVIGATION_NOTICE_MS);
  });

  it('ignores a settled request that is older than an unsettled one', () => {
    // Order in the buffer is not the question; matching ids is.
    const age = pendingNavigationMs(
      [pending('old', 100), settled('old', 200), pending('stuck', 1_000)],
      30_000,
    );
    expect(age).toBe(29_000);
  });

  it('ignores a cancelled navigation when the same session sends later non-health events', () => {
    const age = pendingNavigationMs(
      [
        pending('nav-1', 100, NetInitiator.NAVIGATION, 's1', 'doc-1'),
        domActivity(500, 's1', 'doc-1'),
      ],
      20_000,
    );
    expect(age).toBeUndefined();
  });

  it('ignores a cancelled navigation when a later same-session non-health event lands in the same millisecond', () => {
    const age = pendingNavigationMs(
      [pending('nav-1', 100, NetInitiator.NAVIGATION), domActivity(100)],
      20_000,
    );
    expect(age).toBeUndefined();
  });

  it('ignores a cancelled navigation when the same session changes route', () => {
    const age = pendingNavigationMs(
      [
        pending('nav-1', 100, NetInitiator.NAVIGATION, 's1', 'doc-1'),
        routeChange(500, 's1', 'doc-1'),
      ],
      20_000,
    );
    expect(age).toBeUndefined();
  });

  it('ignores a pending navigation once a new document connects on the same session', () => {
    const age = pendingNavigationMs(
      [
        pending('nav-1', 100, NetInitiator.NAVIGATION, 's1', 'doc-1'),
        heartbeat(500, 's1', 'doc-2', HealthReason.INITIAL),
      ],
      20_000,
    );
    expect(age).toBeUndefined();
  });

  it('keeps an in-flight navigation pending while PAGE_HEALTH heartbeats arrive from a hung server', () => {
    const start = 100;
    const age = pendingNavigationMs(
      [
        pending('nav-1', start, NetInitiator.NAVIGATION, 's1', 'doc-1'),
        heartbeat(start + SESSION_HEALTH.HEARTBEAT_MS, 's1', 'doc-1'),
        heartbeat(start + 2 * SESSION_HEALTH.HEARTBEAT_MS, 's1', 'doc-1'),
        heartbeat(start + 3 * SESSION_HEALTH.HEARTBEAT_MS, 's1', 'doc-1'),
      ],
      20_000,
    );
    expect(age).toBe(19_900);
  });

  it('keeps an in-flight navigation pending when non-heartbeat PAGE_HEALTH events arrive on the same document', () => {
    const age = pendingNavigationMs(
      [
        pending('nav-1', 100, NetInitiator.NAVIGATION, 's1', 'doc-1'),
        heartbeat(500, 's1', 'doc-1', HealthReason.VISIBILITY),
        heartbeat(700, 's1', 'doc-1', undefined),
      ],
      20_000,
    );
    expect(age).toBe(19_900);
  });

  it('still reports an in-flight navigation with no later same-session events', () => {
    const age = pendingNavigationMs(
      [domActivity(50, 's1'), pending('nav-1', 100, NetInitiator.NAVIGATION, 's1')],
      20_000,
    );
    expect(age).toBe(19_900);
  });

  it('does not clear a navigation pending when later events belong to a different session', () => {
    const age = pendingNavigationMs(
      [pending('nav-1', 100, NetInitiator.NAVIGATION, 's1'), domActivity(500, 's2')],
      20_000,
    );
    expect(age).toBe(19_900);
  });

  it('does not clear a non-navigation pending request merely because later events arrived', () => {
    const age = pendingNavigationMs(
      [pending('req-1', 100, NetInitiator.FETCH, 's1'), domActivity(500, 's1')],
      20_000,
    );
    expect(age).toBe(19_900);
  });

  it('reports an older in-flight fetch after ignoring a cancelled navigation', () => {
    const age = pendingNavigationMs(
      [
        pending('nav-1', 100, NetInitiator.NAVIGATION, 's1'),
        pending('req-1', 2_000, NetInitiator.XHR, 's1'),
        domActivity(2_500, 's1'),
      ],
      20_000,
    );
    expect(age).toBe(18_000);
  });

  it('keeps an in-flight navigation pending when passive NET_DETAIL or background network events arrive', () => {
    const netDetail = {
      type: EventType.NET_DETAIL,
      t: 300,
      sessionId: 's1',
      documentId: 'doc-1',
      data: { url: 'https://app.test/other.csv', status: 200, headers: {} },
    } as unknown as ReticleEvent;
    const age = pendingNavigationMs(
      [
        pending('nav-1', 100, NetInitiator.NAVIGATION, 's1', 'doc-1'),
        netDetail,
        pending('bg-1', 400, NetInitiator.FETCH, 's1', 'doc-1'),
        settled('bg-1', 500),
      ],
      20_000,
    );
    expect(age).toBe(19_900);
  });
});
