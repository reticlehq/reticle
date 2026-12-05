/**
 * #2629: A lease stamps `?__reticle_session=lease-…` on the initial URL. When the app redirects to
 * its sign-in page, it captures `location` in its return parameter (`/login?next=%2F%3F__reticle_session%3D…`)
 * and carries the marker back after sign-in.
 *
 * The SDK reads the marker, persists it in `sessionStorage`, and strips `__reticle_session` from
 * `location` via `history.replaceState` before observers install or the app runs its redirect.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageKind, RETICLE_SESSION_STORAGE_KEY, RETICLE_URL_PARAM } from '@reticlehq/core';
import { Reticle } from './reticle.js';

class RecordingSocket {
  static readonly OPEN = 1;
  static last: RecordingSocket | undefined;
  readonly sent: Array<Record<string, unknown>> = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    RecordingSocket.last = this;
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = RecordingSocket.OPEN;
    this.onopen?.();
  }
  hellos(): Array<Record<string, unknown>> {
    return this.sent.filter((m) => m['kind'] === MessageKind.HELLO);
  }
}

describe('the browser SDK strips __reticle_session from location after reading it (#2629)', () => {
  const sdk = new Reticle();

  afterEach(() => {
    sdk.disconnect();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
    window.sessionStorage.clear();
  });

  it('removes __reticle_session and __reticle_project while keeping other params and hash', () => {
    vi.stubGlobal('WebSocket', RecordingSocket);
    window.history.replaceState(
      null,
      '',
      `/dashboard?tab=billing&${RETICLE_URL_PARAM.SESSION}=lease-1&${RETICLE_URL_PARAM.PROJECT}=acme&view=grid#top`,
    );

    sdk.connect({ present: false });

    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/dashboard?tab=billing&view=grid#top',
    );
    expect(window.sessionStorage.getItem(RETICLE_SESSION_STORAGE_KEY)).toBe('lease-1');

    // App redirect building a return URL must not capture __reticle_session or __reticle_project.
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    expect(decodeURIComponent(next)).toBe('/dashboard?tab=billing&view=grid');
    expect(next).not.toContain(RETICLE_URL_PARAM.SESSION);
    expect(next).not.toContain(RETICLE_URL_PARAM.PROJECT);

    const socket = RecordingSocket.last;
    if (socket === undefined) {
      throw new Error('connect() opened no socket');
    }
    socket.open();
    const hello = socket.hellos().at(-1);
    expect(hello?.['sessionId']).toBe('lease-1');
    expect(hello?.['projectId']).toBe('acme');
    expect(String(hello?.['url'])).not.toContain(RETICLE_URL_PARAM.SESSION);
    expect(String(hello?.['url'])).not.toContain(RETICLE_URL_PARAM.PROJECT);
  });

  it('keeps __reticle_session when sessionStorage fails to persist the id', () => {
    vi.stubGlobal('WebSocket', RecordingSocket);
    window.history.replaceState(
      null,
      '',
      `/private?${RETICLE_URL_PARAM.SESSION}=lease-store-fail&${RETICLE_URL_PARAM.PROJECT}=acme`,
    );
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    sdk.connect({ present: false });

    const params = new URLSearchParams(window.location.search);
    expect(params.get(RETICLE_URL_PARAM.SESSION)).toBe('lease-store-fail');
    expect(params.get(RETICLE_URL_PARAM.PROJECT)).toBe('acme');
  });

  it('leaves a clean path when __reticle_session was the only query param', () => {
    vi.stubGlobal('WebSocket', RecordingSocket);
    window.history.replaceState(null, '', `/private?${RETICLE_URL_PARAM.SESSION}=lease-2`);

    sdk.connect({ present: false });

    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/private',
    );
    expect(window.sessionStorage.getItem(RETICLE_SESSION_STORAGE_KEY)).toBe('lease-2');
  });

  it('still connects under the lease id when history.replaceState throws SecurityError', () => {
    vi.stubGlobal('WebSocket', RecordingSocket);
    window.history.replaceState(null, '', `/?${RETICLE_URL_PARAM.SESSION}=lease-3`);
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    expect(() => sdk.connect({ present: false })).not.toThrow();

    const socket = RecordingSocket.last;
    if (socket === undefined) {
      throw new Error('connect() opened no socket');
    }
    socket.open();
    expect(socket.hellos().at(-1)?.['sessionId']).toBe('lease-3');
    expect(window.sessionStorage.getItem(RETICLE_SESSION_STORAGE_KEY)).toBe('lease-3');
  });

  it('keeps __reticle_session when the app pinned its own session id so the lease still correlates', () => {
    vi.stubGlobal('WebSocket', RecordingSocket);
    window.history.replaceState(null, '', `/?${RETICLE_URL_PARAM.SESSION}=lease-4`);

    sdk.connect({ session: 'next-smoke', present: false });

    expect(new URLSearchParams(window.location.search).get(RETICLE_URL_PARAM.SESSION)).toBe(
      'lease-4',
    );
    const socket = RecordingSocket.last;
    if (socket === undefined) {
      throw new Error('connect() opened no socket');
    }
    socket.open();
    const hello = socket.hellos().at(-1);
    expect(hello?.['sessionId']).toBe('next-smoke');
    expect(String(hello?.['url'])).toContain(`${RETICLE_URL_PARAM.SESSION}=lease-4`);
  });
});
