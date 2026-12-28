// #2804: a two-step sequence whose first step saved twice read as one save per step, so no
// duplicate-request. The first step's second save and the second step's start fell in the same
// millisecond, and a write at a step's exact start was given to that step. A step's own write
// needs a full round trip after its command, so a tie belongs to the step before.
import { describe, expect, it } from 'vitest';
import { mostWritesInOneAction } from './action-slots.js';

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
