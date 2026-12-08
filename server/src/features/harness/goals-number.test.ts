import { describe, expect, it } from 'vitest';
import { ReticleTool, Verified } from '@reticlehq/core';
import { checkGoals, lookFor, parseGoals, withNear } from './goals.js';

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

/*
 * Seen on a long task: saucedemo now names its cart button "Cart, 1 items", and shows the badge
 * "1" on it. "check that the cart badge shows "1"" was not found after the drive added the item.
 */
describe('a short number inside the name of the thing the task names', () => {
  const CART = '- button "Cart, 1 items" (ref=e29)\n- text "$29.99"\n- text "1 review"';

  it('is found in a name that holds the word the task put before it', async () => {
    const [goal] = parseGoals('Add the backpack, and check that the cart badge shows "1"');
    expect(goal).toMatchObject({ text: '1', near: ['cart', 'badge'] });
    const [check] = await checkGoals(page(CART), goal === undefined ? [] : [goal]);
    expect(check?.verified).toBe(Verified.YES);
  });

  it('is not found in a name without that word, nor inside a longer number', async () => {
    const [two] = await checkGoals(page(CART), [{ text: '29', near: ['cart'] }]);
    expect(two?.verified).not.toBe(Verified.YES);
    const [one] = await checkGoals(page('- text "1 review"'), [{ text: '1', near: ['cart'] }]);
    expect(one?.verified).not.toBe(Verified.YES);
  });
});

// A planned journey hands its goals over as plain texts, so the words before a number were lost
// and the cart badge stayed "not found" on the live site.
describe('a planned goal given as a plain text', () => {
  it('takes the words before it from the journey', () => {
    expect(
      withNear(
        ['Sauce Labs Backpack', '1'],
        'add "Sauce Labs Backpack", and check that the cart badge shows "1"',
      ),
    ).toEqual([{ text: 'Sauce Labs Backpack' }, { text: '1', near: ['cart', 'badge'] }]);
  });
});

// The hunt for the end looked for "1" without those words, did not find it where the drive stopped,
// and searched other routes: saucedemo's "/" is its login page, and opening it emptied the cart.
describe('the hunt for a short number', () => {
  it('finds it in the name of the thing the task names, where the drive stopped', async () => {
    expect(await lookFor(page('- button "Cart, 1 items" (ref=e29)'), '1', [], ['cart'])).toBe(true);
    expect(await lookFor(page('- text "1 review"'), '1', [], ['cart'])).toBe(false);
  });
});
