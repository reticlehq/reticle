import { HumanControlKind } from '@reticlehq/core';
import { isSyntheticInput } from '@/actions/synthetic/synthetic-input.js';
import { nativeNow } from '@/timers/native/native-timers.js';
import { TipTone, type PointerTip } from './pointer-tip.js';
import { TipSide, tipRoom, type Box } from './tip-room.js';

/**
 * The takeover card: the person uses the page while the agent drives, and the HUD asks once.
 *
 * Design system, "You take over": a soft hold, never a lock. The person's click goes through, and
 * a card at their cursor offers "Pause agent" or "Keep going". A person who goes on working past
 * the soft hold has taken over, so the card pauses the agent by itself. Paused, it says "You have
 * the controls" and never resumes alone: only "Resume agent" sends HANDBACK. "Keep going" sends
 * nothing and keeps the card away for two minutes. Input that Reticle dispatched is the agent, not
 * the person (`isSyntheticInput`), and a click on the HUD is a control, not a takeover.
 */
export const TAKEOVER_ATTR = 'data-reticle-takeover';

/** The design board's timings. */
export const TAKEOVER_TIMING = {
  SOFT_HOLD_MS: 3000,
  KEEP_GOING_MS: 120_000,
} as const;

export interface TakeoverIntent {
  kind: HumanControlKind;
}

export interface TakeoverCardOptions {
  emit: (intent: TakeoverIntent) => void;
  /** The pointer tip. The card shows only while the tip says the agent acts or works. */
  tip: Pick<PointerTip, 'now' | 'clear'>;
  /** Did a person make this event? A real browser says so with `isTrusted`; tests inject it. */
  trusted?: (ev: Event) => boolean;
  now?: () => number;
  /** Parts of Reticle the card must not cover (the control panel). */
  avoid?: () => readonly Box[];
}

const TEXT = {
  // The design board's words (PgTips: takeover, human).
  KICKER: "You are in the agent's window",
  ASK: 'Its next step waits 3 s.',
  ASK_SHARED: 'Person detection is off. Press Pause agent to stop it.',
  PAUSE: 'Pause agent',
  KEEP: 'Keep going',
  YOU_KICKER: 'You have the controls',
  YOU: 'The agent waits. Nothing it does moves.',
  RESUME: 'Resume agent',
} as const;

const Tone = { ASK: 'ask', YOU: 'you' } as const;
/** Every part of Reticle on the page carries this. */
const OVERLAY = '[data-reticle-overlay]';
type Tone = (typeof Tone)[keyof typeof Tone];

const PERSON_INPUT = ['pointerdown', 'keydown'] as const;
/** The tip tones that mean an agent is driving. Paused and ended runs are not taken over. */
const DRIVING: ReadonlySet<string> = new Set([TipTone.ACT, TipTone.OK, TipTone.FAIL, TipTone.WORK]);
const CARD = { WIDTH: 340, HEIGHT: 130, GAP: 16 } as const;

/**
 * Where the card goes: beside the person's cursor, on the side where it covers no part of Reticle
 * (the control panel), kept inside the window.
 */
function cardAt(x: number, y: number, avoid: readonly Box[]): { left: number; top: number } {
  const size = { width: CARD.WIDTH, height: CARD.HEIGHT };
  const view = { width: window.innerWidth, height: window.innerHeight };
  const side = tipRoom({ x, y }, size, view, avoid, { X: CARD.GAP, Y: CARD.GAP });
  const right = TipSide.RIGHT_BELOW === side || TipSide.RIGHT_ABOVE === side;
  const below = TipSide.RIGHT_BELOW === side || TipSide.LEFT_BELOW === side;
  const left = Math.min(
    Math.max(CARD.GAP, right ? x + CARD.GAP : x - CARD.GAP - CARD.WIDTH),
    view.width - CARD.WIDTH - CARD.GAP,
  );
  const top = Math.min(
    Math.max(CARD.GAP, below ? y + CARD.GAP : y - CARD.GAP - CARD.HEIGHT),
    view.height - CARD.HEIGHT - CARD.GAP,
  );
  return { left, top };
}

/** The point of the person's input: the cursor for a click, the focused field for a key. */
function inputPoint(ev: Event): { x: number; y: number } {
  if (ev instanceof MouseEvent) {
    return { x: ev.clientX, y: ev.clientY };
  }
  const rect = document.activeElement?.getBoundingClientRect();
  return rect === undefined ? { x: 0, y: 0 } : { x: rect.left, y: rect.bottom };
}

/** The card's own element. It reuses the ask card's look: `data-reticle-ask` carries the CSS. */
function cardElement(
  tone: Tone,
  kicker: string,
  body: string,
  buttons: HTMLButtonElement[],
): HTMLElement {
  const card = document.createElement('div');
  card.setAttribute(TAKEOVER_ATTR, '');
  card.setAttribute('data-reticle-ask', 'takeover');
  card.setAttribute('data-tone', tone);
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
  return card;
}

/** The HUD telemetry name of each takeover button: `takeover-btn.<key>`. */
const TakeoverBtn = { KEEP: 'keep', PAUSE: 'pause', RESUME: 'resume' } as const;
type TakeoverBtn = (typeof TakeoverBtn)[keyof typeof TakeoverBtn];

