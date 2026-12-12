/**
 * Writes the assertion counted are not a double submit (#2273).
 *
 * Two clicks on two checkboxes each saved with `POST /api/profile/notification-preferences` and the
 * same JSON shape. Asserted with `{ kind: "net", method: "POST", urlContains: "/notification-preferences",
 * count: 2 }`, the predicate passed but `duplicate-request` called it "one user action was
 * performed" and the verdict came back `unknown`. A `count: N` on the clause makes up to N landed
 * writes to that endpoint the declared consequence; a write past N is still reported.
 */
import { describe, it, expect } from 'vitest';
import {
  ContradictionKind,
  EventType,
  PredicateSchema,
  REQUEST_SHAPE_FIELD,
  type ReticleEvent,
} from '@reticlehq/core';
import { findContradictions } from './contradictions.js';
import { declaredExpectations } from '../question/declared.js';

const URL = 'https://app.test/api/profile/notification-preferences';

/** `times` saves of the same shape close together: a burst, not a poll. */
function saves(times: number, method = 'POST'): ReticleEvent[] {
  return Array.from(
    { length: times },
    (_, i) =>
      ({
        type: EventType.NET_REQUEST,
        t: 10 + i * 40,
        data: { method, url: URL, status: 200, ok: true, [REQUEST_SHAPE_FIELD]: 'p1p2p3p4' },
      }) as unknown as ReticleEvent,
  );
}

function duplicatesUnder(
  events: ReticleEvent[],
  predicate: Record<string, unknown>,
  actionStarts?: readonly number[],
): string[] {
  const declared = declaredExpectations(PredicateSchema.parse(predicate));
  return findContradictions(events, {
    actionSince: 0,
    ...(actionStarts === undefined ? {} : { actionStarts }),
    namedNetUrls: declared.netUrls,
    repeatableNetUrls: declared.repeatableNetUrls,
  })
    .map((c) => c.kind)
    .filter((k) => k.startsWith('duplicate-request'));
}

const counted = (count: number, extra: Record<string, unknown> = {}) => ({
  kind: 'net',
  method: 'POST',
  urlContains: '/notification-preferences',
  count,
  ...extra,
});

describe('writes the assertion counted', () => {
  it('are not a double submit when as many landed as it declared', () => {
    expect(duplicatesUnder(saves(2), counted(2))).toEqual([]);
  });

  it('are not a double submit when fewer than declared landed', () => {
    expect(duplicatesUnder(saves(2), counted(3))).toEqual([]);
  });

  it('still report a write past the declared count', () => {
    expect(duplicatesUnder(saves(3), counted(2))).toEqual([ContradictionKind.DUPLICATE_REQUEST]);
  });

  it('still report a double submit when the clause declared no count', () => {
    expect(
      duplicatesUnder(saves(2), {
        kind: 'net',
        method: 'POST',
        urlContains: '/notification-preferences',
      }),
    ).toEqual([ContradictionKind.DUPLICATE_REQUEST]);
  });

  it('do not excuse writes of another method', () => {
    expect(duplicatesUnder(saves(2, 'PUT'), counted(2))).toEqual([
      ContradictionKind.DUPLICATE_REQUEST,
    ]);
  });

  it('report one click the app submits twice, with count: 2, when the actions are known', () => {
    // A single click that the app sends twice leaves the same writes as two clicks that each save
    // once. Only the action starts tell them apart: here both writes follow the one action.
    expect(duplicatesUnder(saves(2), counted(2), [0])).toEqual([
      ContradictionKind.DUPLICATE_REQUEST,
    ]);
  });

  it('are not a double submit when each of two actions landed one write', () => {
    // The issue's fixture: two checkboxes in one act sequence, one save each, `count: 2`.
    expect(duplicatesUnder(saves(2), counted(2), [0, 30])).toEqual([]);
  });

  it('are not a double submit when two actions each landed one write and no count was declared', () => {
    expect(
      duplicatesUnder(
        saves(2),
        { kind: 'net', method: 'POST', urlContains: '/notification-preferences' },
        [0, 30],
      ),
    ).toEqual([]);
  });

  it('report the click that submitted twice in a sequence of two, with count: 2', () => {
    // Writes at 10, 50 and 90; actions at 0 and 70. The first action landed two writes.
    expect(duplicatesUnder(saves(3), counted(2), [0, 70])).toEqual([
      ContradictionKind.DUPLICATE_REQUEST,
    ]);
  });

  it('attribute a save to the action that sent it, not the one it came back during', () => {
    // The first click's save is sent at 10 and comes back at 45, after the second click at 30.
    // By completion time both saves follow the second click; by send time each has its own.
    const sentThenLanded = (id: string, sent: number, landed: number): ReticleEvent[] => [
      {
        type: EventType.NET_PENDING,
        t: sent,
        data: { id, method: 'POST', url: URL, initiator: 'fetch' },
      } as unknown as ReticleEvent,
      {
        type: EventType.NET_REQUEST,
        t: landed,
        data: {
          id,
          method: 'POST',
          url: URL,
          status: 200,
          ok: true,
          [REQUEST_SHAPE_FIELD]: 'p1p2p3p4',
        },
      } as unknown as ReticleEvent,
    ];
    const events = [...sentThenLanded('a', 10, 45), ...sentThenLanded('b', 35, 60)];
    expect(duplicatesUnder(events, counted(2), [0, 30])).toEqual([]);
  });

  it('say how many actions ran when a sequence of several reports a double submit', () => {
    const declared = declaredExpectations(PredicateSchema.parse(counted(2)));
    const found = findContradictions(saves(3), {
      actionSince: 0,
      actionStarts: [0, 70],
      namedNetUrls: declared.netUrls,
      repeatableNetUrls: declared.repeatableNetUrls,
    }).find((c) => c.kind === ContradictionKind.DUPLICATE_REQUEST);
    expect(found?.claim).toBe('each of 2 user actions was performed once');
  });

  it('do not excuse writes to an endpoint the counted clause did not name', () => {
    expect(
      duplicatesUnder(saves(2), {
        kind: 'allOf',
        predicates: [
          { kind: 'net', method: 'POST', urlContains: '/notification-preferences' },
          { kind: 'net', method: 'POST', urlContains: '/billing', count: 2 },
        ],
      }),
    ).toEqual([ContradictionKind.DUPLICATE_REQUEST]);
  });
});
