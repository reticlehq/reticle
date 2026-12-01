import { NARRATION_WHY, SessionState } from '@reticlehq/core';
import { nativeClearTimeout, nativeNow, nativeSetTimeout } from '@/timers/native/native-timers.js';

/**
 * The pointer tip: one line next to the agent's pointer that says what happens now.
 *
 * Design system, PointerTip: the newest thing only, in the HUD colours in every theme, a status
 * edge, and words a person can trust. It lives INSIDE the pointer element, so it moves with the
 * pointer and needs no placement of its own. While the tip shows, the pointer stays (it parks):
 * the glow hides the pointer 700 ms after a step, which hid every line after the first.
 *
 * Reticle sees tool calls, not thought, so the idle line is "Agent working", never "Thinking", and
 * from a minute on it says for how long ("Agent working · 1m 20s"). A long think is not a lost
 * agent: "lost" needs a heartbeat that stopped, which the tip does not have yet. A step that
 * answered is shown with the glyph of how it ended, never as "Done" before the effect was checked.
 */
export const TIP_ATTR = 'data-reticle-tip';

/** How the tip is drawn: the edge colour and the glyph before the words. */
export const TipTone = {
  ACT: 'act',
  OK: 'ok',
  FAIL: 'fail',
  WORK: 'work',
} as const;
export type TipTone = (typeof TipTone)[keyof typeof TipTone];

/** How long each kind of line stays (design system Rules board). */
export const TIP_TIMING = {
  RESULT_MS: 1600,
  FAIL_MS: 3000,
  WORKING_AFTER_MS: 4000,
  /** From here the working line says how long since the last step. */
  SHOW_TIME_AFTER_MS: 60_000,
  /** The design's "Waiting 90 s": after this much quiet the tip leaves. */
  WAITING_FADE_MS: 90_000,
  /** How often the working line counts up. */
  TICK_MS: 1000,
} as const;
export type TipTiming = Partial<Record<keyof typeof TIP_TIMING, number>>;

/** "1m 20s", the design's form of a duration on the tip. */
function since(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return 0 === minutes ? `${String(seconds)}s` : `${String(minutes)}m ${String(seconds % 60)}s`;
}

const WORDS = {
  WORKING: 'Agent working',
  workingFor: (ms: number) => `Agent working · ${since(ms)}`,
} as const;
const GLYPH: Record<TipTone, string> = { act: '', ok: '✓', fail: '✗', work: '' };

export const TIP_CSS = `
[data-reticle-overlay] [${TIP_ATTR}]{position:absolute;left:22px;top:24px;display:none;align-items:center;gap:6px;max-width:340px;padding:6px 10px;border-radius:var(--reticle-hud-radius-md);background:var(--reticle-hud-ground);color:var(--reticle-hud-text);border:1px solid var(--reticle-hud-border-strong);box-shadow:0 6px 18px rgba(0,0,0,.4);font:500 13px/18px 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;white-space:nowrap;pointer-events:none}
[data-reticle-overlay] [${TIP_ATTR}][data-tone]{display:inline-flex}
[data-reticle-overlay] [data-reticle-cursor]:has([${TIP_ATTR}][data-tone]){opacity:1}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-text{overflow:hidden;text-overflow:ellipsis;min-width:0}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-why{display:block;font-size:11.5px;line-height:15px;color:var(--reticle-hud-text-muted);overflow:hidden;text-overflow:ellipsis}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-why:empty{display:none}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="act"]{border-color:var(--reticle-c-active,#3b82f6)}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="ok"] .reticle-tip-glyph{color:#35d495}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="fail"]{border-color:#ff6f5e}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="fail"] .reticle-tip-glyph{color:#ff6f5e}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="work"]{color:var(--reticle-hud-text-muted)}
@media (prefers-reduced-motion:no-preference){[data-reticle-overlay] [${TIP_ATTR}]{transition:opacity .18s ease}}
`;

/** One tip per pointer. Every call replaces what it said: the newest thing only. */
export class PointerTip {
  #el: HTMLElement | undefined;
  #glyph: HTMLElement | undefined;
  #text: HTMLElement | undefined;
  #why: HTMLElement | undefined;
  /** The agent's reason for its next step, shown under it once that step starts. */
  #pendingWhy = '';
  #timer: number | undefined;
  #lastStep = '';
  /** When the last step started: the working line counts from here. */
  #stepAt = 0;
  readonly #timing: Record<keyof typeof TIP_TIMING, number>;
  readonly #now: () => number;

