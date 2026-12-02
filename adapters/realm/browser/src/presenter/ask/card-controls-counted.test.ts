import { describe, expect, it } from 'vitest';
import { isHudControl } from '@reticlehq/core/hud';
import { controlIdOf } from '../hud-telemetry.js';
import { AskCard } from './ask-card.js';
import { PointerTip, TipTone } from './pointer-tip.js';
import { SpotlightSlot } from './spotlight.js';
import { TakeoverCard } from './takeover-card.js';

/**
 * The 4.0 cards are counted like every other HUD control: by a name core accepts, never by their
 * words (an ask's options are the agent's text). A button with no name is pressed and never counted.
 */
function unnamed(root: Element): string[] {
  return [...root.querySelectorAll('button, a[href]')]
    .filter((el) => {
      const id = controlIdOf(el);
      return id === undefined || !isHudControl(id);
    })
    .map((el) => el.outerHTML.slice(0, 100));
}

describe('ask, takeover and Spotlight buttons carry a HUD control id', () => {
  it('every button on an ask card, of every kind', () => {
    for (const ask of [
      { kind: 'choice', question: 'Which plan?', options: ['Monthly', 'Yearly'] },
      { kind: 'multi', question: 'Which seats?', options: ['A', 'B'] },
      { kind: 'confirm', question: 'Delete the test org?' },
      { kind: 'text', question: 'Which email?' },
    ]) {
      const root = document.createElement('div');
      document.body.append(root);
      const card = new AskCard({ emit: () => undefined });
      card.mount(root, undefined);
      card.show({ askId: `a-${ask.kind}`, ...ask });
      expect(root.querySelectorAll('button').length, ask.kind).toBeGreaterThan(0);
      expect(unnamed(root), ask.kind).toEqual([]);
      root.remove();
    }
  });

  it('every button on both takeover cards', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const tip = { now: () => ({ tone: TipTone.ACT, text: 'Clicking' }), clear: () => undefined };
    const card = new TakeoverCard({
      emit: () => undefined,
      tip,
      trusted: () => true,
      now: () => 0,
    });
    card.mount(root);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(unnamed(root)).toEqual([]);
    root.querySelector<HTMLButtonElement>('button:last-of-type')?.click(); // Pause agent
    expect(root.textContent).toContain('You have the controls');
    expect(unnamed(root)).toEqual([]);
    card.unmount();
    root.remove();
  });

  it('the Spotlight close button and its link', () => {
    const pointer = document.createElement('div');
    document.body.append(pointer);
    const tip = new PointerTip();
    tip.mount(pointer);
    const m = new Map<string, string>();
    const slot = new SpotlightSlot({
      store: { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) },
      now: () => 0,
    });
    slot.setSources({
      days: [],
      pushed: [{ kind: 'sponsored', id: 'ad-1', text: 'Ship faster', url: 'https://acme.test' }],
    });
    tip.spotlight(
      () => false,
      slot,
      () => true,
    );
    tip.act('Clicking "Save"');
    expect(pointer.querySelectorAll('button, a[href]').length).toBe(2);
    expect(unnamed(pointer)).toEqual([]);
    pointer.remove();
  });
});
