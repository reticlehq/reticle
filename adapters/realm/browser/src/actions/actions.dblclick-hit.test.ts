import { afterEach, describe, expect, it } from 'vitest';
import { ActionType } from '@reticlehq/core';
import { executeAction } from './actions.js';
import { refs } from '@/dom/addressing/refs.js';

/**
 * A double-click lands on what is under the pointer, as a person's does.
 *
 * Seen on a held-out long task: 'Add a todo "buy bread", change it to "buy rice"'. TodoMVC opens the
 * edit field on a double-click of the todo's LABEL. The ref named the list item, the dblclick went
 * to the list item, the label's listener never ran, and the todo could never be changed.
 */
describe('dblclick goes to the element under the pointer inside the target', () => {
  afterEach(() => {
    // jsdom has no elementFromPoint of its own; the stub goes, so the next file starts clean.
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it("reaches the label inside the list item, and still bubbles to the item's own listener", async () => {
    document.body.innerHTML = '<ul><li id="row"><label id="label">milk tea</label></li></ul>';
    const row = document.getElementById('row') as HTMLElement;
    const label = document.getElementById('label') as HTMLElement;
    document.elementFromPoint = () => label;
    const seen: string[] = [];
    label.addEventListener('dblclick', () => seen.push('label'));
    row.addEventListener('dblclick', () => seen.push('row'));
    await executeAction(refs.refFor(row), ActionType.DBLCLICK, {});
    expect(seen).toEqual(['label', 'row']);
  });

  it('stays on the target when what is under the pointer is outside it', async () => {
    document.body.innerHTML = '<ul><li id="row">x</li></ul><div id="cover">c</div>';
    const row = document.getElementById('row') as HTMLElement;
    document.elementFromPoint = () => document.getElementById('cover');
    const seen: string[] = [];
    row.addEventListener('dblclick', (e) => seen.push((e.target as HTMLElement).id));
    await executeAction(refs.refFor(row), ActionType.DBLCLICK, {});
    expect(seen).toEqual(['row']);
  });
});
