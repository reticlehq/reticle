/**
 * A navigation the browser cancels leaves the old document connected (#2628).
 *
 * Clicking a cross-origin link, or a link the browser opens elsewhere, records a navigation
 * NET_PENDING. The browser then cancels the navigation: the page stays, no NET_REQUEST closes the
 * pending, and `pendingNavigationMs` grew on every health read. The document sending another event
 * after the pending is the evidence that it never left. The rule must stay narrow: a real fetch in
 * flight, or a navigation followed only by traffic from a different document, is still pending.
 */

import { describe, expect, it } from 'vitest';
import { EventType, NetInitiator, type ReticleEvent } from '@reticlehq/core';
import { pendingNavigationMs, PENDING_NAVIGATION_NOTICE_MS } from './session-health.js';

const LATER = PENDING_NAVIGATION_NOTICE_MS * 2;

const navigation = (documentId: string): ReticleEvent =>
  ({
    type: EventType.NET_PENDING,
    t: 0,
    documentId,
    data: {
      id: 'nav-1',
      method: 'GET',
      url: 'https://app.test/terms',
      initiator: NetInitiator.NAVIGATION,
    },
  }) as unknown as ReticleEvent;

const fetchPending = (documentId: string): ReticleEvent =>
  ({
    type: EventType.NET_PENDING,
    t: 0,
    documentId,
    data: { id: 'f-1', method: 'GET', url: 'https://app.test/api/feed' },
  }) as unknown as ReticleEvent;

const stillHere = (documentId: string, t = 100): ReticleEvent =>
  ({
    type: EventType.SIGNAL,
    t,
    documentId,
    data: { name: 'still-here' },
  }) as unknown as ReticleEvent;

describe('a cancelled navigation is not pending forever (#2628)', () => {
  it('forgets the navigation when the same document keeps sending events', () => {
    const events = [navigation('doc-a'), stillHere('doc-a')];

    expect(pendingNavigationMs(events, LATER)).toBeUndefined();
  });

  it('still counts a navigation nothing has explained', () => {
    expect(pendingNavigationMs([navigation('doc-a')], LATER)).toBe(LATER);
  });

  it('does not pardon a navigation followed by another document', () => {
    const events = [navigation('doc-a'), stillHere('doc-b')];

    expect(pendingNavigationMs(events, LATER)).toBe(LATER);
  });

  it('does not pardon a fetch when the document keeps sending events', () => {
    const events = [fetchPending('doc-a'), stillHere('doc-a')];

    expect(pendingNavigationMs(events, LATER)).toBe(LATER);
  });
});