function button(
  label: string,
  key: TakeoverBtn,
  primary: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('data-reticle-takeover-btn', key);
  b.className = 'reticle-ask-btn';
  b.textContent = label;
  if (primary) {
    b.setAttribute('data-primary', '');
  }
  b.addEventListener('click', onClick);
  return b;
}

/** The paused card's green edge: the person's colour, as on the design board. */
export const TAKEOVER_CSS: string = `
[data-reticle-overlay] [${TAKEOVER_ATTR}][data-tone="you"]{border-color:var(--reticle-hud-pass)}
[data-reticle-overlay] [${TAKEOVER_ATTR}][data-tone="you"] .reticle-ask-kicker{color:var(--reticle-hud-pass)}
`;

export class TakeoverCard {
  readonly #options: TakeoverCardOptions;
  readonly #now: () => number;
  #root: HTMLElement | undefined;
  #card: HTMLElement | undefined;
  #tone: Tone | undefined;
  /** When the asking card opened: the soft hold runs from here. */
  #askedAt = 0;
  /** "Keep going" keeps the card away until this time. */
  #quietUntil = 0;
  /** Another automation driver shares this tab: stop only the automatic pause after the soft hold. */
  #sharedDriver = false;
  readonly #onInput = (ev: Event): void => this.#input(ev);

  constructor(options: TakeoverCardOptions) {
    this.#options = options;
    this.#now = options.now ?? nativeNow;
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
    this.#quietUntil = 0;
  }

  #fromPerson(ev: Event): boolean {
    const trusted = this.#options.trusted ?? ((e: Event) => e.isTrusted);
    if (!trusted(ev) || isSyntheticInput()) {
      return false;
    }
    const target = ev.target;
    // Any part of Reticle (this card, the control panel) is not the person working on the page.
    if (target instanceof Element && null !== target.closest(OVERLAY)) {
      return false;
    }
    return !(target instanceof Node && true === this.#root?.contains(target));
  }

  #input(ev: Event): void {
    if (Tone.YOU === this.#tone || !this.#fromPerson(ev)) {
      return;
    }
    const now = this.#now();
    if (Tone.ASK === this.#tone) {
      if (!this.#sharedDriver && now - this.#askedAt >= TAKEOVER_TIMING.SOFT_HOLD_MS) {
        this.#pause(); // the person went on working: they have taken over
      }
      return;
    }
    const tip = this.#options.tip.now();
    if (tip === undefined || !DRIVING.has(tip.tone) || now < this.#quietUntil) {
      return;
    }
    this.#askedAt = now;
    const body = this.#sharedDriver ? TEXT.ASK_SHARED : TEXT.ASK;
    const card = cardElement(Tone.ASK, TEXT.KICKER, body, [
      button(TEXT.KEEP, TakeoverBtn.KEEP, false, () => {
        this.#quietUntil = this.#now() + TAKEOVER_TIMING.KEEP_GOING_MS;
        this.#hide();
      }),
      button(TEXT.PAUSE, TakeoverBtn.PAUSE, true, () => this.#pause()),
    ]);
    const { x, y } = inputPoint(ev);
    const at = cardAt(x, y, this.#options.avoid?.() ?? []);
    card.style.left = `${String(at.left)}px`;
    card.style.top = `${String(at.top)}px`;
    this.#show(Tone.ASK, card);
  }

  #pause(): void {
    const at =
      this.#card === undefined
        ? undefined
        : { left: this.#card.style.left, top: this.#card.style.top };
    this.#options.emit({ kind: HumanControlKind.TAKEOVER });
    this.#options.tip.clear(); // the person holds the controls: no line says the agent works
    const card = cardElement(Tone.YOU, TEXT.YOU_KICKER, TEXT.YOU, [
      button(TEXT.RESUME, TakeoverBtn.RESUME, true, () => this.handBack()),
    ]);
    card.style.left = at?.left ?? '';
    card.style.top = at?.top ?? '';
    this.#show(Tone.YOU, card);
  }

  /** Whether the person has the controls ("You have the controls" shows). */
  holding(): boolean {
    return Tone.YOU === this.#tone;
  }

  /** Give the controls back to the agent: the run bar's "Resume agent", as the card's own button. */
  handBack(): void {
    this.#hide();
    this.#options.emit({ kind: HumanControlKind.HANDBACK });
  }

  /** The panel handed the controls back itself: forget the takeover, and say nothing. */
  release(): void {
    this.#hide();
  }
  /** Another driver shares this tab: stop only the automatic pause; keep any open card. */
  setSharedDriver(shared: boolean): void {
    this.#sharedDriver = shared;
  }
  /** Whether a takeover card is on screen: nothing else speaks over it. */
  showing(): boolean {
    return this.#card !== undefined;
  }

  #show(tone: Tone, card: HTMLElement): void {
    this.#hide();
    this.#root?.appendChild(card);
    this.#card = card;
    this.#tone = tone;
  }

  #hide(): void {
    this.#card?.remove();
    this.#card = undefined;
    this.#tone = undefined;
  }
}
