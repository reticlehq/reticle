import { describe, expect, it } from 'vitest';
import { readSpotlightLines } from './hud-spotlight.js';

describe('readSpotlightLines: what the platform may push into the Spotlight', () => {
  it('keeps a valid team line and a valid sponsored line', () => {
    const lines = readSpotlightLines([
      { kind: 'team', id: 'team-week', text: 'Your team ran 120 checks this week' },
      {
        kind: 'sponsored',
        id: 'ad-acme',
        text: 'Ship faster with Acme CI',
        url: 'https://acme.example/',
      },
    ]);
    expect(lines.map((l) => l.kind)).toEqual(['team', 'sponsored']);
  });

  it('drops a line with a link that is not https, an unknown kind, or text too long', () => {
    expect(
      readSpotlightLines([
        { kind: 'sponsored', id: 'ad-x', text: 'x', url: 'javascript:alert(1)' },
        { kind: 'impact', id: 'i', text: 'Reticle caught 7' },
        { kind: 'team', id: 't', text: 'y'.repeat(91) },
      ]),
    ).toEqual([]);
  });

  it('answers nothing for a value that is not a list', () => {
    expect(readSpotlightLines({ kind: 'team' })).toEqual([]);
  });
});
