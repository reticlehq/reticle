import { describe, expect, it } from 'vitest';

import { notAsAsked } from './window.js';

describe('restore on a window in full screen', () => {
  // Each restore took Dia out of full screen: the agent only wanted to see the window.
  it('keeps full screen and passes', () => {
    expect(notAsAsked('restore', { minimized: false, fullscreen: true })).toBeUndefined();
  });

  it('fails while the window is still minimized', () => {
    expect(notAsAsked('restore', { minimized: true, fullscreen: false })).toBe(
      'is still minimized.',
    );
  });
});
