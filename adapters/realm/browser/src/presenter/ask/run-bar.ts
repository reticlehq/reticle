import { AgentPlanSchema, HumanControlKind, SessionState } from '@reticlehq/core';
import { nativeSetInterval } from '@/timers/native/native-timers.js';
import { TipTone } from './pointer-tip.js';

/**
 * The run bar: the dock during a run (design system, "Run bar"). While the panel is closed, the
 * round logo grows into one 48 px bar: the logo (opens the panel), the realm, a state dot, what
 * happens now, the step, then Answer or Resume agent when the person is needed, Pause or Resume,
 * and End. It says nothing the pointer tip, the ask card and the takeover card do not already
 * know: it reads them, so the bar and the pointer can never disagree.
 *
 * Not built yet, and so not drawn: the mic (voice has not shipped), and the offscreen and remote
 * modes (a run in another tab, a teammate's run on this machine).
 */
export const RUNBAR_ATTR = 'data-reticle-runbar';
/** On the overlay root while the bar shows, so the round logo steps aside for it. */
export const RUNBAR_ON_ATTR = 'data-reticle-runbar-on';

export const RunBarMode = {
  ACTING: 'acting',
  WORKING: 'working',
  ASK: 'ask',
  PAUSED: 'paused',
  TAKEOVER: 'takeover',
  ENDED: 'ended',
  /** The agent works in Reticle's own browser (a lease); this tab only says where. */
  OFFSCREEN: 'offscreen',
} as const;
export type RunBarMode = (typeof RunBarMode)[keyof typeof RunBarMode];

const WORDS = {
  WORKING: 'Agent working',
  PAUSED: 'Paused by you',
  TAKEOVER: 'You have the controls',
  ENDED: 'Run ended',
  OFFSCREEN: "Working in Reticle's browser",
  ANSWER: 'Answer',
  RESUME_AGENT: 'Resume agent',
  SEE_RESULT: 'See result',
  OPEN: 'Open the panel',
  PAUSE: 'Pause the agent',
  RESUME: 'Resume the agent',
  END: 'End the run',
  of: (n: number, m: number) => `${String(n)} of ${String(m)}`,
  step: (n: number) => `Step ${String(n)}`,
  seconds: (ms: number) => `${String(Math.floor(ms / 1000))} s`,
} as const;

/** What the bar is drawn from. Every field comes from something already on screen. */
export interface RunBarInput {
  state: SessionState | undefined;
  /** The pointer tip now, or undefined when it shows nothing. */
  tip: { tone: string; text: string } | undefined;
  /** The question on the ask card, or undefined when no card shows. */
  ask: string | undefined;
  /** The person has the controls (the takeover card says "You have the controls"). */
  takeover: boolean;
  /** Steps the agent took this run. */
  steps: number;
  /** Steps in the agent's plan (`plan` on reticle_intent), when it sent one. */
  plan: number | undefined;
  /** Time since the agent's last step. */
  quietMs: number;
  /** The agent drives Reticle's own browser (a lease), not this tab. */
  elsewhere: boolean;
}

export interface RunBarView {
  mode: RunBarMode;
  text: string;
  progress: string;
  cta?: string;
  pause: boolean;
  resume: boolean;
  end: boolean;
}

/** The bar's buttons, by what they do. The attribute is also the HUD telemetry's control id. */
const BTN_ATTR = 'data-reticle-runbar-btn';
const Act = { OPEN: 'open', CTA: 'cta', PAUSE: 'pause', RESUME: 'resume', END: 'end' } as const;

const ACTING_TONES: ReadonlySet<string> = new Set([TipTone.ACT, TipTone.OK, TipTone.FAIL]);

/** "4 of 9" with a plan, "Step 4" without, nothing before the first step. */
function progressOf(input: RunBarInput): string {
  if (input.plan !== undefined && 0 < input.plan) {
    return WORDS.of(Math.min(input.steps, input.plan), input.plan);
  }
  return 0 < input.steps ? WORDS.step(input.steps) : '';
}

