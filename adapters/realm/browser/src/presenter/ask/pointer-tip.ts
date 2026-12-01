import { NARRATION_WHY, SessionState } from '@reticlehq/core';
import { nativeClearTimeout, nativeSetTimeout } from '@/timers/native/native-timers.js';

/**
 * The pointer tip: one line next to the agent's pointer that says what happens now.
 *
 * Design system, PointerTip: the newest thing only, in the HUD colours in every theme, a status
 * edge, and words a person can trust. It lives INSIDE the pointer element, so it moves with the
 * pointer and needs no placement of its own. While the tip shows, the pointer stays (it parks):
 * the glow hides the pointer 700 ms after a step, which hid every line after the first. Reticle sees tool calls, not thought, so the idle line
 * is "Agent working", never "Thinking"; and a step that answered is shown with the glyph of how it
 * ended, never as "Done" before the effect was checked.
 */
export const TIP_ATTR = 'data-reticle-tip';

/** How the tip is drawn: the edge colour and the glyph before the words. */
export const TipTone = {
  ACT: 'act',
  OK: 'ok',
  FAIL: 'fail',
  WORK: 'work',
  /** No step for the lost window. Reticle sees steps, not thought: it says no step came, no more. */
  LOST: 'lost',
} as const;
export type TipTone = (typeof TipTone)[keyof typeof TipTone];

/** How long each kind of line stays (design system Rules board). */
export const TIP_TIMING = {
  RESULT_MS: 1600,
  FAIL_MS: 3000,
  WORKING_AFTER_MS: 4000,
  /** Design system "lost": no heartbeat for 30 s, and the run is not ended. */
  LOST_AFTER_MS: 30_000,
} as const;
export type TipTiming = Partial<Record<keyof typeof TIP_TIMING, number>>;

const WORDS = {
  WORKING: 'Agent working',
  LOST: (ms: number) => `No step from the agent for ${String(Math.round(ms / 1000))} s`,
} as const;
const GLYPH: Record<TipTone, string> = { act: '', ok: '✓', fail: '✗', work: '', lost: '✗' };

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
[data-reticle-overlay] [${TIP_ATTR}][data-tone="lost"]{border-color:#ff6f5e}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="lost"] .reticle-tip-glyph{color:#ff6f5e}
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
  /** Runs from each step: when it fires, no step came for the lost window. */
  #lostTimer: number | undefined;
  #lastStep = '';
  readonly #timing: Record<keyof typeof TIP_TIMING, number>;

  constructor(timing: TipTiming = {}) {
    this.#timing = { ...TIP_TIMING, ...timing };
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
    this.#after(this.#timing.WORKING_AFTER_MS, () => this.#working());
    if (this.#lostTimer !== undefined) {
      nativeClearTimeout(this.#lostTimer);
    }
    this.#lostTimer = nativeSetTimeout(() => this.#lost(), this.#timing.LOST_AFTER_MS);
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
    if (this.#lostTimer !== undefined) {
      nativeClearTimeout(this.#lostTimer);
      this.#lostTimer = undefined;
    }
    this.#el?.removeAttribute('data-tone');
  }

  #working(): void {
    this.#paint(TipTone.WORK, WORDS.WORKING);
    if (this.#why !== undefined) {
      this.#why.textContent = '';
    }
  }

  /** The run is not ended, so the line stays until the next step or the end. */
  #lost(): void {
    this.#lostTimer = undefined;
    this.#cancel();
    this.#paint(TipTone.LOST, WORDS.LOST(this.#timing.LOST_AFTER_MS));
    if (this.#why !== undefined) {
      this.#why.textContent = '';
    }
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
