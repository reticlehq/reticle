import { HumanControlKind } from '@reticlehq/core';
import { isSyntheticInput } from '@/actions/synthetic/synthetic-input.js';
import type { PointerTip } from './pointer-tip.js';

/**
 * The takeover card: the person uses the page while the agent drives, and the HUD asks once.
 *
 * Design system, Takeover: a soft hold, never a lock. The person's click goes through; the card
 * only offers to pause the agent. "Pause agent" sends TAKEOVER (the agent's actions wait), then
 * "Resume agent" sends HANDBACK. "Keep going" sends nothing and stays quiet until the next run.
 * Input that Reticle dispatched is the agent, not the person (`isSyntheticInput`), and a click on
 * the HUD is a control, not a takeover.
 */
export const TAKEOVER_ATTR = 'data-reticle-takeover';

export interface TakeoverIntent {
  kind: HumanControlKind;
}

export interface TakeoverCardOptions {
  emit: (intent: TakeoverIntent) => void;
  /** The pointer tip. The card shows only while the tip says the agent acts or works. */
  tip: Pick<PointerTip, 'now' | 'clear'>;
  /** Did a person make this event? A real browser says so with `isTrusted`; tests inject it. */
  trusted?: (ev: Event) => boolean;
}

const TEXT = {
  KICKER: 'You are using the page',
  ASK: 'The agent is still driving. Pause it while you work?',
  PAUSE: 'Pause agent',
  KEEP: 'Keep going',
  PAUSED_KICKER: 'Agent paused',
  PAUSED: 'Do what you need. The agent waits until you give it back.',
  RESUME: 'Resume agent',
} as const;

const PERSON_INPUT = ['pointerdown', 'keydown'] as const;

/** The card's own element. It reuses the ask card's look: `data-reticle-ask` carries the CSS. */
function cardElement(kicker: string, body: string, buttons: HTMLButtonElement[]): HTMLElement {
  const card = document.createElement('div');
  card.setAttribute(TAKEOVER_ATTR, '');
  card.setAttribute('data-reticle-ask', 'takeover');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', kicker);
  const k = document.createElement('div');
  k.className = 'reticle-ask-kicker';
  k.textContent = kicker;
  const q = document.createElement('div');
  q.className = 'reticle-ask-why';
  q.textContent = body;
  const foot = document.createElement('div');
  foot.className = 'reticle-ask-foot';
  foot.append(...buttons);
  card.append(k, q, foot);
  card.style.right = '16px';
  card.style.bottom = '72px';
  return card;
}

function button(label: string, primary: boolean, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'reticle-ask-btn';
  b.textContent = label;
  if (primary) {
    b.setAttribute('data-primary', '');
  }
  b.addEventListener('click', onClick);
  return b;
}

export class TakeoverCard {
  readonly #options: TakeoverCardOptions;
  #root: HTMLElement | undefined;
  #card: HTMLElement | undefined;
  /**
   * "Keep going" was pressed: do not ask again until the person uses the page while the agent is
   * quiet. ponytail: a run that ends with no input in its quiet keeps the dismissal into the next;
   * reset on the tip's clear if a person says the card did not come back.
   */
  #dismissed = false;
  readonly #onInput = (ev: Event): void => this.#input(ev);

  constructor(options: TakeoverCardOptions) {
    this.#options = options;
  }

  mount(root: HTMLElement): void {
    this.unmount();
    this.#root = root;
    for (const type of PERSON_INPUT) {
      document.addEventListener(type, this.#onInput, true);
    }
  }

  unmount(): void {
    for (const type of PERSON_INPUT) {
      document.removeEventListener(type, this.#onInput, true);
    }
    this.#hide();
    this.#dismissed = false;
  }

  #input(ev: Event): void {
    if (this.#options.tip.now() === undefined) {
      this.#dismissed = false;
      return;
    }
    if (this.#card !== undefined || this.#dismissed) {
      return;
    }
    const trusted = this.#options.trusted ?? ((e: Event) => e.isTrusted);
    if (!trusted(ev) || isSyntheticInput()) {
      return;
    }
    const target = ev.target;
    if (target instanceof Node && true === this.#root?.contains(target)) {
      return;
    }
    this.#show(
      cardElement(TEXT.KICKER, TEXT.ASK, [
        button(TEXT.KEEP, false, () => {
          this.#dismissed = true;
          this.#hide();
        }),
        button(TEXT.PAUSE, true, () => this.#pause()),
      ]),
    );
  }

  #pause(): void {
    this.#options.emit({ kind: HumanControlKind.TAKEOVER });
    this.#options.tip.clear(); // the person holds the controls: no line says the agent works
    this.#show(
      cardElement(TEXT.PAUSED_KICKER, TEXT.PAUSED, [
        button(TEXT.RESUME, true, () => {
          this.#hide();
          this.#options.emit({ kind: HumanControlKind.HANDBACK });
        }),
      ]),
    );
  }

  #show(card: HTMLElement): void {
    this.#hide();
    this.#root?.appendChild(card);
    this.#card = card;
  }

  #hide(): void {
    this.#card?.remove();
    this.#card = undefined;
  }
}
