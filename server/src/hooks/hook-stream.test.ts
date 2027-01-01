/**
 * The events the control panel follows a run from: what a step says, and the stream it reads.
 *
 * A step's text is shown on the screen and sent to anything that reads the bus, so it must never
 * carry what was typed: a fill value can be a password.
 */
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOOK_STREAM_PANEL_PARAM,
  HOOK_STREAM_PATH,
  HookEvent,
  type HookPayload,
} from '@reticlehq/core/hooks';
import { ReticleCommand } from '@reticlehq/core';
import { emitHook, onHook, resetHooks } from './hook-bus.js';
import { emitStepHook, hudViewHook, stepText } from './hook-emit.js';
import { onPanelChange, panelConnected, startHookStream } from './hook-stream.js';

afterEach(() => resetHooks());

describe('stepText: what a step does, never what was typed', () => {
  it('names the action and the target, from its own name', () => {
    expect(stepText('reticle_act', { action: 'click', target: { text: 'Pay $96' } })).toBe(
      'click "Pay $96"',
    );
    expect(
      stepText('reticle_act', { action: 'click', target: { role: 'button', name: 'Save' } }),
    ).toBe('click "Save"');
    expect(stepText('reticle_act', { action: 'click', ref: 'e42' })).toBe('click e42');
    expect(stepText('reticle_act', { action: 'press', args: { text: 'Escape' } })).toBe(
      'press Escape',
    );
  });

  it('never carries a typed value', () => {
    const typed = 'hunter2-typed-value';
    for (const action of ['fill', 'type', 'insertText', 'select']) {
      const text = stepText('reticle_act', {
        action,
        target: { label: 'Password' },
        args: { value: typed, text: typed },
      });
      expect(text).not.toContain(typed);
    }
    expect(stepText('reticle_act', { action: 'type', ref: 'e3', args: { text: typed } })).toBe(
      'type e3',
    );
  });

  it('a sequence is its length', () => {
    expect(stepText('reticle_act', { steps: [{}, {}, {}] })).toBe('3 steps');
  });
});

describe('the events the panel reads', () => {
  it('a step carries its why, its session and where it is', () => {
    const got: HookPayload[] = [];
    onHook(HookEvent.STEP, (p) => got.push(p));
    emitStepHook(
      'reticle_act_and_wait',
      { action: 'click', target: { text: 'Pay' }, why: 'The receipt shows VAT' },
      { id: 's1', url: 'http://localhost:3000/checkout' },
    );
    expect(got[0]).toMatchObject({
      event: HookEvent.STEP,
      tool: 'reticle_act_and_wait',
      text: 'click "Pay"',
      why: 'The receipt shows VAT',
      sessionId: 's1',
      url: 'http://localhost:3000/checkout',
    });
  });

  it('an ask and a plan pushed to a tab are said on the bus; any other view is not', () => {
    const got: HookPayload[] = [];
    onHook(undefined, (p) => got.push(p));
    hudViewHook(
      ReticleCommand.ASK,
      { askId: 'a1', kind: 'choice', question: 'Which plan?', options: ['Monthly', 'Yearly'] },
      's1',
    );
    hudViewHook(ReticleCommand.AGENT_PLAN, { steps: ['Open checkout', 'Pay'] }, 's1');
    hudViewHook(ReticleCommand.FLOW_PROGRESS, { step: 2 }, 's1');
    expect(got.map((p) => p.event)).toEqual([HookEvent.ASK, HookEvent.PLAN]);
    expect(got[0]).toMatchObject({
      askId: 'a1',
      question: 'Which plan?',
      options: ['Monthly', 'Yearly'],
    });
  });
});

describe('the hook stream: the bus as server-sent events', () => {
  it('sends a new reader the events so far, then the new ones', async () => {
    const stream = startHookStream();
    emitHook({ event: HookEvent.TURN, at: 'x', state: 'active' });
    const server = http.createServer((req, res) => stream.serve(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const lines: string[] = [];
    const done = new Promise<void>((resolve) => {
      http.get(`http://127.0.0.1:${String(port)}${HOOK_STREAM_PATH}`, (res) => {
        expect(res.headers['content-type']).toBe('text/event-stream');
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          lines.push(...chunk.split('\n').filter((l) => l.startsWith('data: ')));
          if (2 <= lines.length) {
            res.destroy();
            resolve();
          }
        });
        // The reader is in: now a new event arrives live.
        setTimeout(() => emitHook({ event: HookEvent.TURN, at: 'y', state: 'ended' }), 20);
      });
    });
    await done;
    expect(lines.map((l) => (JSON.parse(l.slice(6)) as { state: string }).state)).toEqual([
      'active',
      'ended',
    ]);
    stream.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('keeps only the last events for a late reader', () => {
    const stream = startHookStream();
    for (let i = 0; i < 250; i += 1) {
      emitHook({ event: HookEvent.TURN, at: String(i), state: 'active' });
    }
    expect(stream.backlog()).toHaveLength(200);
    expect(stream.backlog()[0]?.at).toBe('50');
    stream.stop();
  });
});

/**
 * Asked for: one panel for a run. While a control panel reads the stream (`?panel=1`), the run is
 * shown there, so the pages stand down as they do for a desktop realm. A panel that goes away gives
 * the pages their HUD back.
 */
describe('a panel that reads the stream', () => {
  function reader(url: string) {
    const req = new EventEmitter() as EventEmitter & { url: string };
    req.url = url;
    const res = { writeHead: () => undefined, write: () => true, end: () => undefined };
    return { req, res };
  }

  it('is known while it reads, and gone when it closes; a plain reader is not a panel', () => {
    const stream = startHookStream();
    const seen: boolean[] = [];
    const off = onPanelChange((connected) => seen.push(connected));
    const plain = reader(HOOK_STREAM_PATH);
    stream.serve(plain.req as never, plain.res as never);
    expect(panelConnected()).toBe(false);
    const panel = reader(`${HOOK_STREAM_PATH}?${HOOK_STREAM_PANEL_PARAM}=1`);
    stream.serve(panel.req as never, panel.res as never);
    expect(panelConnected()).toBe(true);
    panel.req.emit('close');
    expect(panelConnected()).toBe(false);
    expect(seen).toEqual([true, false]);
    off();
    stream.stop();
  });
});
