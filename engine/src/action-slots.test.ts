// #2804: a two-step sequence whose first step saved twice read as one save per step, so no
// duplicate-request. The first step's second save and the second step's start fell in the same
// millisecond, and a write at a step's exact start was given to that step. A step's own write
// needs a full round trip after its command, so a tie belongs to the step before.
import { describe, expect, it } from 'vitest';
import { isDoubleSubmit, mostWritesInOneAction } from './action-slots.js';

describe('mostWritesInOneAction', () => {
  it('gives a write at the exact start of a step to the step before', () => {
    expect(mostWritesInOneAction([99, 100], [0, 100])).toBe(2);
  });

  it('gives a write after a step start to that step', () => {
    expect(mostWritesInOneAction([50, 101], [0, 100])).toBe(1);
  });

  it('counts a write before every start in the first step', () => {
    expect(mostWritesInOneAction([0, 0], [0, 100])).toBe(2);
  });
});

// #2818: a millisecond comparison cannot be exact either way at a tie. When the page stamps each
// request with the act that ran before it, writes are grouped by that act, and no clock decides.
describe('isDoubleSubmit with act stamps', () => {
  const starts = [0, 100];

  it('a write in the millisecond the next act started belongs to the act the page stamped: no double submit', () => {
    // Each act saved once, and the second act's own save tied with its start.
    expect(isDoubleSubmit([50, 100], 0, starts, [1, 2])).toBe(false);
  });

  it('a late second write of the first act, at the next act start, is still a double submit', () => {
    expect(isDoubleSubmit([50, 100], 0, starts, [1, 1])).toBe(true);
  });

  it('falls back to the time rule when any landed write carries no act stamp', () => {
    // The time rule gives the tie to the act before: two writes in act 1.
    expect(isDoubleSubmit([50, 100], 0, starts, [1, undefined])).toBe(true);
  });

  it('keeps the declared count: more landed writes than declared is still reported', () => {
    expect(isDoubleSubmit([10, 50, 120], 2, starts, [1, 2, 2])).toBe(true);
  });
});