/** The bar for this moment, or undefined when no run is on screen. Pure. */
export function runBarView(input: RunBarInput): RunBarView | undefined {
  const progress = progressOf(input);
  const controls = { pause: true, resume: false, end: true };
  if (input.takeover) {
    return {
      mode: RunBarMode.TAKEOVER,
      text: WORDS.TAKEOVER,
      progress,
      cta: WORDS.RESUME_AGENT,
      ...controls,
      pause: false,
    };
  }
  if (input.ask !== undefined) {
    return { mode: RunBarMode.ASK, text: input.ask, progress: '', cta: WORDS.ANSWER, ...controls };
  }
  if (SessionState.PAUSED === input.state) {
    return {
      mode: RunBarMode.PAUSED,
      text: WORDS.PAUSED,
      progress,
      pause: false,
      resume: true,
      end: true,
    };
  }
  const tip = input.tip;
  if (tip === undefined) {
    // No Pause or End here: they would act on this tab's session, not on the agent's lease. No
    // Show either: a page cannot bring another browser to the front.
    return input.elsewhere
      ? {
          mode: RunBarMode.OFFSCREEN,
          text: WORDS.OFFSCREEN,
          progress: '',
          pause: false,
          resume: false,
          end: false,
        }
      : undefined;
  }
  if (TipTone.DONE === tip.tone) {
    return {
      mode: RunBarMode.ENDED,
      text: WORDS.ENDED,
      progress,
      cta: WORDS.SEE_RESULT,
      pause: false,
      resume: false,
      end: false,
    };
  }
  if (ACTING_TONES.has(tip.tone)) {
    return { mode: RunBarMode.ACTING, text: tip.text, progress, ...controls };
  }
  const since = 1000 <= input.quietMs ? WORDS.seconds(input.quietMs) : '';
  const text = TipTone.LOST === tip.tone ? tip.text : WORDS.WORKING;
  const timed = '' === progress ? since : `${progress}${'' === since ? '' : ` · ${since}`}`;
  return { mode: RunBarMode.WORKING, text, progress: timed, ...controls };
}

/** A short name for the browser this page runs in: the bar's realm chip. */
export function browserName(userAgent: string): string {
  if (/Edg\//.test(userAgent)) {
    return 'Edge';
  }
  if (/Firefox\//.test(userAgent)) {
    return 'Firefox';
  }
  if (/Chrome\//.test(userAgent)) {
    return 'Chrome';
  }
  if (/Safari\//.test(userAgent)) {
    return 'Safari';
  }
  return 'Browser';
}

