/**
 * `reticle_assert` reads the actions of the last act sequence (#2273).
 *
 * Driven through a real bridge and the real tool. Two saves of one shape, asserted with
 * `net { count: 2 }`: after two actions that each saved once the verdict is `yes`, and after one
 * action that the app sent twice it is `duplicate-request`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  ContradictionKind,
  MessageKind,
  REQUEST_SHAPE_FIELD,
  RETICLE_WS_PATH,
  ReticleTool,
} from '@reticlehq/core';
import { RecordingStore } from '@/language/flows/recording/tape/recordings.js';
import { TOOLS, type ToolDeps } from '@/surface/tools/tools.js';
import { Bridge } from '@/portal/bridge/bridge.js';

const bridges: Bridge[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) {
    s.close();
  }
  for (const b of bridges.splice(0)) {
    await b.close();
  }
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A tab that saved the same preferences shape twice. With `sequence`, a second action starts
 * between the two saves, as a two-step act sequence records it; without, one click caused both.
 */
async function savedTwice(sequence: boolean): Promise<Bridge> {
  const bridge = new Bridge({ port: 0 });
  bridges.push(bridge);
  const port = await bridge.ready;
  const socket = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${String(port)}${RETICLE_WS_PATH}`, {
      origin: 'http://localhost',
    });
    sockets.push(s);
    s.once('open', () => resolve(s));
    s.once('error', reject);
  });
  const send = (message: Record<string, unknown>): void => socket.send(JSON.stringify(message));
  send({
    kind: MessageKind.HELLO,
    protocolVersion: 1,
    sessionId: 'saves',
    url: 'http://localhost:3000/',
    title: 'saves',
    adapters: [],
    hasCapabilities: false,
  });
  for (let i = 0; i < 100 && 0 === bridge.sessions.count(); i += 1) {
    await sleep(10);
  }
  const session = bridge.sessions.get('saves');
  if (session === undefined) {
    throw new Error('no session');
  }
  const starts: number[] = [0];
  for (const id of ['r1', 'r2']) {
    if ('r2' === id) {
      await sleep(20);
      starts.push(session.elapsed());
      await sleep(20);
    }
    const before = session.eventsSince(0).length;
    send({
      kind: MessageKind.EVENT,
      event: {
        t: 10,
        type: 'net.request',
        sessionId: 'saves',
        data: {
          id,
          method: 'POST',
          url: 'http://localhost:3000/api/profile/notification-preferences',
          status: 200,
          ok: true,
          [REQUEST_SHAPE_FIELD]: 'q1q2q3q4',
        },
      },
    });
    for (let i = 0; i < 100 && session.eventsSince(0).length === before; i += 1) {
      await sleep(10);
    }
  }
  send({
    kind: MessageKind.EVENT,
    event: { t: 60, type: 'dom.added', sessionId: 'saves', data: { path: 'main > ul' } },
  });
  for (let i = 0; i < 100 && session.eventsSince(0).length < 3; i += 1) {
    await sleep(10);
  }
  session.lastAct.markActed(0, 'click', undefined);
  if (sequence) {
    session.lastAct.markActionStarts(starts);
  }
  return bridge;
}

async function assertNet(
  bridge: Bridge,
  net: Record<string, unknown>,
  predicate: Record<string, unknown> = {
    kind: 'net',
    method: 'POST',
    urlContains: '/notification-preferences',
    ...net,
  },
) {
  const deps = {
    sessions: bridge.sessions,
    recordings: new RecordingStore(),
    now: () => 0,
  } as unknown as ToolDeps;
  const tool = TOOLS.find((t) => t.name === ReticleTool.ASSERT);
  if (tool === undefined) {
    throw new Error('no assert tool');
  }
  return (await tool.handler(deps, {
    predicate,
    since: 0,
    sessionId: 'saves',
  })) as { verified?: string; contradictions?: { kind: string }[] };
}

const kinds = (out: { contradictions?: { kind: string }[] }): string[] =>
  out.contradictions?.map((c) => c.kind) ?? [];

describe('two saves of one shape, asserted with count: 2', () => {
  it('are yes after a sequence of two actions that each saved once', async () => {
    const out = await assertNet(await savedTwice(true), { count: 2 });
    expect(kinds(out)).not.toContain(ContradictionKind.DUPLICATE_REQUEST);
    expect(out.verified).toBe('yes');
  });

  it('are a duplicate-request after one action that the app sent twice', async () => {
    const out = await assertNet(await savedTwice(false), { count: 2 });
    expect(kinds(out)).toContain(ContradictionKind.DUPLICATE_REQUEST);
    expect(out.verified).not.toBe('yes');
  });
});
