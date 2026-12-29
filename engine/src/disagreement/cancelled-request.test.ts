/**
 * A cancelled write can contradict a success signal. A screen change alone is fine (#2789).
 *
 * An agent pressed Stop. The app aborted its POST and showed "Stopped", and the verdict was `no`
 * (`ui-advanced-request-failed`). A write that really failed in the same window must still count.
 */
import { describe, expect, it } from 'vitest';
import {
  ContradictionKind,
  DepartedNetField,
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
const cancelled = (url = GENERATE, method = 'POST'): ReticleEvent =>
  answer(url, 0, { method, error: ABORTED, [NET_CANCELLED_FIELD]: true });
const sent = (id: string, url = ORDERS): ReticleEvent =>
  ev(EventType.NET_PENDING, { id, method: 'POST', url });
const aborted = (id: string, url = ORDERS): ReticleEvent =>
  answer(url, 0, { id, [NET_CANCELLED_FIELD]: true });
const departed = (e: ReticleEvent): ReticleEvent => ({
  ...e,
  data: { ...e.data, [DepartedNetField.FROM_DEPARTED_DOCUMENT]: true },
});
const saved = (): ReticleEvent => ev(EventType.SIGNAL, { name: 'order:saved' });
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

  it.each(['generate:cancelled', 'order:canceled', 'upload:aborted'])(
    'does not contradict a cancellation signal such as %s',
    (name) => {
      expect(kindsOf(cancelled(), ev(EventType.SIGNAL, { name }))).toEqual([]);
    },
  );

  it('allows a cancellation signal to retract a success claim', () => {
    const events = [cancelled(ORDERS), saved(), ev(EventType.SIGNAL, { name: 'order:cancelled' })];
    expect(kindsOf(...events)).toEqual([]);
  });

  it('still contradicts a real failure when the app announces a cancellation', () => {
    const events = [
      cancelled(),
      answer(ORDERS, 500),
      ev(EventType.SIGNAL, { name: 'generate:stopped' }),
    ];
    expect(findContradictions(events)).toMatchObject([
      { kind: ContradictionKind.SIGNAL_CONTRADICTED, detail: `POST ${ORDERS} → 500` },
    ]);
  });

  it.each(['chat:idle', 'order:unstoppable', 'upload:abortable', 'order:uncancelled'])(
    'does not read %s as a cancellation',
    (name) => {
      expect(kindsOf(cancelled(), ev(EventType.SIGNAL, { name }))).toEqual([
        ContradictionKind.SIGNAL_CONTRADICTED,
      ]);
    },
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('contradicts a success signal after %s', (method) => {
    expect(findContradictions([cancelled(ORDERS, method), saved()])).toMatchObject([
      {
        kind: ContradictionKind.SIGNAL_CONTRADICTED,
        counter: '1 write was cancelled in the same window',
        detail: `${method} ${ORDERS} → cancelled`,
      },
    ]);
  });

  it('allows a later send to succeed before the first is cancelled', () => {
    const events = [sent('a'), sent('b'), answer(ORDERS, 200, { id: 'b' }), aborted('a'), saved()];
    expect(kindsOf(...events, shown('Saved'))).toEqual([]);
  });

  it('still contradicts a claim when only the earlier send succeeds', () => {
    const events = [sent('a'), sent('b'), aborted('b'), answer(ORDERS, 200, { id: 'a' }), saved()];
    expect(kindsOf(...events, shown('Saved'))).toEqual([ContradictionKind.SIGNAL_CONTRADICTED]);
  });

  it('identifies the later send even when both answers have the same timestamp', () => {
    const sends = [sent('a'), sent('b')];
    const success = answer(ORDERS, 200, { id: 'b' });
    const abort = { ...aborted('a'), t: success.t };
    expect(kindsOf(...sends, success, abort, saved(), shown('Saved'))).toEqual([]);
  });

  it('allows a later send when the cancelled one was sent before the window', () => {
    const later = [sent('new'), answer(ORDERS, 200, { id: 'new' })];
    expect(kindsOf(...later, aborted('old'), saved(), shown('Saved'))).toEqual([]);
  });

  it.each([
    ['n1', 'n1'],
    ['n5', 'n3'],
  ])('allows a retry after a page load when request ids repeat (%s, %s)', (old, retry) => {
    const before = [departed(sent(old)), departed(aborted(old))];
    const after = [sent(retry), answer(ORDERS, 200, { id: retry })];
    const read = [sent('n5', GENERATE), answer(GENERATE, 200, { id: 'n5' })];
    expect(kindsOf(...before, ...after, ...read, saved(), shown('Saved'))).toEqual([]);
  });

  it('keeps answer order for a real failure', () => {
    const events = [
      sent('a'),
      sent('b'),
      answer(ORDERS, 200, { id: 'b' }),
      answer(ORDERS, 500, { id: 'a' }),
      saved(),
    ];
    expect(kindsOf(...events, shown('Saved'))).toEqual([ContradictionKind.SIGNAL_CONTRADICTED]);
  });

  it('uses answer order when the window does not hold the sends', () => {
    expect(kindsOf(cancelled(ORDERS), saved(), answer(ORDERS, 200), shown('Saved'))).toEqual([]);
  });

  it('uses answer order when only the cancelled send is in the window', () => {
    const events = [sent('a'), aborted('a'), answer(ORDERS, 200, { id: 'b' }), saved()];
    expect(kindsOf(...events, shown('Saved'))).toEqual([]);
  });

  it('does not contradict a success signal over a cancelled read', () => {
    expect(kindsOf(cancelled(ORDERS, 'GET'), saved())).toEqual([]);
  });

  it('allows the app to retract the claim', () => {
    const events = [cancelled(ORDERS), saved(), ev(EventType.SIGNAL, { name: 'order:failed' })];
    expect(kindsOf(...events)).toEqual([]);
  });

  it('distinguishes a cancelled write from a failed one in the same window', () => {
    expect(findContradictions([cancelled(ORDERS), answer(GENERATE, 500), saved()])).toMatchObject([
      {
        kind: ContradictionKind.SIGNAL_CONTRADICTED,
        counter: '1 write failed and 1 was cancelled in the same window',
        detail: `POST ${ORDERS} → cancelled; POST ${GENERATE} → 500`,
      },
    ]);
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

  const generate = { kind: PredicateKind.NET, method: 'POST', urlContains: GENERATE } as const;
  const stop = { ...generate, cancelled: true };
  const started = () => ev(EventType.SIGNAL, { name: 'generate:started' });

  it('ignores a signal before the send when the caller declares the cancellation', () => {
    const events = [started(), sent('a', GENERATE), aborted('a', GENERATE), shown('Stopped')];
    expect(evalNet(events, stop).pass).toBe(true);
    const options = { expectedFailures: declaredExpectations(stop).netFailures };
    expect(findContradictions(events, options)).toEqual([]);
    expect(findContradictions([...events, saved()], options)).toMatchObject([
      { kind: ContradictionKind.SIGNAL_CONTRADICTED, claim: 'the app fired "order:saved"' },
    ]);
  });

  it('uses the cancelled send for signal timing when answers share a timestamp', () => {
    const events = [sent('a', GENERATE), started(), sent('b', GENERATE)];
    const success = answer(GENERATE, 200, { id: 'a' });
    const abort = { ...aborted('b', GENERATE), t: success.t };
    const options = { expectedFailures: declaredExpectations(stop).netFailures };
    expect(findContradictions([...events, success, abort, shown('Stopped')], options)).toEqual([]);
  });

  it('uses the send of the same document when request ids repeat', () => {
    const before = [departed(sent('n1')), departed(answer(ORDERS, 200, { id: 'n1' }))];
    const events = [...before, started(), sent('n1', GENERATE), aborted('n1', GENERATE)];
    const options = { expectedFailures: declaredExpectations(stop).netFailures };
    expect(findContradictions([...events, shown('Stopped')], options)).toEqual([]);
  });

  it('does not excuse a real failure beside a declared cancellation', () => {
    const events = [
      started(),
      sent('a', GENERATE),
      aborted('a', GENERATE),
      sent('b', GENERATE),
      answer(GENERATE, 500, { id: 'b' }),
    ];
    const options = { expectedFailures: declaredExpectations(stop).netFailures };
    expect(findContradictions(events, options)).toMatchObject([
      { kind: ContradictionKind.SIGNAL_CONTRADICTED },
    ]);
  });

  it.each([{ status: 500 }, { ok: false }])('does not excuse a cancellation with %o', (clause) => {
    const events = [started(), sent('a', GENERATE), aborted('a', GENERATE)];
    const declared = declaredExpectations({ ...generate, ...clause });
    expect(findContradictions(events, { expectedFailures: declared.netFailures })).toMatchObject([
      { kind: ContradictionKind.SIGNAL_CONTRADICTED },
    ]);
  });

  it('does not excuse a real failure when the caller expects a cancellation', () => {
    const declared = declaredExpectations({ ...stop, ok: false });
    expect(
      findContradictions([answer(GENERATE, 500), shown('Stopped')], {
        action: 'click',
        actionSince: 0,
        mutatedWithin: 1,
        expectedFailures: declared.netFailures,
      }),
    ).toMatchObject([{ kind: ContradictionKind.UI_ADVANCED_REQUEST_FAILED }]);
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
