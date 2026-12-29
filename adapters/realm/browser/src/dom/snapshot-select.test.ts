/*
 * The crawl leaves out the options of a native select, because a click does not choose one (#1131).
 * The indent cannot tell a native select: the interactive tree leaves out containers that are not
 * controls, so a custom combobox can have its options directly under it too.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { NATIVE_SELECT_MARK, parseControls, SnapshotMode } from '@reticlehq/core';
import { buildSnapshot } from './snapshot.js';

const tree = (): string => buildSnapshot({ mode: SnapshotMode.INTERACTIVE }).tree;
const controls = (): [string, number][] =>
  parseControls(tree()).map((c) => [/"([^"]*)"/.exec(c.desc)?.[1] ?? '', c.skippedOptions]);

describe('a select in the snapshot', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('is marked when it is native, and is one control', () => {
    document.body.innerHTML =
      '<select aria-label="Country"><option>Norway</option><optgroup label="Asia"><option>Japan</option></optgroup></select><button>Save</button>';
    expect(tree()).toContain(NATIVE_SELECT_MARK);
    expect(controls()).toEqual([
      ['Country', 2],
      ['Save', 0],
    ]);
  });

  it('is marked when it takes more than one choice', () => {
    document.body.innerHTML =
      '<select multiple aria-label="Tags"><option>Red</option><option>Blue</option></select>';
    expect(controls()).toEqual([['Tags', 2]]);
  });

  it('is not marked when it is a custom combobox with its options directly under it', () => {
    document.body.innerHTML =
      '<div role="combobox" aria-label="Fruit"><div><div role="option">Apple</div><div role="option">Pear</div></div></div>';
    expect(tree()).toContain('  - option "Apple"');
    expect(tree()).not.toContain(NATIVE_SELECT_MARK);
    expect(controls()).toEqual([
      ['Fruit', 0],
      ['Apple', 0],
      ['Pear', 0],
    ]);
  });
});
