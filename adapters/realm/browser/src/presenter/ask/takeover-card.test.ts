import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind, RETICLE_INPUT_HELD_KEY } from '@reticlehq/core';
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

  /*
   * Seen on a long TodoMVC drive: real input (CDP) is trusted, so the agent's own Enter presses
   * opened the card and then paused the run as a takeover, with nobody at the machine.
   */
  it("never mistakes the agent's real input (driver keys and pointer) for the person", () => {
    const sent = setup();
    driving = true;
    const held = window as unknown as Record<string, unknown>;
    held[RETICLE_INPUT_HELD_KEY] = [];
    try {
      press(page);
      clock = TAKEOVER_TIMING.SOFT_HOLD_MS + 1;
      press(page);
    } finally {
      delete held[RETICLE_INPUT_HELD_KEY];
    }
    expect(shown()).toBeNull();
    expect(sent).toEqual([]);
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

  // Asked for (founder, 2026-12-03): the box where the person takes over must not overlap the
  // control panel. It opened at the person's cursor whatever was there.
  it('opens clear of the control panel', () => {
    const sent: TakeoverIntent[] = [];
    const panel = { left: 600, top: 300, right: 1000, bottom: 760 };
    card = new TakeoverCard({
      emit: (i) => sent.push(i),
      tip: { now: () => ({ tone, text: 'Clicking' }), clear: () => undefined },
      trusted: () => true,
      now: () => clock,
      avoid: () => [panel],
    });
    card.mount(root);
    press(page, 560, 400);
    const el = shown();
    const left = Number.parseFloat(el?.style.left ?? '0');
    const top = Number.parseFloat(el?.style.top ?? '0');
    // The card is 340 by 130 (CARD): at the cursor it would cover the panel.
    const over =
      left < panel.right && panel.left < left + 340 && top < panel.bottom && panel.top < top + 130;
    expect(over).toBe(false);
  });

  it('forgets a takeover the panel handed back, so the next click asks again', () => {
    const sent = setup();
    driving = true;
    press(page, 40, 40);
    btn('Pause agent')?.click();
    card?.release();
    driving = true;
    press(page, 40, 40);
    expect(btn('Pause agent')).toBeDefined();
    expect(sent.map((i) => i.kind)).toEqual([HumanControlKind.TAKEOVER]);
  });

  // Seen in the e2e battery: a press on the control panel (its own root, not this card's) asked the
  // person if the agent should pause. Nothing of Reticle's own is the person taking over.
  it('does not ask when the person presses a part of Reticle', () => {
    setup();
    driving = true;
    const panel = document.createElement('div');
    panel.setAttribute('data-reticle-overlay', '');
    const pause = document.createElement('button');
    panel.append(pause);
    document.body.append(panel);
    press(pause, 900, 700);
    expect(shown()).toBeNull();
    panel.remove();
  });

  it('stops only automatic pause after the soft hold when sharedDriver is on, keeping the ask card and active pause', () => {
    const sent = setup();
    driving = true;
    card?.setSharedDriver(true);
    press(page);
    // The ask card still appears so a person can pause manually.
    expect(shown()?.textContent).toContain('Pause agent');
    expect(shown()?.textContent).toContain('Person detection is off');

    // Continued input past the soft hold does NOT auto-pause.
    clock = TAKEOVER_TIMING.SOFT_HOLD_MS + 1;
    press(page);
    expect(sent).toEqual([]);
    expect(card?.holding()).toBe(false);
    expect(shown()?.textContent).toContain('Pause agent');

    // A person can still click "Pause agent" explicitly to take over.
    shown()?.querySelector<HTMLButtonElement>('[data-reticle-takeover-btn="pause"]')?.click();
    expect(sent).toEqual([{ kind: HumanControlKind.TAKEOVER }]);
    expect(card?.holding()).toBe(true);
    expect(shown()?.textContent).toContain('You have the controls');

    // Turning sharedDriver on/off again while paused does NOT release or hide the takeover card.
    card?.setSharedDriver(false);
    card?.setSharedDriver(true);
    expect(card?.holding()).toBe(true);
    expect(shown()?.textContent).toContain('You have the controls');

    // Turning sharedDriver off after handback restores automatic soft-hold pause.
    card?.handBack();
    card?.setSharedDriver(false);
    driving = true;
    clock += 1000;
    press(page);
    clock += TAKEOVER_TIMING.SOFT_HOLD_MS;
    press(page);
    expect(sent).toEqual([
      { kind: HumanControlKind.TAKEOVER },
      { kind: HumanControlKind.HANDBACK },
      { kind: HumanControlKind.TAKEOVER },
    ]);
  });
});
