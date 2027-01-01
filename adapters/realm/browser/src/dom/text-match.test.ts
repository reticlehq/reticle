/**
 * Agent feedback: an agent could not check no-break-space text. Its change put no-break spaces
 * (U+00A0) into a line so it does not wrap, and every check folded them into plain spaces, so a
 * check for the no-break form also passed on a page that kept plain spaces. The agent checked the
 * source by hand instead.
 *
 * A no-break space written into a case-exact check is a claim about spacing, and is kept. A check
 * written with plain spaces still passes on no-break text: `Intl` puts U+202F into times and
 * numbers, and an agent types a plain space for it.
 */
import { describe, expect, it } from 'vitest';
import { textMatches } from './text-match.js';

const NBSP = ' ';
const NARROW_NBSP = ' ';
const check = { matchCase: true };

describe('textMatches with no-break spaces', () => {
  it('holds a no-break space in a check against a page that has one', () => {
    expect(textMatches(`Total 10${NBSP}kg`, check, `10${NBSP}kg`)).toBe(true);
  });

  it('refuses a no-break space in a check against a page with a plain space', () => {
    expect(textMatches('Total 10 kg', check, `10${NBSP}kg`)).toBe(false);
    expect(textMatches('10:30 PM', check, `10:30${NARROW_NBSP}PM`)).toBe(false);
  });

  it('still lets a check with plain spaces pass on no-break text', () => {
    expect(textMatches(`10:30${NARROW_NBSP}PM`, check, '10:30 PM')).toBe(true);
    expect(textMatches(`Total 10${NBSP}kg`, check, '10 kg')).toBe(true);
  });

  it('keeps a search forgiving about every kind of space', () => {
    expect(textMatches('Total 10 kg', {}, `10${NBSP}kg`)).toBe(true);
  });
});
