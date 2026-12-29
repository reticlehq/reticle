import { describe, expect, it } from 'vitest';
import {
  ElementState,
  PredicateKind,
  countWords,
  type ElementCount,
  type ElementDescriptor,
} from '@reticlehq/core';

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

describe('an element check with a range of counts (#1780)', () => {
  const between = { ...delete2, count: { min: 2, max: 3 } };

  it.each([
    [1, false],
    [2, true],
    [3, true],
    [4, false],
  ])('min 2, max 3, with %i on the page: %s', async (found, pass) => {
    const result = await evaluatePredicate(page(found), between);
    expect(result.pass).toBe(pass);
    expect(result.inconclusive).toBeUndefined();
  });

  it('holds "at most" when none match, and fails when too many do', async () => {
    const atMost = { ...delete2, count: { max: 2 } };
    expect((await evaluatePredicate(page(0), atMost)).pass).toBe(true);
    expect((await evaluatePredicate(page(3), atMost)).pass).toBe(false);
  });

  it('holds "at least" for any larger number', async () => {
    const atLeast = { ...delete2, count: { min: 2 } };
    expect((await evaluatePredicate(page(1), atLeast)).pass).toBe(false);
    expect((await evaluatePredicate(page(9), atLeast)).pass).toBe(true);
  });

  it('names the range in the failure', async () => {
    const result = await evaluatePredicate(page(4), between);
    expect(result.expected).toContain('2 to 3');
    expect(result.observed).toContain('4');
  });

  it('is not decided when a dialog covers the matches, also for "at most"', async () => {
    const covered = page(1);
    const command = covered.command.bind(covered);
    covered.command = async (name, args) => {
      const reply = await command(name, args);
      return { ...reply, result: { ...(reply.result as object), coveredBy: 'Vite error overlay' } };
    };
    const result = await evaluatePredicate(covered, { ...delete2, count: { max: 3 } });
    expect(result.pass).toBe(false);
    expect(result.inconclusive).toBeDefined();
  });
});

describe('the words for a count', () => {
  it.each<[ElementCount]>([[1], [{ min: 4, max: 4 }], [{ min: 4 }], [{ min: 4, max: 6 }]])(
    'are the same in the failure and in the sentence of the check: %j',
    async (count) => {
      const failed = await evaluatePredicate(page(3), { ...delete2, count });
      expect(failed.expected).toContain(`${countWords(count)} element(s)`);
    },
  );

  it('are the same for a maximum', async () => {
    const failed = await evaluatePredicate(page(3), { ...delete2, count: { max: 2 } });
    expect(failed.expected).toContain(`${countWords({ max: 2 })} element(s)`);
  });
});
