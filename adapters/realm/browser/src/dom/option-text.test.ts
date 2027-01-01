/*
 * Seen on a long task: "choose "Option 2" in the dropdown and check that the page shows "Option 2"
 * as selected". A closed dropdown shows only its selected option, but every option's text read as
 * text on the page, so a check for "Option 2" held whichever option was chosen.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { matchQuery } from './query.js';

describe('the text of a dropdown', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<select id="d"><option value="1" selected>Option 1</option><option value="2">Option 2</option></select>';
  });

  it('is its selected option only, as a closed dropdown shows it', () => {
    expect(matchQuery({ text: 'Option 2' }).matched).toBe(false);
    expect(matchQuery({ text: 'Option 1' }).matched).toBe(true);
  });

  it('follows the selection', () => {
    const select = document.getElementById('d') as HTMLSelectElement;
    select.value = '2';
    expect(matchQuery({ text: 'Option 2' }).matched).toBe(true);
    expect(matchQuery({ text: 'Option 1' }).matched).toBe(false);
  });

  it('is every option in a list box that shows them all', () => {
    document.body.innerHTML =
      '<select multiple><option>Red</option><option selected>Blue</option></select>';
    expect(matchQuery({ text: 'Red' }).matched).toBe(true);
  });
});
