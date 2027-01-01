import { describe, expect, it } from 'vitest';
import { endOf, parseGoals } from './goals.js';

/*
 * Seen on a held-out task: "Drag box A onto box B and check that the first box now says "B"". "says"
 * did not end a position phrase, so "B" read as a plain text goal. The page showed "B" before the
 * drive (in the second box), the journey's end read as already shown, and the drag never ran.
 */
describe('a position goal said with "says"', () => {
  const task = 'Drag box A onto box B and check that the first box now says "B"';

  it('names the position', () => {
    expect(parseGoals(task)).toEqual([{ text: 'B', position: 'first' }]);
  });

  it('is not an end that the page can show before the drive', () => {
    expect(endOf(task)).toBeUndefined();
  });
});