export const RUNBAR_CSS: string = `
[data-reticle-overlay] [${RUNBAR_ATTR}]{position:absolute;right:0;bottom:0;display:none;align-items:center;gap:9px;height:48px;max-width:min(590px,calc(100vw - 32px));box-sizing:border-box;padding:0 7px;border-radius:var(--reticle-hud-radius-pill);background:var(--reticle-hud-ground);color:var(--reticle-hud-text);border:1px solid var(--reticle-hud-border-strong);box-shadow:0 8px 24px rgba(0,0,0,.45);font:500 13.5px/1 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;pointer-events:auto;z-index:6}
[data-reticle-overlay][data-reticle-min="1"][${RUNBAR_ON_ATTR}="1"] [${RUNBAR_ATTR}]{display:flex}
[data-reticle-overlay][data-reticle-min="1"][${RUNBAR_ON_ATTR}="1"] [data-reticle-hud]{visibility:hidden}
[data-reticle-overlay] [data-reticle-dock-align="start"] [${RUNBAR_ATTR}]{right:auto;left:0}
[data-reticle-overlay] [${RUNBAR_ATTR}] button{flex:none;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:0;border-radius:16px;background:var(--reticle-hud-inset);color:var(--reticle-hud-text);cursor:pointer}
[data-reticle-overlay] [${RUNBAR_ATTR}] button:hover{background:var(--reticle-hud-hover)}
[data-reticle-overlay] [${RUNBAR_ATTR}] button:focus-visible{outline:2px solid var(--reticle-hud-brand);outline-offset:2px}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-logo{background:transparent}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-logo svg{width:20px;height:20px}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-realm{flex:none;height:22px;padding:0 8px;border-radius:11px;background:var(--reticle-hud-inset);font-size:11px;line-height:22px;color:var(--reticle-hud-text-muted);white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--reticle-c-active,#3b82f6)}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-steps{flex:none;font-size:12px;color:var(--reticle-hud-text-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-steps:empty{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}] button.reticle-rb-cta{width:auto;height:30px;padding:0 12px;border-radius:15px;border:1px solid var(--reticle-hud-border-strong);background:transparent;font:600 12.5px 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] button[hidden]{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="acting"]{border-color:color-mix(in srgb,var(--reticle-c-active,#3b82f6) 35%,transparent)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="working"] .reticle-rb-dot{background:var(--reticle-hud-text-faint)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="working"] .reticle-rb-text{color:var(--reticle-hud-text-muted)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ask"]{border-color:var(--reticle-hud-brand)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ask"] .reticle-rb-dot{background:var(--reticle-hud-brand)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ask"] button.reticle-rb-cta{background:var(--reticle-hud-brand);border-color:var(--reticle-hud-brand);color:var(--reticle-hud-ground)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="paused"]{border-color:var(--reticle-c-idle,#eab308)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="paused"] .reticle-rb-dot{background:var(--reticle-c-idle,#eab308)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="takeover"]{border-color:var(--reticle-hud-pass)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="takeover"] .reticle-rb-dot{background:var(--reticle-hud-pass)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="takeover"] button.reticle-rb-cta{color:var(--reticle-hud-pass);border-color:var(--reticle-hud-pass)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ended"] .reticle-rb-dot{background:var(--reticle-hud-text-faint)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="offscreen"]{border-color:color-mix(in srgb,var(--reticle-c-active,#3b82f6) 35%,transparent)}
@media (prefers-reduced-motion:no-preference){[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="acting"] .reticle-rb-dot{animation:reticle-rb-pulse 1.2s ease-in-out infinite}}
@keyframes reticle-rb-pulse{0%,100%{opacity:1}50%{opacity:.35}}
`;

const ICON = {
  PAUSE:
    '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 3v8M9 3v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  RESUME:
    '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M4.5 2.8v8.4l7-4.2z" fill="currentColor"/></svg>',
  END: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
} as const;

export interface RunBarSources {
  state: () => SessionState | undefined;
  tip: {
    now(): { tone: string; text: string } | undefined;
    steps(): number;
    quietMs(): number;
    elsewhere(): boolean;
  };
  ask: { question(): string | undefined; focus(): void };
  takeover: { holding(): boolean; handBack(): void };
  /** Open the panel: the logo, and See result. */
  open: () => void;
  emit: (intent: { kind: HumanControlKind }) => void;
}

/** How often the bar reads its sources. It also counts the seconds of "4 of 9 · 6 s". */
const REFRESH_MS = 500;

export class RunBar {
  readonly #sources: RunBarSources;
  #root: HTMLElement | undefined;
  #bar: HTMLElement | undefined;
  #stop: (() => void) | undefined;
  #plan: number | undefined;
  #last = '';

  constructor(sources: RunBarSources) {
    this.#sources = sources;
  }

  /** The agent sent its plan (an `agent.plan` push). A bad push leaves the bar as it was. */
  planFrom(args: unknown): void {
    const plan = AgentPlanSchema.safeParse(args);
    if (plan.success) {
      this.#plan = plan.data.steps.length;
      this.refresh();
    }
  }

