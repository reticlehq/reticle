import { describe, expect, it } from 'vitest';

import { elsewhere, notAsAsked } from './window.js';

describe('a look that could not read a window', () => {
  // An agent read "ask the person" and stopped: the app was in another Stage Manager set, and the
  // agent's own `window` action with `restore` brings it here.
  it('tells the agent to bring the window here with restore', () => {
    const said = elsewhere(0, 1);
    expect(said.readable).toBe(false);
    expect(said.why).toContain('arrange: "restore"');
  });

  it('says nothing when every window was read', () => {
    expect(elsewhere(1, 0)).toEqual({});
  });
});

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
