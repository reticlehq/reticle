import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind } from '@reticlehq/core';
import { asSyntheticInput } from '@/actions/synthetic/synthetic-input.js';
import { TipTone } from './pointer-tip.js';
import {
  TAKEOVER_ATTR,
  TAKEOVER_TIMING,
  TakeoverCard,
  type TakeoverIntent,
} from './takeover-card.js';

const root = document.createElement('div');
root.setAttribute('data-reticle-overlay', '');
document.body.append(root);
const page = document.createElement('button');
document.body.append(page);

let card: TakeoverCard | undefined;
let driving = false;
let tone: TipTone = TipTone.ACT;
let clock = 0;
afterEach(() => {
  card?.unmount();
  root.replaceChildren();
  driving = false;
  tone = TipTone.ACT;
  clock = 0;
});

function setup(): TakeoverIntent[] {
  const sent: TakeoverIntent[] = [];
  // jsdom events are never trusted, so the test says which ones a person made.
  card = new TakeoverCard({
    emit: (i) => sent.push(i),
    tip: {
      now: () => (driving ? { tone, text: 'Clicking' } : undefined),
      clear: () => {
        driving = false;
      },
    },
    trusted: () => true,
    now: () => clock,
  });
  card.mount(root);
  return sent;
}

const press = (target: EventTarget, x = 0, y = 0): boolean =>
  target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
const shown = (): HTMLElement | null => root.querySelector(`[${TAKEOVER_ATTR}]`);
const btn = (label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === label);

describe('TakeoverCard: the person uses the page while the agent drives (design: You take over)', () => {
  it('asks only while the agent is driving', () => {
    setup();
    press(page);
    expect(shown()).toBeNull();
    driving = true;
    press(page);
    expect(shown()?.textContent).toContain('Pause agent');
  });

  it('does not say the agent drives while the tip says paused, lost, or that the run ended', () => {
    setup();
    driving = true;
    for (const quiet of [TipTone.PAUSED, TipTone.LOST, TipTone.DONE]) {
      tone = quiet;
      press(page);
      expect(shown(), quiet).toBeNull();
    }
  });

  it("never mistakes the agent's own input for the person", () => {
    setup();
    driving = true;
    asSyntheticInput(() => press(page));
    expect(shown()).toBeNull();
  });

  it('ignores a click on the HUD itself', () => {
    setup();
    driving = true;
    const hud = document.createElement('div');
    root.append(hud);
    press(hud);
    expect(shown()).toBeNull();
  });

  it("opens at the person's cursor", () => {
    setup();
    driving = true;
    press(page, 200, 150);
    expect(shown()?.style.left).toBe('216px');
    expect(shown()?.style.top).toBe('166px');
  });

  it('Pause agent hands the controls to the person and takes the tip away', () => {
    const sent = setup();
    driving = true;
    press(page);
    btn('Pause agent')?.click();
    expect(sent).toEqual([{ kind: HumanControlKind.TAKEOVER }]);
    expect(shown()?.getAttribute('data-tone')).toBe('you');
    expect(shown()?.textContent).toContain('You have the controls');
    expect(driving).toBe(false);
  });

  it('pauses by itself when the person goes on working past the soft hold', () => {
    const sent = setup();
    driving = true;
    press(page);
    clock = TAKEOVER_TIMING.SOFT_HOLD_MS - 1;
    press(page);
    expect(sent).toEqual([]);
    clock = TAKEOVER_TIMING.SOFT_HOLD_MS;
    press(page);
    expect(sent).toEqual([{ kind: HumanControlKind.TAKEOVER }]);
  });

  it('never resumes by itself: only Resume agent gives the controls back', () => {
    const sent = setup();
    driving = true;
    press(page);
    btn('Pause agent')?.click();
    clock = 60 * 60_000;
    press(page);
    expect(shown()?.textContent).toContain('Resume agent');
    btn('Resume agent')?.click();
    expect(sent[1]).toEqual({ kind: HumanControlKind.HANDBACK });
    expect(shown()).toBeNull();
  });

  it('Keep going closes the card, sends nothing, and stays quiet for two minutes', () => {
    const sent = setup();
    driving = true;
    press(page);
    btn('Keep going')?.click();
    expect(shown()).toBeNull();
    clock = TAKEOVER_TIMING.KEEP_GOING_MS - 1;
    press(page);
    expect(shown()).toBeNull();
    clock = TAKEOVER_TIMING.KEEP_GOING_MS;
    press(page);
    expect(shown()).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it('never blocks the click the person made', () => {
    setup();
    driving = true;
    expect(press(page)).toBe(true);
  });
});
