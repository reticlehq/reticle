/**
 * Reticle Desktop's task box is a WebKit text area: macOS made the first `"` of a task a curly “
 * and left the closing one straight. The task "check that the page says “You logged into a secure
 * area!"" then had no goal, and could never be proved.
 */
import { describe, expect, it } from 'vitest';
import { goalsIn } from './goals.js';

describe('a goal between mixed quotes', () => {
  it('reads a curly open quote with a straight close', () => {
    expect(
      goalsIn('sign in, and check that the page says “You logged into a secure area!"'),
    ).toEqual(['You logged into a secure area!']);
  });

  it('reads a straight open quote with a curly close', () => {
    expect(goalsIn('check that the page says "Welcome back” at the end')).toEqual(['Welcome back']);
  });
});
