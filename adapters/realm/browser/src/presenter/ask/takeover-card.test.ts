import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind } from '@reticlehq/core';
import { asSyntheticInput } from '@/actions/synthetic/synthetic-input.js';
import { TipTone } from './pointer-tip.js';
import { TAKEOVER_ATTR, TakeoverCard, type TakeoverIntent } from './takeover-card.js';

const root = document.createElement('div');
root.setAttribute('data-reticle-overlay', '');
document.body.append(root);
const page = document.createElement('button');
document.body.append(page);

let card: TakeoverCard | undefined;
let driving = false;
afterEach(() => {
  card?.unmount();
  root.replaceChildren();
  driving = false;
});

function setup(): TakeoverIntent[] {
  const sent: TakeoverIntent[] = [];
  // jsdom events are never trusted, so the test says which ones a person made.
  card = new TakeoverCard({
    emit: (i) => sent.push(i),
    tip: {
      now: () => (driving ? { tone: TipTone.ACT, text: 'Clicking' } : undefined),
      clear: () => {
        driving = false;
      },
    },
    trusted: () => true,
  });
  card.mount(root);
  return sent;
}

const press = (target: EventTarget): boolean =>
  target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
const shown = (): HTMLElement | null => root.querySelector(`[${TAKEOVER_ATTR}]`);
const btn = (label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === label);

describe('TakeoverCard: the person uses the page while the agent drives', () => {
  it('asks only while the agent is driving', () => {
    setup();
    press(page);
    expect(shown()).toBeNull();
    driving = true;
    press(page);
    expect(shown()).not.toBeNull();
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

  it('pauses the agent, then gives it back', () => {
    const sent = setup();
    driving = true;
    press(page);
    btn('Pause agent')?.click();
    expect(sent).toEqual([{ kind: HumanControlKind.TAKEOVER }]);
    expect(shown()?.textContent).toContain('Resume agent');
    btn('Resume agent')?.click();
    expect(sent[1]).toEqual({ kind: HumanControlKind.HANDBACK });
    expect(shown()).toBeNull();
  });

  it('stays paused while the run goes quiet: only the person gives it back', () => {
    setup();
    driving = true;
    press(page);
    btn('Pause agent')?.click();
    driving = false;
    press(page);
    expect(shown()?.textContent).toContain('Resume agent');
  });

  it('takes the tip away while the person holds the controls', () => {
    setup();
    driving = true;
    press(page);
    btn('Pause agent')?.click();
    expect(driving).toBe(false);
  });

  it('keep going closes the card and sends nothing', () => {
    const sent = setup();
    driving = true;
    press(page);
    btn('Keep going')?.click();
    expect(shown()).toBeNull();
    expect(sent).toEqual([]);
  });

  it('does not ask again in the same run after keep going', () => {
    setup();
    driving = true;
    press(page);
    btn('Keep going')?.click();
    press(page);
    expect(shown()).toBeNull();
  });

  it('asks again once the person used the page while the agent was quiet', () => {
    setup();
    driving = true;
    press(page);
    btn('Keep going')?.click();
    driving = false;
    press(page);
    driving = true;
    press(page);
    expect(shown()).not.toBeNull();
  });

  it('never blocks the click the person made', () => {
    setup();
    driving = true;
    expect(press(page)).toBe(true);
  });
});
