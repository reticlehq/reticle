import { describe, expect, it } from 'vitest';
import { ElementState, PredicateKind, type ElementDescriptor } from '@reticlehq/core';

import { evaluatePredicate } from './predicate.js';
import type { PredicateSession } from './predicate-session.js';

const button = (ref: string): ElementDescriptor =>
  ({ ref, role: 'button', name: 'Delete', states: ['visible'] }) as unknown as ElementDescriptor;

/** A page with `n` visible "Delete" buttons. It records the state each match asked for. */
function page(n: number, asked: (ElementState | undefined)[] = []): PredicateSession {
  return {
    command(_name, args) {
      asked.push((args as { state?: ElementState }).state);
      const elements = Array.from({ length: n }, (_, i) => button(`e${String(i)}`));
      return Promise.resolve({
        kind: 'command_result' as const,
        id: 'c1',
        ok: true,
        result: { matched: n > 0, count: n, elements },
      });
    },
    eventsSince: () => [],
    onEvent: () => () => undefined,
    elapsed: () => 0,
  };
}

const delete2 = {
  kind: PredicateKind.ELEMENT,
  query: { role: 'button', name: 'Delete' },
  count: 2,
} as const;

/*
 * Seen on a long task: "check that exactly two "Delete" buttons are left" passed because the word
 * "Delete" was on the page. No check could state the number, so nothing could prove it.
 */
describe('an element check with a count', () => {
  it('holds when exactly that many elements match', async () => {
    expect((await evaluatePredicate(page(2), delete2)).pass).toBe(true);
  });

  it('fails when more or fewer match, and says how many did', async () => {
    const three = await evaluatePredicate(page(3), delete2);
    expect(three.pass).toBe(false);
    expect(three.inconclusive).toBeUndefined();
    expect(three.observed).toContain('3');
    const one = await evaluatePredicate(page(1), delete2);
    expect(one.pass).toBe(false);
    expect(one.observed).toContain('1');
  });

  it('fails a count of two when none match', async () => {
    const none = await evaluatePredicate(page(0), delete2);
    expect(none.pass).toBe(false);
    expect(none.inconclusive).toBeUndefined();
  });

  it('holds a count of zero when none match', async () => {
    expect((await evaluatePredicate(page(0), { ...delete2, count: 0 })).pass).toBe(true);
    expect((await evaluatePredicate(page(1), { ...delete2, count: 0 })).pass).toBe(false);
  });

  it('counts the elements a person can see, unless the check names a state', async () => {
    const asked: (ElementState | undefined)[] = [];
    await evaluatePredicate(page(2, asked), delete2);
    expect(asked[0]).toBe(ElementState.VISIBLE);
  });

  it('is not decided with absent, which asks a different question', async () => {
    const both = await evaluatePredicate(page(0), { ...delete2, absent: true });
    expect(both.pass).toBe(false);
    expect(both.inconclusive).toBeDefined();
  });
});
