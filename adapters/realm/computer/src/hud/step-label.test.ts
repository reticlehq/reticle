/**
 * Seen in a live run on Dia: pressing `c` showed `key window "<the window title>"` on the
 * panel. A key press says the key. Nothing an agent typed is ever shown: it can be a password.
 */
import { describe, expect, it } from 'vitest';
import { ActKind } from '../driver.js';
import { stepLabel } from './step-label.js';

describe('stepLabel: what the panel says a step does', () => {
  it('names the key of a key press, with its modifiers', () => {
    expect(stepLabel(ActKind.KEY, 'window', 'Work: Calendar', 'c')).toBe('press c');
    expect(stepLabel(ActKind.KEY, 'window', 'Notes', 'Meta+l')).toBe('press Meta+l');
  });

  it('names the element for every other action', () => {
    expect(stepLabel(ActKind.PRESS, 'button', 'Save', undefined)).toBe('press button "Save"');
  });

  it('leaves out the quotes for an element with no name', () => {
    expect(stepLabel(ActKind.TYPE, 'textbox', '', 'x')).toBe('type textbox');
  });

  it('never shows what was typed or set', () => {
    for (const kind of [ActKind.TYPE, ActKind.SET]) {
      expect(stepLabel(kind, 'textbox', 'Password', 'hunter2-typed')).not.toContain('hunter2');
    }
  });
});
