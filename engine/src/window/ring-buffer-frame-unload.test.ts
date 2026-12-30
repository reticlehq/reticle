/**
 * #1717: a same-origin frame that unloads before its request is answered.
 *
 * The page stays, so its session stays, and the request is already on the record as sent. The SDK
 * sends that record again marked `pageUnloaded`. One request must stay one record, in the state that
 * #1944 gives a request of the page itself.
 */
import { describe, expect, it } from 'vitest';
import { DepartedNetField, EventType, PredicateKind, type ReticleEvent } from '@reticlehq/core';
import { evalNet, evalSettled } from '@/question/predicate/predicate-eval.js';
import { RingBuffer } from './ring-buffer.js';

const SAVE = '/api/save';
const ID = 'f1-n1';
const UNLOADED = { [DepartedNetField.PAGE_UNLOADED]: true };
const CARRIED = { [DepartedNetField.FROM_DEPARTED_DOCUMENT]: true };
const SAVE_POST = { kind: PredicateKind.NET, method: 'POST', urlContains: SAVE } as const;

function net(type: EventType, t: number, extra: Record<string, unknown> = {}): ReticleEvent {
  const data = { id: ID, method: 'POST', url: SAVE, initiator: 'fetch', ...extra };
  return { t, type, sessionId: 's', data };
}
const pending = (t: number, extra = {}): ReticleEvent => net(EventType.NET_PENDING, t, extra);
const answered = (t: number): ReticleEvent =>
  net(EventType.NET_REQUEST, t, { status: 200, ok: true, durationMs: 1 });

function held(...events: ReticleEvent[]): ReticleEvent[] {
  const buffer = new RingBuffer();
  for (const event of events) {
    buffer.push(event, event.t);
  }
  return buffer.since(0);
}
const settledAt = (events: ReticleEvent[], now: number): boolean =>
  evalSettled(events, { kind: PredicateKind.SETTLED, quietMs: 100 }, now).pass;

describe('a request whose frame unloaded before the answer (#1717)', () => {
  it('stays one record, at the time it was sent, marked pageUnloaded', () => {
    expect(held(pending(5), pending(50, UNLOADED))).toEqual([pending(5, UNLOADED)]);
  });

  it.each([{}, { ok: true }, { ok: false }, { status: 200 }, { count: 1 }, { count: 0 }])(
    'makes a net check with %o unknown, and says why',
    (clause) => {
      const r = evalNet(held(pending(5), pending(50, UNLOADED)), { ...SAVE_POST, ...clause });
      expect(r.pass).toBe(false);
      expect(r.inconclusive).toContain('unloaded');
      expect(r.assertion).toBe('net.page-unloaded');
    },
  );

  it('does not hold settled, which the request held before the unload', () => {
    expect(settledAt(held(pending(5)), 1_000)).toBe(false);
    expect(settledAt(held(pending(5), pending(50, UNLOADED)), 1_000)).toBe(true);
  });

  it('keeps the mark when the first record is not in the buffer', () => {
    expect(held(pending(50, UNLOADED))).toEqual([pending(50, UNLOADED)]);
  });

  it('marks only the newest record when a page that connected again reused the id', () => {
    const events = held(pending(1), answered(2), pending(5), pending(50, UNLOADED));
    expect(events).toEqual([pending(1), answered(2), pending(5, UNLOADED)]);
  });

  it('a record carried from another document never marks a live request with the same id', () => {
    const events = held(pending(5), pending(6, { ...UNLOADED, ...CARRIED }));
    expect(events).toHaveLength(2);
    expect(settledAt(events, 1_000)).toBe(false);
  });
});
