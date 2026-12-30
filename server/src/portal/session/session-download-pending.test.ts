/**
 * A click on a download link left `pendingNavigationMs` counting forever (#2649).
 *
 * The departure observer records a click on a link as a navigation NET_PENDING. When the server
 * answers with `Content-Disposition: attachment`, the browser saves a file instead of loading a new
 * document: the page stays, no NET_REQUEST ever closes the pending, and every later answer reported
 * a navigation that had been "pending" for longer and longer. An agent reads that as a hung app.
 *
 * Nothing is stuck there. These tests pin both halves of the fix: the health rule does not count a
 * navigation that became a download, and a navigation to a server that never answers still counts.
 */

import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import {
  DepartedNetField,
  EventType,
  MessageKind,
  NetInitiator,
  RETICLE_PROTOCOL_VERSION,
  URL_RAW,
  type HelloMessage,
  type ReticleEvent,
} from '@reticlehq/core';
import {
  healthNotices,
  MAX_NOTED_DOWNLOADS,
  noteDownload,
  pendingNavigationMs,
  PENDING_NAVIGATION_NOTICE_MS,
} from './session-health.js';
import { Session } from './session.js';

const FILE_URL = 'https://the-internet.herokuapp.com/download/report.csv';
const LATER = PENDING_NAVIGATION_NOTICE_MS * 2;

/** A click on a link, as the departure observer records it. */
const departure = (url: string, extra: Record<string, unknown> = {}): ReticleEvent =>
  ({
    type: EventType.NET_PENDING,
    t: 0,
    data: { id: 'nav-1', method: 'GET', url, initiator: NetInitiator.NAVIGATION, ...extra },
  }) as unknown as ReticleEvent;

/** A fetch the app made: a real in-flight request, not a departure. */
const fetchPending = (url: string): ReticleEvent =>
  ({
    type: EventType.NET_PENDING,
    t: 0,
    data: { id: 'f-1', method: 'GET', url },
  }) as unknown as ReticleEvent;

/** The driven browser's capture of a server-sent download (`download-capture.ts`). */
const attachmentDetail = (url: string): ReticleEvent =>
  ({
    type: EventType.NET_DETAIL,
    t: 50,
    data: {
      url,
      method: 'GET',
      status: 200,
      headers: { 'content-disposition': 'attachment; filename="report.csv"' },
      resourceType: 'document',
    },
  }) as unknown as ReticleEvent;

describe('a navigation that became a download is not a stuck request (#2649)', () => {
  it('still reports a navigation nothing has explained, which is the wedge the field is for', () => {
    expect(pendingNavigationMs([departure(FILE_URL)], LATER)).toBe(LATER);
  });

  it('does not count a request whose frame unloaded, since no answer can come (#1717)', () => {
    const sent = {
      ...departure('/api/save'),
      data: { id: 'f1-n1', method: 'POST', url: '/api/save', initiator: 'fetch' },
    };
    const unloaded = { ...sent, data: { ...sent.data, [DepartedNetField.PAGE_UNLOADED]: true } };
    expect(pendingNavigationMs([sent], LATER)).toBe(LATER);
    expect(pendingNavigationMs([unloaded], LATER)).toBeUndefined();
  });

  it('does not count it once the browser reported a download of that URL', () => {
    expect(pendingNavigationMs([departure(FILE_URL)], LATER, [FILE_URL])).toBeUndefined();
  });

  it('does not count it when the driven page captured the attachment response', () => {
    const events = [departure(FILE_URL), attachmentDetail(FILE_URL)];
    expect(pendingNavigationMs(events, LATER)).toBeUndefined();
  });

  it('does not count a click on an anchor that declared `download`', () => {
    expect(pendingNavigationMs([departure(FILE_URL, { download: true })], LATER)).toBeUndefined();
  });

  it('matches on the raw URL, because the page may redact the one it displays', () => {
    const redacted = departure('https://app.test/export?token=[redacted]', {
      [URL_RAW]: 'https://app.test/export?token=s3cret',
    });
    expect(
      pendingNavigationMs([redacted], LATER, ['https://app.test/export?token=s3cret']),
    ).toBeUndefined();
  });

  it('keeps counting a navigation to another URL that never answered', () => {
    const events = [departure('https://app.test/slow-page'), attachmentDetail(FILE_URL)];
    expect(pendingNavigationMs(events, LATER, [FILE_URL])).toBe(LATER);
  });

  it("never closes the app's own fetch because of someone else's download of the same URL", () => {
    expect(pendingNavigationMs([fetchPending(FILE_URL)], LATER, [FILE_URL])).toBe(LATER);
  });

  it('reads the downloads noted on the session it is given, and only those', () => {
    const noted = {};
    const other = {};
    noteDownload(noted, FILE_URL);
    expect(healthNotices([departure(FILE_URL)], LATER, undefined, noted)).toEqual({});
    expect(healthNotices([departure(FILE_URL)], LATER, undefined, other)).toEqual({
      pendingNavigationMs: LATER,
    });
    expect(healthNotices([departure(FILE_URL)], LATER, undefined)).toEqual({
      pendingNavigationMs: LATER,
    });
  });

  it('remembers a bounded number of downloads per session, newest kept', () => {
    const session = {};
    noteDownload(session, FILE_URL);
    for (let i = 0; i < MAX_NOTED_DOWNLOADS; i += 1) {
      noteDownload(session, `https://app.test/other-${String(i)}.csv`);
    }
    const newest = `https://app.test/other-${String(MAX_NOTED_DOWNLOADS - 1)}.csv`;
    expect(healthNotices([departure(newest)], LATER, undefined, session)).toEqual({});
    expect(healthNotices([departure(FILE_URL)], LATER, undefined, session)).toEqual({
      pendingNavigationMs: LATER,
    });
  });
});

const HELLO: HelloMessage = {
  kind: MessageKind.HELLO,
  protocolVersion: RETICLE_PROTOCOL_VERSION,
  sessionId: 'lease-1',
  url: 'https://the-internet.herokuapp.com/download',
  title: 'Downloads',
  adapters: [],
  hasCapabilities: false,
};

const fakeSocket = { send: (): void => {} } as unknown as WebSocket;

describe('a leased session told about a download stops reporting the click as pending', () => {
  it('reports the click as pending until the download is noted, and not after', () => {
    let now = 1_000;
    const session = new Session(HELLO, fakeSocket, () => now);
    session.pushEvent({ ...departure(FILE_URL), sessionId: session.id });
    now += LATER;
    expect(session.health().pendingNavigationMs).toBeGreaterThanOrEqual(LATER);

    noteDownload(session, FILE_URL);

    expect(session.health().pendingNavigationMs).toBeUndefined();
  });

  it('ignores an empty URL rather than closing anything with it', () => {
    let now = 1_000;
    const session = new Session(HELLO, fakeSocket, () => now);
    session.pushEvent({ ...departure(FILE_URL), sessionId: session.id });
    now += LATER;
    noteDownload(session, '');
    expect(session.health().pendingNavigationMs).toBeGreaterThanOrEqual(LATER);
  });
});