  constructor(timing: TipTiming = {}, now: () => number = nativeNow) {
    this.#timing = { ...TIP_TIMING, ...timing };
    this.#now = now;
  }

  mount(pointer: HTMLElement | undefined): void {
    if (pointer === undefined) {
      return;
    }
    const el = document.createElement('div');
    el.setAttribute(TIP_ATTR, '');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    const glyph = document.createElement('span');
    glyph.className = 'reticle-tip-glyph';
    const text = document.createElement('span');
    text.className = 'reticle-tip-text';
    const why = document.createElement('span');
    why.className = 'reticle-tip-why';
    const words = document.createElement('span');
    words.append(text, why);
    el.append(glyph, words);
    pointer.append(el);
    this.#el = el;
    this.#glyph = glyph;
    this.#text = text;
    this.#why = why;
  }

  /** A narration reached the HUD. A `why` is the reason for the next step: kept until it starts. */
  heard(level: string, text: string): void {
    if (NARRATION_WHY === level) {
      this.#pendingWhy = text;
    }
  }

  /** What the tip says now, or undefined when hidden. */
  now(): { tone: TipTone; text: string } | undefined {
    const tone = this.#el?.getAttribute('data-tone');
    if (null === tone || tone === undefined) {
      return undefined;
    }
    return { tone: tone as TipTone, text: this.#text?.textContent ?? '' };
  }

  /** An action starts: name it. */
  act(text: string): void {
    this.#lastStep = text;
    this.#paint(TipTone.ACT, text);
    if (this.#why !== undefined) {
      this.#why.textContent = this.#pendingWhy;
    }
    this.#pendingWhy = '';
    this.#stepAt = this.#now();
    this.#after(this.#timing.WORKING_AFTER_MS, () => this.#working());
  }

  /** The action answered: its glyph for a moment, then "Agent working" while the agent thinks. */
  result(ok: boolean): void {
    if (TipTone.ACT !== this.now()?.tone) {
      return; // an outcome with no step running (a verdict row, a note) is not this tip's to show
    }
    const tone = ok ? TipTone.OK : TipTone.FAIL;
    this.#paint(tone, this.#lastStep);
    this.#after(ok ? this.#timing.RESULT_MS : this.#timing.FAIL_MS, () => this.#working());
  }

  /**
   * The session changed state. A yield, an end or a pause means the agent does not work now, so
   * the tip leaves: "Agent working" must not stay up for its fade after the agent handed back.
   */
  follow(state: SessionState): void {
    if (SessionState.ACTIVE !== state) {
      this.clear();
    }
  }

  /** The run ended or the person took over: the tip leaves. */
  clear(): void {
    this.#cancel();
    this.#el?.removeAttribute('data-tone');
  }

  /** Between steps: "Agent working", the time from a minute on, and gone after the wait. */
  #working(): void {
    const quiet = this.#now() - this.#stepAt;
    if (quiet >= this.#timing.WAITING_FADE_MS) {
      this.clear();
      return;
    }
    const words =
      quiet >= this.#timing.SHOW_TIME_AFTER_MS ? WORDS.workingFor(quiet) : WORDS.WORKING;
    this.#paint(TipTone.WORK, words);
    if (this.#why !== undefined) {
      this.#why.textContent = '';
    }
    this.#after(this.#timing.TICK_MS, () => this.#working());
  }

  #paint(tone: TipTone, text: string): void {
    if (this.#el === undefined || this.#glyph === undefined || this.#text === undefined) {
      return;
    }
    this.#el.setAttribute('data-tone', tone);
    this.#glyph.textContent = GLYPH[tone];
    this.#glyph.hidden = 0 === GLYPH[tone].length;
    this.#text.textContent = text;
  }

  #after(ms: number, then: () => void): void {
    this.#cancel();
    this.#timer = nativeSetTimeout(then, ms);
  }

  #cancel(): void {
    if (this.#timer !== undefined) {
      nativeClearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }
}
