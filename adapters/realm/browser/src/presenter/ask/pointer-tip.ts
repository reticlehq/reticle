import {
  NARRATION_ELSEWHERE,
  NARRATION_HERE,
  NARRATION_WHY,
  SessionState,
  type PresenterTone,
} from '@reticlehq/core';
import { nativeClearTimeout, nativeNow, nativeSetTimeout } from '@/timers/native/native-timers.js';
import { readSpotlightLines } from '@reticlehq/core/hud';
import {
  SpotlightKind,
  SpotlightSlot,
  spotlightMayStay,
  type SpotlightCandidate,
  type SpotlightSources,
} from './spotlight.js';
import { TIP_GAP, tipRoom, type Box } from './tip-room.js';

/** The tip's size before it was ever drawn: its widest, one line. */
const TIP_SIZE_GUESS = { width: 340, height: 32 } as const;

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
 * agent: "lost" is only for an agent whose MCP link closed (`agents(0)`). A step that
 * answered is shown with the glyph of how it ended, never as "Done" before the effect was checked.
 */
export const TIP_ATTR = 'data-reticle-tip';
/** The Spotlight row under the tip's words (spotlight.ts holds the rules for when it shows). */
export const SPOT_ATTR = 'data-reticle-spot';
/** The HUD telemetry name of the Spotlight's link and ×: `spotlight-btn.<key>`. Never its words. */
const SPOT_BTN_ATTR = 'data-reticle-spotlight-btn';
const SpotBtn = { OPEN: 'open', CLOSE: 'close' } as const;

/** How the tip is drawn: the edge colour and the glyph before the words. */
export const TipTone = {
  ACT: 'act',
  OK: 'ok',
  FAIL: 'fail',
  WORK: 'work',
  /** The person pressed Pause: the agent waits (design: "paused"). */
  PAUSED: 'paused',
  /** The agent ended the run (design: "done"). Fades. */
  DONE: 'done',
  /** No agent is connected: its MCP link closed, and the run is not ended (design: "lost"). */
  LOST: 'lost',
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
  /** The design's "Run ended · fades in 1.5 s". */
  DONE_MS: 1500,
  /** The design's "agent lost 30 s": no agent connected for this long. */
  LOST_AFTER_MS: 30_000,
  /** "Run ended" stays this long when a Spotlight line shows under it, so it can be read. */
  SPOT_DONE_MS: 6000,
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
  PAUSED: 'Paused. The agent waits.',
  DONE: 'Run ended',
  lost: (ms: number) => `Agent stopped answering · ${String(Math.round(ms / 1000))} s`,
  STAR: '★',
  SPONSORED: 'Sponsored',
  CLOSE: 'Close',
  CLOSE_GLYPH: '×',
} as const;
const GLYPH: Record<TipTone, string> = {
  act: '',
  ok: '✓',
  fail: '✗',
  work: '',
  paused: '❚❚',
  done: '◉',
  lost: '✗',
};

