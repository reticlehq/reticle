import { describe, expect, it } from 'vitest';
import { NARRATION_WHY } from '@reticlehq/core';
import { narrationArgs } from './narration-args.js';

describe('narrationArgs: the level of a note', () => {
  it('is info unless a level is given', () => {
    expect(narrationArgs('hello').level).toBe('info');
  });

  it('marks an agent reason with the why level, which the HUD shows under the step', () => {
    expect(narrationArgs('Your request ends at payment', undefined, NARRATION_WHY)).toMatchObject({
      text: 'Your request ends at payment',
      level: 'why',
    });
  });
});
