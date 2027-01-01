/**
 * Asked for (founder, 2026-12-03): nothing of Reticle overlaps on the page. The pointer tip sat at
 * one place beside the pointer, so a step near the panel's corner put the tip over the panel, and a
 * step near the right edge put it off the screen.
 */
import { describe, expect, it } from 'vitest';
import { TipSide, tipRoom } from './tip-room.js';

const viewport = { width: 1280, height: 800 };
const size = { width: 200, height: 40 };
/** The control panel in the bottom-right corner. */
const panel = { left: 900, top: 400, right: 1264, bottom: 784 };

describe('where the pointer tip goes', () => {
  it('stays right and below the pointer when there is room', () => {
    expect(tipRoom({ x: 100, y: 100 }, size, viewport, [panel])).toBe(TipSide.RIGHT_BELOW);
  });

  it('goes left of the pointer when the panel is to its right', () => {
    expect(tipRoom({ x: 800, y: 500 }, size, viewport, [panel])).toBe(TipSide.LEFT_BELOW);
  });

  it('goes above the pointer at the bottom of the screen', () => {
    expect(tipRoom({ x: 100, y: 780 }, size, viewport, [])).toBe(TipSide.RIGHT_ABOVE);
  });

  it('goes left at the right edge of the screen', () => {
    expect(tipRoom({ x: 1200, y: 100 }, size, viewport, [])).toBe(TipSide.LEFT_BELOW);
  });

  it('keeps the side that covers least when no side is clear', () => {
    const everywhere = { left: 0, top: 0, right: 1280, bottom: 800 };
    expect(tipRoom({ x: 100, y: 100 }, size, viewport, [everywhere])).toBe(TipSide.RIGHT_BELOW);
  });
});