  /** Put the bar in the dock, beside the round logo it stands in for. */
  mount(root: HTMLElement, dock: Element | null, logo: string): void {
    if (null === dock) {
      return;
    }
    this.#root = root;
    const bar = document.createElement('div');
    bar.setAttribute(RUNBAR_ATTR, '');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Reticle run');
    bar.innerHTML = `<button type="button" class="reticle-rb-logo" ${BTN_ATTR}="${Act.OPEN}" aria-label="${WORDS.OPEN}" title="${WORDS.OPEN}">${logo}</button><span class="reticle-rb-realm">${browserName(navigator.userAgent)}</span><span class="reticle-rb-dot"></span><span class="reticle-rb-text"></span><span class="reticle-rb-steps"></span><button type="button" class="reticle-rb-cta" ${BTN_ATTR}="${Act.CTA}"></button><button type="button" ${BTN_ATTR}="${Act.PAUSE}" aria-label="${WORDS.PAUSE}" title="${WORDS.PAUSE}">${ICON.PAUSE}</button><button type="button" ${BTN_ATTR}="${Act.RESUME}" aria-label="${WORDS.RESUME}" title="${WORDS.RESUME}">${ICON.RESUME}</button><button type="button" ${BTN_ATTR}="${Act.END}" aria-label="${WORDS.END}" title="${WORDS.END}">${ICON.END}</button>`;
    bar.addEventListener('click', (ev) => this.#click(ev));
    dock.append(bar);
    this.#bar = bar;
    this.#stop?.();
    this.#stop = nativeSetInterval(() => this.refresh(), REFRESH_MS);
  }

  unmount(): void {
    this.#stop?.();
    this.#stop = undefined;
    this.#bar?.remove();
    this.#bar = undefined;
    this.#root?.removeAttribute(RUNBAR_ON_ATTR);
  }

  /** Read the sources and repaint when something changed. */
  refresh(): void {
    const bar = this.#bar;
    if (bar === undefined) {
      return;
    }
    const s = this.#sources;
    if (SessionState.ENDED === s.state()) {
      this.#plan = undefined; // a plan belongs to one run
    }
    const view = runBarView({
      state: s.state(),
      tip: s.tip.now(),
      ask: s.ask.question(),
      takeover: s.takeover.holding(),
      steps: s.tip.steps(),
      plan: this.#plan,
      quietMs: s.tip.quietMs(),
      elsewhere: s.tip.elsewhere(),
    });
    const key = JSON.stringify(view ?? null);
    if (key === this.#last) {
      return;
    }
    this.#last = key;
    this.#root?.setAttribute(RUNBAR_ON_ATTR, view === undefined ? '0' : '1');
    if (view === undefined) {
      return;
    }
    bar.setAttribute('data-mode', view.mode);
    setText(bar, '.reticle-rb-text', view.text);
    setText(bar, '.reticle-rb-steps', view.progress);
    const cta = bar.querySelector<HTMLElement>(`[${BTN_ATTR}="${Act.CTA}"]`);
    if (cta !== null) {
      cta.textContent = view.cta ?? '';
      cta.hidden = view.cta === undefined;
    }
    show(bar, Act.PAUSE, view.pause);
    show(bar, Act.RESUME, view.resume);
    show(bar, Act.END, view.end);
  }

  #click(ev: Event): void {
    const button = ev.target instanceof Element ? ev.target.closest(`[${BTN_ATTR}]`) : null;
    const act = button?.getAttribute(BTN_ATTR);
    const s = this.#sources;
    if (Act.OPEN === act) {
      s.open();
    } else if (Act.PAUSE === act) {
      s.emit({ kind: HumanControlKind.PAUSE });
    } else if (Act.RESUME === act) {
      s.emit({ kind: HumanControlKind.RESUME });
    } else if (Act.END === act) {
      s.emit({ kind: HumanControlKind.END });
    } else if (Act.CTA === act) {
      this.#cta();
    }
    this.refresh();
  }

  #cta(): void {
    const mode = this.#bar?.getAttribute('data-mode');
    const s = this.#sources;
    if (RunBarMode.ASK === mode) {
      s.ask.focus();
    } else if (RunBarMode.TAKEOVER === mode) {
      s.takeover.handBack();
    } else if (RunBarMode.ENDED === mode) {
      s.open();
    }
  }
}

function setText(bar: HTMLElement, selector: string, text: string): void {
  const el = bar.querySelector(selector);
  if (el !== null && el.textContent !== text) {
    el.textContent = text;
  }
}

function show(bar: HTMLElement, act: string, on: boolean): void {
  const el = bar.querySelector<HTMLElement>(`[${BTN_ATTR}="${act}"]`);
  if (el !== null) {
    el.hidden = !on;
  }
}
