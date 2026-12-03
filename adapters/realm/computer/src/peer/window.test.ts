import { describe, expect, it } from 'vitest';

import { elsewhere } from './window.js';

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
