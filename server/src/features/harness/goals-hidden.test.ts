import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import { lookFor } from './goals.js';

// Seen on a held-out task: "hover over the first user picture and check that the page shows
// "name: user1"". The caption is in the page but hidden until the hover, and the search found it, so
// the goal read as shown before the drive and the plan never drove.
describe('text that is in the page but hidden', () => {
  it('is not the page showing the goal', async () => {
    const invoke = (name: string): Promise<unknown> => {
      if (ReticleTool.SNAPSHOT === name) {
        return Promise.resolve({ tree: '- img "User Avatar" (ref=e8)' });
      }
      if (ReticleTool.SCROLL_TO === name) {
        return Promise.resolve({
          found: true,
          element: { ref: 'e4', role: 'heading', name: 'name: user1', visible: false },
        });
      }
      return Promise.resolve({ pass: true });
    };
    expect(await lookFor(invoke, 'name: user1')).toBe(false);
  });
});