export const TIP_CSS: string = `
[data-reticle-overlay] [${TIP_ATTR}]{position:absolute;left:22px;top:24px;display:none;align-items:center;gap:6px;max-width:340px;padding:6px 10px;border-radius:var(--reticle-hud-radius-md);background:var(--reticle-hud-ground);color:var(--reticle-hud-text);border:1px solid var(--reticle-hud-border-strong);box-shadow:0 6px 18px rgba(0,0,0,.4);font:500 13px/18px 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;white-space:nowrap;pointer-events:none}
[data-reticle-overlay] [${TIP_ATTR}][data-tone]{display:inline-flex}
[data-reticle-overlay][data-reticle-no-tip] [${TIP_ATTR}]{display:none!important}
[data-reticle-overlay] [${TIP_ATTR}][data-side="left-below"]{transform:translateX(calc(-100% - ${String(2 * TIP_GAP.X)}px))}
[data-reticle-overlay] [${TIP_ATTR}][data-side="right-above"]{transform:translateY(calc(-100% - ${String(2 * TIP_GAP.Y)}px))}
[data-reticle-overlay] [${TIP_ATTR}][data-side="left-above"]{transform:translate(calc(-100% - ${String(2 * TIP_GAP.X)}px),calc(-100% - ${String(2 * TIP_GAP.Y)}px))}
[data-reticle-overlay] [data-reticle-cursor]:has([${TIP_ATTR}][data-tone]){opacity:1}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-text{overflow:hidden;text-overflow:ellipsis;min-width:0}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-why{display:block;font-size:11.5px;line-height:15px;color:var(--reticle-hud-text-muted);overflow:hidden;text-overflow:ellipsis}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-why:empty{display:none}
[data-reticle-overlay] [${TIP_ATTR}] .reticle-tip-words{display:flex;flex-direction:column;min-width:0}
[data-reticle-overlay] [${SPOT_ATTR}]{display:flex;align-items:center;gap:6px;margin-top:5px;padding-top:5px;border-top:1px solid var(--reticle-hud-border);font-size:12px;line-height:16px;color:var(--reticle-hud-text);min-width:0}
[data-reticle-overlay] [${SPOT_ATTR}]:empty{display:none}
[data-reticle-overlay] [${SPOT_ATTR}] .reticle-spot-star{color:var(--reticle-hud-brand)}
[data-reticle-overlay] [${SPOT_ATTR}] .reticle-spot-text{overflow:hidden;text-overflow:ellipsis;min-width:0;color:inherit;text-decoration:none}
[data-reticle-overlay] [${SPOT_ATTR}] a.reticle-spot-text{pointer-events:auto;text-decoration:underline;text-underline-offset:2px}
[data-reticle-overlay] [${SPOT_ATTR}] .reticle-spot-sub,[data-reticle-overlay] [${SPOT_ATTR}] .reticle-spot-label{color:var(--reticle-hud-text-muted);font-size:11.5px}
[data-reticle-overlay] [${SPOT_ATTR}] button{pointer-events:auto;margin-left:auto;padding:0 4px;border:0;background:none;color:var(--reticle-hud-text-muted);font:inherit;font-size:14px;line-height:16px;cursor:pointer}
[data-reticle-overlay] [${SPOT_ATTR}] button:hover{color:var(--reticle-hud-text)}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="act"]{border-color:var(--reticle-c-active,#3b82f6)}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="ok"] .reticle-tip-glyph{color:#35d495}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="fail"]{border-color:#ff6f5e}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="fail"] .reticle-tip-glyph{color:#ff6f5e}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="work"]{color:var(--reticle-hud-text-muted)}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="paused"]{border-color:var(--reticle-hud-brand)}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="paused"] .reticle-tip-glyph{color:var(--reticle-hud-brand)}
[data-reticle-overlay] [${TIP_ATTR}][data-tone="done"] .reticle-tip-glyph{color:var(--reticle-hud-text-muted)}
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
  /** The daemon said the agent drives a lease, and has not said it came back. */
  #elsewhere = false;
  #timer: number | undefined;
  /** Runs while no agent is connected: when it fires, the agent is lost. */
  #lostTimer: number | undefined;
  /**
   * The agents connected at the last report. Lost is a DROP from some to none: a run with no agent
   * ever (a CLI replay, the Harness) has no agent to lose, so it is never called lost.
   */
  #agentCount = 0;
  #lastStep = '';
  /** When the last step started: the working line counts from here. */
  #stepAt = 0;
  /** Steps the agent took this run: the run bar's "4 of 9". Zero again when the run ends. */
  #steps = 0;
  #spot: HTMLElement | undefined;
  /** The kind of the Spotlight line on screen, or undefined. */
  #spotKind: SpotlightKind | undefined;
  #slot: SpotlightSlot;
  #blocked: () => boolean = () => false;
  /** Whether the person turned sponsored lines on. Off unless the presenter says so. */
  #sponsored: () => boolean = () => false;
  /** Off until `spotlight()`: a tip with no HUD around it (a test, a replay) says no Spotlight. */
  #spotOn = false;
  readonly #timing: Record<keyof typeof TIP_TIMING, number>;
  readonly #now: () => number;

  constructor(timing: TipTiming = {}, now: () => number = nativeNow) {
    this.#timing = { ...TIP_TIMING, ...timing };
    this.#now = now;
    this.#slot = new SpotlightSlot({ now: wallNow });
  }

  /**
   * Put the tip on the side of the pointer at (x, y) where it covers none of `avoid` and stays on
   * the screen: the control panel sits in a corner, and a step near it put the tip over it.
   */
  place(x: number, y: number, avoid: readonly Box[]): void {
    const el = this.#el;
    if (el === undefined) {
      return;
    }
    const r = el.getBoundingClientRect();
    const size = 0 < r.width ? { width: r.width, height: r.height } : TIP_SIZE_GUESS;
    const view = { width: innerWidth, height: innerHeight };
    el.setAttribute('data-side', tipRoom({ x, y }, size, view, avoid));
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
    words.className = 'reticle-tip-words';
    const spot = document.createElement('span');
    spot.setAttribute(SPOT_ATTR, '');
    words.append(text, why, spot);
    el.append(glyph, words);
    pointer.append(el);
    this.#el = el;
    this.#glyph = glyph;
    this.#text = text;
    this.#why = why;
    this.#spot = spot;
  }

  /**
   * Let the tip say Spotlight lines. `blocked` says an ask card or the takeover card is on screen:
   * nothing shows over them. A test passes its own slot (its own storage and clock).
   */
  spotlight(
    blocked: () => boolean,
    slot: SpotlightSlot = this.#slot,
    sponsored: () => boolean = () => false,
  ): void {
    this.#blocked = blocked;
    this.#sponsored = sponsored;
    this.#slot = slot;
    this.#spotOn = true;
  }

  /** The HUD's flow list arrived (`flows` push): Spotlight says when one was saved in this run. */
  flowsFrom(raw: unknown): void {
    if (!Array.isArray(raw)) {
      return;
    }
    const names = raw.flatMap((flow: unknown) => {
      const name = (flow as { name?: unknown } | null)?.name;
      return 'string' === typeof name ? [name] : [];
    });
    this.#slot.flowsNow(names);
  }

  /** What the lines can say, from the impact snapshot: this project, and the lines pushed. */
  spotlightFrom(
    project: Omit<SpotlightSources, 'now' | 'pushed'>,
    pushed: unknown,
    version?: string,
  ): void {
    const sources: Omit<SpotlightSources, 'now'> = {
      ...project,
      pushed: readSpotlightLines(pushed),
    };
    if (version !== undefined) {
      sources.version = version;
    }
    this.#slot.setSources(sources);
  }

  /** A narration reached the HUD. A `why` is the reason for the next step: kept until it starts. */
  heard(level: string, text: string): void {
    if (NARRATION_WHY === level) {
      this.#pendingWhy = text;
    } else if (NARRATION_ELSEWHERE === level) {
      this.#elsewhere = true;
    } else if (NARRATION_HERE === level) {
      this.#elsewhere = false;
    }
  }

  /** The agent drives Reticle's own browser (a lease), not this tab. */
  elsewhere(): boolean {
    return this.#elsewhere;
  }

  /** What the tip says now, or undefined when hidden. */
  now(): { tone: TipTone; text: string } | undefined {
    const tone = this.#el?.getAttribute('data-tone');
    if (null === tone || tone === undefined) {
      return undefined;
    }
    return { tone: tone as TipTone, text: this.#text?.textContent ?? '' };
  }

  /** Steps the agent took this run. */
  steps(): number {
    return this.#steps;
  }

  /** Time since the agent's last step started. */
  quietMs(): number {
    return this.#now() - this.#stepAt;
  }

  /** An action starts: name it. */
  act(text: string): void {
    this.#lastStep = text;
    this.#steps += 1;
    this.#paint(TipTone.ACT, text);
    if (this.#why !== undefined) {
      this.#why.textContent = this.#pendingWhy;
    }
    this.#pendingWhy = '';
    this.#stepAt = this.#now();
    this.#cancelLost();
    this.#after(this.#timing.WORKING_AFTER_MS, () => this.#working());
  }

  /**
   * How many coding agents are connected to the daemon now (the HUD's "Connected: …" list), or
   * undefined from a daemon that does not say. A closed MCP link is the agent's heartbeat stopping:
   * after the lost window with none connected, the tip says so. The run is not ended.
   */
  agents(count: number | undefined): void {
    if (count === undefined) {
      return;
    }
    const before = this.#agentCount;
    this.#agentCount = count;
    if (0 < count) {
      this.#cancelLost();
      if (TipTone.LOST === this.now()?.tone) {
        this.#working();
      }
      return;
    }
    if (0 === before || this.#lostTimer !== undefined || this.now() === undefined) {
      return;
    }
    this.#lostTimer = nativeSetTimeout(() => {
      this.#lostTimer = undefined;
      if (this.now() === undefined) {
        return;
      }
      this.#cancel();
      this.#paint(TipTone.LOST, WORDS.lost(this.#timing.LOST_AFTER_MS));
      if (this.#why !== undefined) {
        this.#why.textContent = '';
      }
    }, this.#timing.LOST_AFTER_MS);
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
   * The session changed state (design: paused, done). A pause says the agent waits until a resume.
   * An end the agent asked for says "Run ended" for a moment. A yield or an end the daemon made
   * leaves at once: "Agent working" must not stay up after the agent handed back.
   */
  follow(state: SessionState, tone?: PresenterTone): void {
    const showing = this.now();
    if (SessionState.ENDED === state) {
      this.#steps = 0;
    }
    if (SessionState.ACTIVE === state) {
      if (TipTone.PAUSED === showing?.tone) {
        this.#working();
      }
      return;
    }
    if (showing === undefined) {
      return;
    }
    if (SessionState.PAUSED === state) {
      this.#cancel();
      this.#paint(TipTone.PAUSED, WORDS.PAUSED);
      return;
    }
    // An end the agent asked for has no tone. A yield, or an end the daemon made, carries one: the
    // agent can come back, so the tip leaves without saying the run ended.
    if (tone !== undefined) {
      this.clear();
      return;
    }
    this.#paint(TipTone.DONE, WORDS.DONE);
    const stay = this.#spotKind === undefined ? this.#timing.DONE_MS : this.#timing.SPOT_DONE_MS;
    this.#after(stay, () => this.clear());
  }

  /** The run ended or the person took over: the tip leaves. */
  clear(): void {
    this.#cancel();
    this.#cancelLost();
    this.#el?.removeAttribute('data-tone');
    this.#hideSpot();
    // ponytail: the tip clearing is the end of a run here (a takeover also clears, so a run can see
    // two lines); the three-a-day cap still holds. Count runs from the session if that matters.
    this.#slot.newRun();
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
    this.#offerSpot(tone);
  }

  /** Keep, drop or start the Spotlight line for what the tip now says. */
  #offerSpot(tone: TipTone): void {
    const blocked = this.#blocked();
    const sponsored = this.#sponsored();
    const turnedOff = SpotlightKind.SPONSORED === this.#spotKind && !sponsored;
    if (
      this.#spotKind !== undefined &&
      (blocked || turnedOff || !spotlightMayStay(this.#spotKind, tone))
    ) {
      this.#hideSpot();
    }
    if (!this.#spotOn || this.#spotKind !== undefined) {
      return;
    }
    const quietMs = this.#now() - this.#stepAt;
    const line = this.#slot.consider({ tone, quietMs, blocked, sponsored });
    if (line !== undefined) {
      this.#showSpot(line);
    }
  }

  #showSpot(line: SpotlightCandidate): void {
    if (this.#spot === undefined) {
      return;
    }
    const parts: HTMLElement[] = [];
    const lead = document.createElement('span');
    if (SpotlightKind.SPONSORED === line.kind) {
      lead.className = 'reticle-spot-label';
      lead.textContent = WORDS.SPONSORED;
    } else {
      lead.className = 'reticle-spot-star';
      lead.textContent = WORDS.STAR;
    }
    parts.push(lead);
    if (line.url === undefined) {
      parts.push(spotSpan('reticle-spot-text', line.text));
    } else {
      const link = document.createElement('a');
      link.className = 'reticle-spot-text';
      link.textContent = line.text;
      link.href = line.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute(SPOT_BTN_ATTR, SpotBtn.OPEN);
      parts.push(link);
    }
    if (line.sub !== undefined) {
      parts.push(spotSpan('reticle-spot-sub', line.sub));
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = WORDS.CLOSE_GLYPH;
    close.setAttribute('aria-label', WORDS.CLOSE);
    close.setAttribute(SPOT_BTN_ATTR, SpotBtn.CLOSE);
    close.addEventListener('click', () => {
      this.#slot.close(line.id);
      this.#hideSpot();
    });
    parts.push(close);
    this.#spot.replaceChildren(...parts);
    this.#spotKind = line.kind;
  }

  #hideSpot(): void {
    this.#spot?.replaceChildren();
    this.#spotKind = undefined;
  }

  #after(ms: number, then: () => void): void {
    this.#cancel();
    this.#timer = nativeSetTimeout(then, ms);
  }

  #cancelLost(): void {
    if (this.#lostTimer !== undefined) {
      nativeClearTimeout(this.#lostTimer);
      this.#lostTimer = undefined;
    }
  }

  #cancel(): void {
    if (this.#timer !== undefined) {
      nativeClearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }
}

/**
 * The wall clock for the Spotlight's day count. Not `Date.now()`: a page under fake timers pins
 * `Date`, and the day must still turn. `performance` is never patched (see clock.ts).
 */
function wallNow(): number {
  return (globalThis.performance?.timeOrigin ?? 0) + nativeNow();
}

function spotSpan(className: string, text: string): HTMLElement {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}
