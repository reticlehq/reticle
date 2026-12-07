import { describe, expect, it } from 'vitest';
import { ReticleTool, Verified } from '@reticlehq/core';
import { checkGoals } from './goals.js';

/** A page whose snapshot reads `tree`; a text search finds any part of a text, as the page does. */
const page =
  (tree: string) =>
  (name: string, args: Record<string, unknown>): Promise<unknown> => {
    if (ReticleTool.SNAPSHOT === name) {
      return Promise.resolve({ tree });
    }
    if (ReticleTool.SCROLL_TO === name) {
      return Promise.resolve({ found: tree.includes(String(args['value'])), element: {} });
    }
    if (ReticleTool.WAIT_FOR === name) {
      return Promise.resolve({ pass: true });
    }
    return Promise.resolve({ verified: Verified.YES });
  };

/*
 * Seen on a held-out task: "add the Sauce Labs Onesie to the cart, and check that the cart badge
 * shows "2"" passed with one item in the cart. "2" is part of "$29.99" on the same page, and a text
 * search finds a part of a text.
 */
describe('a goal that is a short number', () => {
  const SHOP = '- link "1" (ref=e9)\n- text "$29.99"\n- text "$7.99"';

  it('is not found in a longer text', async () => {
    const [check] = await checkGoals(page(SHOP), ['2']);
    expect(check?.verified).not.toBe(Verified.YES);
  });

  it('is found where a text is that number alone', async () => {
    const [check] = await checkGoals(page(SHOP), ['1']);
    expect(check?.verified).toBe(Verified.YES);
  });
});
