import { describe, expect, it } from 'vitest';
import { asksOnlyToCheck, parseGoals } from './goals.js';

/*
 * Seen on a held-out task: "Open the book "Tipping the Velvet" and check that its price is
 * "£53.74"". The home page lists the book with its price. "open" was read as going to a page, so
 * the task read as only checking, the home page's text counted, and the run said the goal was met
 * while its own plan line said "NOT PROVED". The book was never opened.
 */
describe('a task that opens a thing on the page', () => {
  it('acts', () => {
    expect(
      asksOnlyToCheck('Open the book "Tipping the Velvet" and check that its price is "£53.74"'),
    ).toBe(false);
    expect(asksOnlyToCheck('Open the Poetry category and check that the first book is "X"')).toBe(
      false,
    );
    expect(asksOnlyToCheck('Go to the cart and check that it says "Your cart"')).toBe(false);
  });

  it('only looks when it opens an address or the page itself', () => {
    expect(
      asksOnlyToCheck('Open https://example.com and check that the page says "Example Domain"'),
    ).toBe(true);
    expect(asksOnlyToCheck('Open the page and check that it says "Hello"')).toBe(true);
    expect(asksOnlyToCheck('Visit example.com, then verify the page says "Example"')).toBe(true);
  });
});

/*
 * Seen on a held-out task: "Open the tag "love" and check that the page says "Viewing tag: love"".
 * The tag's name was graded as a goal. It was on the page before the drive, so it read "already
 * true", and the run was not met although its end held.
 */
describe('a quoted thing the task opens', () => {
  it('is not a goal when the task names an end', () => {
    expect(
      parseGoals('Open the tag "love" and check that the page says "Viewing tag: love"').map(
        (g) => g.text,
      ),
    ).toEqual(['Viewing tag: love']);
    expect(
      parseGoals('Open the book "Tipping the Velvet" and check that its price is "£53.74"').map(
        (g) => g.text,
      ),
    ).toEqual(['£53.74']);
  });
});

/*
 * Reticle Desktop, Check mode: "Check that https://example.com says Example Domain" was "Not
 * proved: nothing was checked". The full stop in "example.com" read as the end of a sentence, so the
 * unquoted check found no goal, and no run of the task could be proved.
 */
describe('an unquoted check with the address in it', () => {
  it('finds the goal after the address', () => {
    expect(parseGoals('Check that https://example.com says Example Domain')).toEqual([
      { text: 'Example Domain' },
    ]);
    expect(
      parseGoals('Verify that https://shop.example.co.uk/cart?id=3.5 shows Your cart is empty'),
    ).toEqual([{ text: 'Your cart is empty' }]);
  });

  it('still stops at the end of a sentence', () => {
    expect(parseGoals('Check the cart. The page says Hello')).toEqual([]);
  });
});
