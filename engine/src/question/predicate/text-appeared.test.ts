/**
 * A toast can mount and unmount while a request is still pending. The default text check reads
 * the page after that, finds nothing, and reports the toast absent — even though the window
 * recorded the text (#2328).
 *
 * `appeared: true` is the check that holds when the text was on the page at any time in the
 * window. The default check stays a reading of the page as it is now.
 */

import { describe, expect, it } from 'vitest';
import {
  asRef,
  EventType,
  PredicateSchema,
  ReticleCommand,
  type CommandResult,
  type ElementQuery,
  type MatchResult,
  type ReticleEvent,
} from '@reticlehq/core';
import { evaluatePredicate, waitForPredicate, type PredicateSession } from './predicate.js';

const TOAST = 'Saved';

class FakeSession implements PredicateSession {
  constructor(
    private readonly events: ReticleEvent[],
    private readonly matcher: (query: ElementQuery) => MatchResult = () => ({
      matched: false,
      count: 0,
      elements: [],
    }),
  ) {}

  elapsed(): number {
    return 0;
  }

  command(name: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
    if (name === ReticleCommand.MATCH) {
      const result = this.matcher(args['query'] ?? {});
      return Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result });
    }
    return Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result: {} });
  }

  eventsSince(cursor = 0): ReticleEvent[] {
    return this.events.filter((e) => e.t >= cursor);
  }

  onEvent(): () => void {
    return () => undefined;
  }
}

function ev(type: EventType, data: Record<string, unknown>, t = 1): ReticleEvent {
  return { t, type, sessionId: 's', data };
}

const gone = (): MatchResult => ({ matched: false, count: 0, elements: [] });

const shown = (): MatchResult => ({
  matched: true,
  count: 1,
  elements: [
    {
      ref: asRef('e9'),
      role: 'status',
      name: TOAST,
      text: TOAST,
      states: [],
      visible: true,
    },
  ],
});

const toastWindow: ReticleEvent[] = [
  ev(EventType.DOM_ADDED, { role: 'status', name: TOAST }, 2),
  ev(EventType.DOM_TEXT, { text: TOAST }, 2),
  ev(EventType.VISIBLE_SHOWN, { role: 'status', name: TOAST }, 2),
  ev(EventType.DOM_REMOVED, { role: 'status', name: TOAST }, 3),
];

describe('a text check for a toast that showed and hid (#2328)', () => {
  it('the default text check fails once the toast is gone, even though the window recorded it', async () => {
    const session = new FakeSession(toastWindow, gone);
    const result = await evaluatePredicate(session, { kind: 'text', contains: TOAST }, 0);
    expect(result.pass).toBe(false);
  });

  it('appeared: true passes when the window recorded the toast and the page no longer shows it', async () => {
    const session = new FakeSession(toastWindow, gone);
    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true },
      0,
    );
    expect(result.pass).toBe(true);
  });

  it('appeared: true still passes while the toast is on the page', async () => {
    const session = new FakeSession([], shown);
    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true },
      0,
    );
    expect(result.pass).toBe(true);
  });

  it('appeared: true fails when the text never appeared in the window', async () => {
    const session = new FakeSession([ev(EventType.DOM_TEXT, { text: 'Something else' }, 2)], gone);
    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true },
      0,
    );
    expect(result.pass).toBe(false);
  });

  it('appeared: true ignores a matching event from before the window', async () => {
    const session = new FakeSession(toastWindow, gone);
    const result = await evaluatePredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true },
      10,
    );
    expect(result.pass).toBe(false);
  });

  it('appeared: true honours ignoreCase', async () => {
    const session = new FakeSession([ev(EventType.DOM_TEXT, { text: 'saved' }, 2)], gone);
    const exact = await evaluatePredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true },
      0,
    );
    const relaxed = await evaluatePredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true, ignoreCase: true },
      0,
    );
    expect(exact.pass).toBe(false);
    expect(relaxed.pass).toBe(true);
  });

  it('waitForPredicate with appeared: true resolves from the window after the toast hid', async () => {
    const session = new FakeSession(toastWindow, gone);
    const result = await waitForPredicate(
      session,
      { kind: 'text', contains: TOAST, appeared: true },
      50,
      0,
    );
    expect(result.pass).toBe(true);
  });

  it('the schema accepts appeared and refuses it with absent', () => {
    expect(PredicateSchema.parse({ kind: 'text', contains: TOAST, appeared: true })).toMatchObject({
      contains: TOAST,
      appeared: true,
    });
    expect(() =>
      PredicateSchema.parse({ kind: 'text', contains: TOAST, appeared: true, absent: true }),
    ).toThrow(/appeared/);
  });
});
