/**
 * The page tells the daemon when it keeps no error bodies (#2129).
 *
 * A body clause on a failed status is answerable by default. It is not when the app sets
 * `captureErrorBodies: false`, and the daemon can refuse that clause only if the page says so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageKind } from '@reticlehq/core';
import { Reticle } from './reticle.js';
import type { ReticleConnectOptions } from './connect-options.js';

class RecordingSocket {
  static readonly OPEN = 1;
  static last: RecordingSocket | undefined;
  readonly sent: Array<Record<string, unknown>> = [];
  readyState = 0;
  onopen: (() => void) | null = null;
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
}

describe('HELLO announces the error body setting', () => {
  const sdk = new Reticle();
  afterEach(() => {
    sdk.disconnect();
    vi.unstubAllGlobals();
  });

  function helloFor(options: ReticleConnectOptions): Record<string, unknown> | undefined {
    vi.stubGlobal('WebSocket', RecordingSocket);
    sdk.connect(options);
    RecordingSocket.last?.open();
    return RecordingSocket.last?.sent.find((m) => m['kind'] === MessageKind.HELLO);
  }

  it('says false when the app turned error bodies off', () => {
    expect(helloFor({ captureErrorBodies: false })).toMatchObject({ captureErrorBodies: false });
  });

  it('says true by default, because the page keeps them by default', () => {
    expect(helloFor({})).toMatchObject({ captureBodies: false, captureErrorBodies: true });
  });
});
