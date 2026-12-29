/**
 * `reticle_assert` reads the actions of the last act sequence (#2273).
 *
 * Driven through a real bridge and the real tools. Two saves of one shape, asserted with
 * `net { count: 2 }`: after two actions that each saved once the verdict is `yes`, and after one
 * action that the app sent twice it is `duplicate-request`. The last pair runs a real
 * `reticle_act_sequence`, so the step starts come from the tool and not from the test.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  ContradictionKind,
  MessageKind,
  ACT_SEQ_FIELD,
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
/** The gap between an act command and the saves it causes; see sequenceThatSaves. */
const SAVE_AFTER_ACT_MS = 5;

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

/**
 * A tab whose fake browser answers `reticle_act_sequence` for real: each `act` on testid `a`,
 * `b`, ... sends `savesPerStep[i]` saves of one shape and a DOM change, then reports the act done.
 * The step starts come from the tool itself, not from the test.
 */
async function sequenceThatSaves(savesPerStep: readonly number[]): Promise<Bridge> {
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
  const testids = savesPerStep.map((_, i) => String.fromCharCode(97 + i));
  let saved = 0;
  // async: an act's saves go out a few ms after the act command arrives, and before its result.
  // A real write needs a round trip after the click, so a save never shares the millisecond of its
  // own step's start. Sent at once, it could, and its step was then a coin toss (#2804).
  const answer = async (raw: Buffer): Promise<void> => {
    const message = JSON.parse(raw.toString()) as {
      id?: string;
      name?: string;
      args?: { value?: string; ref?: string };
    };
    if (message.id === undefined) {
      return;
    }
    if ('query' === message.name) {
      const value = message.args?.value ?? '';
      send({
        kind: MessageKind.COMMAND_RESULT,
        id: message.id,
        ok: true,
        result: { elements: [{ ref: `r-${value}`, testid: value, role: 'button', name: value }] },
      });
      return;
    }
    let acted: number | undefined;
    if ('act' === message.name) {
      await sleep(SAVE_AFTER_ACT_MS);
      const step = testids.indexOf((message.args?.ref ?? '').replace(/^r-/, ''));
      acted = step + 1;
      for (let i = 0; i < (savesPerStep[step] ?? 0); i += 1) {
        saved += 1;
        send({
          kind: MessageKind.EVENT,
          event: {
            t: 0,
            type: 'net.request',
            sessionId: 'saves',
            data: {
              id: `s${String(saved)}`,
              method: 'POST',
              url: 'http://localhost:3000/api/profile/notification-preferences',
              status: 200,
              ok: true,
              [REQUEST_SHAPE_FIELD]: 'q1q2q3q4',
              // As the SDK does: the act the page ran last when the request was sent (#2818).
              [ACT_SEQ_FIELD]: step + 1,
            },
          },
        });
      }
      send({
        kind: MessageKind.EVENT,
        event: { t: 0, type: 'dom.added', sessionId: 'saves', data: { path: 'main > ul' } },
      });
    }
    send({
      kind: MessageKind.COMMAND_RESULT,
      id: message.id,
      ok: true,
      result: {
        ok: true,
        dispatched: true,
        settled: true,
        ...(acted === undefined ? {} : { [ACT_SEQ_FIELD]: acted }),
      },
    });
  };
  socket.on('message', (raw: Buffer) => {
    void answer(raw);
  });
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
  const deps = {
    sessions: bridge.sessions,
    recordings: new RecordingStore(),
    now: () => 0,
  } as unknown as ToolDeps;
  const tool = TOOLS.find((t) => t.name === ReticleTool.ACT_SEQUENCE);
  if (tool === undefined) {
    throw new Error('no act_sequence tool');
  }
  const out = (await tool.handler(deps, {
    sessionId: 'saves',
    steps: testids.map((testid) => ({ target: { testid }, action: 'click' })),
  })) as { completed?: number };
  expect(out.completed).toBe(savesPerStep.length);
  return bridge;
}

describe('a real two-step reticle_act_sequence, then reticle_assert with count: 2', () => {
  it('is yes when each step saved once (the two checkboxes of #2273)', async () => {
    const out = await assertNet(await sequenceThatSaves([1, 1]), { count: 2 });
    expect(kinds(out)).not.toContain(ContradictionKind.DUPLICATE_REQUEST);
    expect(out.verified).toBe('yes');
  });

  // #2818: the act number each step reported reaches the engine, so writes group by act.
  it('keeps the act number the page reported for each step', async () => {
    const bridge = await sequenceThatSaves([1, 1]);
    expect(bridge.sessions.resolve('saves').lastAct.actionActs()).toEqual([1, 2]);
  });

  it('is a duplicate-request when the first step saved twice and the second not at all', async () => {
    const out = await assertNet(await sequenceThatSaves([2, 0]), { count: 2 });
    expect(kinds(out)).toContain(ContradictionKind.DUPLICATE_REQUEST);
    expect(out.verified).not.toBe('yes');
  });
});
