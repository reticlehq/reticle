import { EventType, MessageKind, PEER_ADAPTER, TERMINAL_RUNTIME } from '@reticlehq/core';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import type { UiDriver } from '../driver.js';
import { connectPeer, nextLookMs } from './peer.js';

describe('nextLookMs', () => {
  it('looks at a small window as often as it was asked to', () => {
    expect(nextLookMs(250, 8)).toBe(250);
  });

  it('looks at a large window less often, so the looks take a tenth of the time at most', () => {
    expect(nextLookMs(250, 340)).toBe(3400);
  });
});

// Found in review: a terminal said it was the computer, so every reader showed it as one.
describe('what a peer says when it joins', () => {
  it('names the peer adapter, and the runtime it was given', async () => {
    const server = new WebSocketServer({ port: 0 });
    const port = (server.address() as { port: number }).port;
    const said: Record<string, unknown>[] = [];
    const heard = new Promise<void>((resolve) => {
      server.on('connection', (socket) => {
        socket.on('message', (data: Buffer) => {
          said.push(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
          if (said.some((m) => MessageKind.EVENT === m['kind'])) {
            resolve();
          }
        });
      });
    });
    const driver: UiDriver = {
      subject: () => ({ app: 'zsh', pid: 7 }),
      read: () => new Promise(() => undefined),
      reach: () => Promise.reject(new Error('not asked')),
      act: () => Promise.reject(new Error('not asked')),
    };
    const peer = connectPeer({
      url: `ws://127.0.0.1:${String(port)}`,
      sessionId: 'term-7',
      projectId: 'term-7',
      driver,
      runtime: TERMINAL_RUNTIME,
      now: () => 0,
    });
    await heard;
    peer.close();
    server.close();
    const hello = said.find((m) => MessageKind.HELLO === m['kind']);
    const health = said.find((m) => MessageKind.EVENT === m['kind'])?.['event'] as
      { type: string; data: Record<string, unknown> } | undefined;
    expect(hello?.['adapters']).toEqual([PEER_ADAPTER]);
    expect(health?.type).toBe(EventType.PAGE_HEALTH);
    expect(health?.data['runtime']).toBe(TERMINAL_RUNTIME);
  });
});
