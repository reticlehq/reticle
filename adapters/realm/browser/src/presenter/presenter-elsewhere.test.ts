/**
 * Asked for: one HUD and one pointer for a run. While a desktop app is joined, the computer
 * realm's HUD shows the run on the screen, and the daemon tells each page that its HUD is shown
 * elsewhere. The page then shows no HUD, no pointer and no glow, until the daemon says it may.
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Presenter } from './presenter.js';

describe('a page whose run is shown elsewhere', () => {
  it('hides its HUD, its pointer and its glow, and shows them again after', () => {
    const presenter = new Presenter();
    presenter.mount();
    // The overlay root: the element the presenter mounts, which holds the state.
    const overlay = document.querySelector('[data-reticle-overlay][data-reticle-state]');
    presenter.setElsewhere(true);
    expect(overlay?.getAttribute('data-reticle-elsewhere')).toBe('1');
    presenter.setElsewhere(false);
    expect(overlay?.hasAttribute('data-reticle-elsewhere')).toBe(false);
    presenter.destroy();
  });

  it('is a rule of the overlay, so every part goes with it', async () => {
    const { PRESENTER_CSS } = await import('./presenter-styles.js');
    expect(PRESENTER_CSS).toContain(
      '[data-reticle-overlay][data-reticle-elsewhere="1"]{display:none',
    );
  });
});
