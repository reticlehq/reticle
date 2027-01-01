import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import { lookFor } from './goals.js';

// Seen on a long task: "Choose "Option 2" in the dropdown". The page read lists every option of a
// closed dropdown, and the plan took "Option 2" as already shown, so it stopped before it drove.
describe('an option of a dropdown in the page read', () => {
  const tree =
    '- heading "Dropdown List"\n- combobox (ref=e8)\n  - option "Option 1" (ref=e10)\n  - option "Option 2" (ref=e11)';
  const invoke = (name: string): Promise<unknown> => {
    if (ReticleTool.SNAPSHOT === name) {
      return Promise.resolve({ tree });
    }
    if (ReticleTool.SCROLL_TO === name) {
      return Promise.resolve({ found: false });
    }
    if (ReticleTool.WAIT_FOR === name) {
      return Promise.resolve({ pass: true });
    }
    return Promise.resolve({ verified: 'no' });
  };

  it('is not the page showing the goal', async () => {
    expect(await lookFor(invoke, 'Option 2')).toBe(false);
    expect(await lookFor(invoke, 'Dropdown List')).toBe(true);
  });
});
