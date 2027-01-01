/**
 * Asked for: one pointer for Reticle, whatever it drives. The computer realm's pointer is a dark
 * arrow with an edge whose orange and blue colours turn round it; the browser's was a white ring.
 * An agent that drove a page and an app in one task showed two different pointers. The browser
 * pointer is now the computer's arrow, and its tip is the point it acts on.
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { moveCursor, POINTER_OUTLINE, pointerHtml } from './presenter-effects.js';
import { PRESENTER_DESIGN_TOKENS_CSS } from '../presenter-design-tokens.js';
import { Presenter } from '../presenter.js';

describe('the pointer', () => {
  it("is the computer realm's arrow: the same outline, a dark body and a turning two-colour edge", () => {
    expect(POINTER_OUTLINE).toEqual([
      [0, 0],
      [0, 21],
      [5.6, 16],
      [9.4, 24.6],
      [13, 23],
      [9.2, 14.6],
      [16.4, 14.6],
    ]);
    const host = document.createElement('div');
    host.innerHTML = pointerHtml();
    const body = host.querySelector('[data-reticle-pointer-body]');
    expect(body?.getAttribute('fill')).toBe('var(--reticle-pointer-fill)');
    expect(body?.getAttribute('stroke')).toMatch(/^url\(#/);
    expect(host.querySelector('animateTransform')?.getAttribute('type')).toBe('rotate');
  });

  it('takes its colours and its turn from the design tokens', () => {
    for (const token of [
      '--reticle-pointer-fill',
      '--reticle-pointer-edge-a',
      '--reticle-pointer-edge-b',
      '--reticle-pointer-edge-width',
    ]) {
      expect(PRESENTER_DESIGN_TOKENS_CSS).toContain(token);
    }
  });

  it('puts its tip on the point it goes to', () => {
    const cursor = document.createElement('div');
    moveCursor(cursor, 120, 80);
    expect(cursor.style.transform).toBe('translate(120px, 80px)');
    expect(cursor.getAttribute('data-on')).toBe('1');
  });

  it('is the arrow in a mounted HUD, past the markup sanitizer', () => {
    const presenter = new Presenter();
    presenter.mount();
    expect(
      document.querySelector('[data-reticle-cursor] svg polygon[data-reticle-pointer-body]'),
    ).not.toBeNull();
    presenter.destroy();
  });
});
