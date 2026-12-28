/**
 * A request the page cancelled itself does not contradict a verdict (#2789).
 *
 * An agent pressed Stop. The app aborted its POST and showed "Stopped", and the verdict was `no`
 * (`ui-advanced-request-failed`). A write that really failed in the same window must still count.
 */
import { describe, expect, it } from 'vitest';
import {
  ContradictionKind,
  EventType,
  NET_CANCELLED_FIELD,
  PredicateKind,
  type Predicate,
  type ReticleEvent,
} from '@reticlehq/core';
import { declaredExpectations } from '@/question/declared.js';
import { evalNet } from '@/question/predicate/predicate-eval.js';
import { findContradictions } from './contradictions.js';

const GENERATE = '/api/generate';
const ORDERS = '/api/orders';
const ABORTED = 'The user aborted a request.';

let seq = 0;
function ev(type: EventType, data: Record<string, unknown>): ReticleEvent {
  seq += 1;
  return { t: seq * 10, seq, type, sessionId: 's', data };
}
const answer = (url: string, status: number, extra: Record<string, unknown> = {}): ReticleEvent =>
  ev(EventType.NET_REQUEST, {
    id: `n${String(seq)}`,
    method: 'POST',
    url,
    status,
    ok: status >= 200 && status < 400,
    ...extra,
  });
const cancelled = (url = GENERATE): ReticleEvent =>
  answer(url, 0, { error: ABORTED, [NET_CANCELLED_FIELD]: true });
const dropped = (url = GENERATE): ReticleEvent => answer(url, 0, { error: 'Failed to fetch' });
const shown = (text: string): ReticleEvent => ev(EventType.DOM_TEXT, { text });

const kindsOf = (...events: ReticleEvent[]): string[] =>
  findContradictions(events, { action: 'click', actionSince: 0, mutatedWithin: 1 }).map(
    (c) => c.kind,
  );

describe('a cancelled write', () => {
  it('does not contradict the screen that says it stopped', () => {
    expect(kindsOf(cancelled(), shown('Stopped'))).toEqual([]);
  });

  it('does not contradict a signal that says the stop worked', () => {
    expect(
      kindsOf(cancelled(), ev(EventType.SIGNAL, { name: 'generate:stopped' }), shown('Stopped')),
    ).toEqual([]);
  });

  it('is not half of a double submit when the app sends the write again', () => {
    expect(kindsOf(cancelled(), answer(GENERATE, 200), shown('Done'))).toEqual([]);
  });
});

describe('a write that failed', () => {
  it.each([
    ['a 500', (): ReticleEvent => answer(GENERATE, 500)],
    ['a dropped connection', dropped],
    ['a timeout', (): ReticleEvent => answer(GENERATE, 0, { error: 'signal timed out' })],
    [
      'an aborted record from an SDK that does not say cancelled',
      (): ReticleEvent => answer(GENERATE, 0, { error: ABORTED }),
    ],
  ])('still contradicts the screen: %s', (_name, failure) => {
    expect(kindsOf(failure(), shown('Stopped'))).toContain(
      ContradictionKind.UI_ADVANCED_REQUEST_FAILED,
    );
  });

  it('is not acknowledged by the error text of a cancelled one beside it', () => {
    expect(kindsOf(cancelled(), answer(ORDERS, 500), shown(ABORTED))).toContain(
      ContradictionKind.UI_ADVANCED_REQUEST_FAILED,
    );
  });

  it('is not acknowledged by a store that holds the status 0 of a cancelled one', () => {
    expect(
      kindsOf(
        cancelled(),
        answer(ORDERS, 500),
        ev(EventType.STATE_CHANGE, { path: 'orders.pending', value: 0, old: 1 }),
      ),
    ).toContain(ContradictionKind.UI_ADVANCED_REQUEST_FAILED);
  });
});

describe('net { cancelled }', () => {
  const holds = (
    clause: Partial<Extract<Predicate, { kind: typeof PredicateKind.NET }>>,
    ...events: ReticleEvent[]
  ): boolean => evalNet(events, { kind: PredicateKind.NET, urlContains: GENERATE, ...clause }).pass;

  it('proves that the page cancelled the request', () => {
    expect(holds({ cancelled: true }, cancelled())).toBe(true);
  });

  it.each([
    ['answered', (): ReticleEvent => answer(GENERATE, 200)],
    ['failed with a 500', (): ReticleEvent => answer(GENERATE, 500)],
    ['lost its connection', dropped],
  ])('does not hold for a request that %s', (_name, event) => {
    expect(holds({ cancelled: true }, event())).toBe(false);
  });

  it('keeps cancellations out of success and failure checks', () => {
    expect(holds({ ok: false }, cancelled())).toBe(false);
    expect(holds({ ok: true }, cancelled())).toBe(false);
    expect(holds({ ok: false, cancelled: false }, cancelled())).toBe(false);
    expect(holds({ ok: false, cancelled: false }, dropped())).toBe(true);
  });

  it('does not excuse a real failure when the caller expects a cancellation', () => {
    const declared = declaredExpectations({
      kind: PredicateKind.NET,
      urlContains: GENERATE,
      ok: false,
      cancelled: true,
    });
    expect(declared.netFailures).toEqual([]);
  });

  it('names the cancellation when another clause misses', () => {
    const result = evalNet([cancelled()], {
      kind: PredicateKind.NET,
      urlContains: GENERATE,
      status: 200,
    });
    expect(result.observed).toContain(`POST ${GENERATE} → cancelled`);
  });
});
