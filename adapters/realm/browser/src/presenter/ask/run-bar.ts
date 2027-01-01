import { AgentPlanSchema, AskKind, HumanControlKind, SessionState } from '@reticlehq/core';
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
  /** No run on screen: the capsule rests, and opens the panel. */
  REST: 'rest',
  ACTING: 'acting',
  WORKING: 'working',
  ASK: 'ask',
  PAUSED: 'paused',
  TAKEOVER: 'takeover',
  ENDED: 'ended',
  /** The agent works in Reticle's own browser (a lease); this tab only says where. */
  OFFSCREEN: 'offscreen',
  /** Reticle's own agent (the Harness) drives, not the person's coding agent. */
  HARNESS: 'harness',
  /** The page cannot reach Reticle. */
  UNREACHABLE: 'unreachable',
  /** The person pins notes on the page for the agent. */
  NOTES: 'notes',
} as const;
export type RunBarMode = (typeof RunBarMode)[keyof typeof RunBarMode];

const WORDS = {
  READY: 'Ready',
  OPEN_KEY: '⌥R',
  NOTES: 'Click to pin a note',
  DONE_NOTES: 'Done',
  FIX: 'Fix',
  SHOW_FIELD: 'Show field',
  ALLOW_OR_SKIP: 'Allow or skip',
  NOTHING_PROVED: '◐ Nothing proved',
  passed: (n: number) => `✓ ${String(n)} passed`,
  broke: (n: number) => `✗ ${String(n)} broke`,
  pinned: (n: number) => `${String(n)} pinned`,
  unreachable: (where: string) => `Cannot reach Reticle on ${where}`,
  WORKING: 'Agent working',
  PAUSED: 'Paused by you',
  TAKEOVER: 'You have the controls',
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
  /** The verdicts of this run so far. */
  tally: { passes: number; fails: number };
  /** The kind of the ask on screen (`AskKind`), when one shows. */
  askKind: string | undefined;
  /** Reticle's own agent (the Harness) drives this run. */
  harness: boolean;
  /** The address the page tried, when it cannot reach Reticle. */
  unreachable: string | undefined;
  /** Notes pinned so far, while the person is in notes mode; undefined outside it. */
  notes: number | undefined;
  /** The page blurs private data for a recording now. */
  recording: boolean;
  /** How long this run has gone on. */
  runMs: number;
  /** The run ended and its result still shows (the capsule decides how long: see RunBar). */
  finished: boolean;
}

/** The colour of a finished run: a pass, a break, or nothing proved. */
export type RunResult = 'pass' | 'fail' | 'none';

export interface RunBarView {
  mode: RunBarMode;
  text: string;
  progress: string;
  cta?: string;
  pause: boolean;
  resume: boolean;
  end: boolean;
  /** Only on a finished run. */
  result?: RunResult;
  /** REC shows: a recording runs. */
  rec: boolean;
}

/** The bar's buttons, by what they do. The attribute is also the HUD telemetry's control id. */
const BTN_ATTR = 'data-reticle-runbar-btn';
const Act = { OPEN: 'open', CTA: 'cta', PAUSE: 'pause', RESUME: 'resume', END: 'end' } as const;
const REC = 'REC';

const ACTING_TONES: ReadonlySet<string> = new Set([TipTone.ACT, TipTone.OK, TipTone.FAIL]);

/** "4 of 9" with a plan, "Step 4" without, nothing before the first step. */
function progressOf(input: RunBarInput): string {
  if (input.plan !== undefined && 0 < input.plan) {
    return WORDS.of(Math.min(input.steps, input.plan), input.plan);
  }
  return 0 < input.steps ? WORDS.step(input.steps) : '';
}

/** "1:48": minutes and seconds of a run. */
function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}

/** The verdict line of a finished run: a break first, then passes, else nothing proved. */
function doneView(input: RunBarInput): RunBarView {
  const { passes, fails } = input.tally;
  const time = clock(input.runMs);
  const base = { mode: RunBarMode.ENDED, pause: false, resume: false, end: false, rec: false };
  if (0 < fails) {
    const proved = 0 < passes ? `${WORDS.passed(passes).replace(' passed', '')} · ` : '';
    return { ...base, result: 'fail', text: WORDS.broke(fails), progress: `${proved}${time}` };
  }
  if (0 < passes) {
    return { ...base, result: 'pass', text: WORDS.passed(passes), progress: time };
  }
  return { ...base, result: 'none', text: WORDS.NOTHING_PROVED, progress: time };
}

const NO_CONTROLS = { pause: false, resume: false, end: false } as const;

/** The capsule for this moment. Pure: every field comes from something already on screen. */
export function runBarView(input: RunBarInput): RunBarView {
  if (input.unreachable !== undefined) {
    const where = WORDS.unreachable(input.unreachable);
    return {
      mode: RunBarMode.UNREACHABLE,
      text: where,
      progress: '',
      cta: WORDS.FIX,
      ...NO_CONTROLS,
      rec: false,
    };
  }
  if (input.finished && input.ask === undefined && !input.takeover) {
    return { ...doneView(input), cta: WORDS.SEE_RESULT };
  }
  const view = runView(input);
  if (view !== undefined) {
    return { ...view, rec: input.recording && RunBarMode.ENDED !== view.mode };
  }
  if (input.notes !== undefined) {
    return {
      mode: RunBarMode.NOTES,
      text: WORDS.NOTES,
      progress: WORDS.pinned(input.notes),
      cta: WORDS.DONE_NOTES,
      ...NO_CONTROLS,
      rec: false,
    };
  }
  return {
    mode: RunBarMode.REST,
    text: WORDS.READY,
    progress: WORDS.OPEN_KEY,
    ...NO_CONTROLS,
    rec: false,
  };
}

/** The CTA of an ask, by its kind. */
function askCta(kind: string | undefined): string {
  if (AskKind.SECRET === kind) {
    return WORDS.SHOW_FIELD;
  }
  return AskKind.CONFIRM === kind ? WORDS.ALLOW_OR_SKIP : WORDS.ANSWER;
}

/** The capsule while a run is on screen, or undefined when none is. */
function runView(input: RunBarInput): Omit<RunBarView, 'rec'> | undefined {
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
    return {
      mode: RunBarMode.ASK,
      text: input.ask,
      progress: '',
      cta: askCta(input.askKind),
      ...controls,
    };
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
  // The run's end shows through `finished` alone, so a result the person already saw never comes back.
  if (TipTone.DONE === tip.tone) {
    return undefined;
  }
  if (input.harness) {
    return { mode: RunBarMode.HARNESS, text: tip.text, progress, ...controls, pause: false };
  }
  if (ACTING_TONES.has(tip.tone)) {
    return { mode: RunBarMode.ACTING, text: tip.text, progress, ...controls };
  }
  const since = 1000 <= input.quietMs ? WORDS.seconds(input.quietMs) : '';
  const text = TipTone.LOST === tip.tone ? tip.text : WORDS.WORKING;
  const timed = '' === progress ? since : `${progress}${'' === since ? '' : ` · ${since}`}`;
  return { mode: RunBarMode.WORKING, text, progress: timed, ...controls };
}

/** ":4400" for the address the page tried, so the capsule fits on one line; the host if no port. */
export function reachedFor(url: string): string {
  try {
    const parsed = new URL(url);
    return '' === parsed.port ? parsed.host : `:${parsed.port}`;
  } catch {
    return url;
  }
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
[data-reticle-overlay] [${RUNBAR_ATTR}]{position:absolute;right:0;bottom:0;display:none;align-items:center;gap:8px;height:var(--reticle-hud-capsule-height);max-width:min(560px,calc(100vw - 32px));box-sizing:border-box;padding:0 6px;border-radius:var(--reticle-hud-radius-pill);background:var(--reticle-hud-ground);color:var(--reticle-hud-text);border:1px solid var(--reticle-hud-border);box-shadow:0 28px 64px -18px rgba(0,0,0,.72);font:500 13px/1 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;pointer-events:auto;z-index:6}
[data-reticle-overlay][${RUNBAR_ON_ATTR}="1"] [${RUNBAR_ATTR}]{display:flex;position:relative;right:auto;bottom:auto}
[data-reticle-overlay][${RUNBAR_ON_ATTR}="1"] [data-reticle-hud],[data-reticle-overlay][${RUNBAR_ON_ATTR}="1"] .reticle-chat-pill{display:none!important}
[data-reticle-overlay] [data-reticle-dock-align="start"] [${RUNBAR_ATTR}]{right:auto;left:0}
[data-reticle-overlay] [${RUNBAR_ATTR}] button{flex:none;display:inline-flex;align-items:center;justify-content:center;width:var(--reticle-hud-capsule-button);height:var(--reticle-hud-capsule-button);padding:0;border:0;border-radius:calc(var(--reticle-hud-capsule-button) / 2);background:var(--reticle-hud-hover);color:var(--reticle-hud-text);cursor:pointer}
[data-reticle-overlay] [${RUNBAR_ATTR}] button:hover{background:var(--reticle-hud-inset)}
[data-reticle-overlay] [${RUNBAR_ATTR}] button:focus-visible{outline:2px solid var(--reticle-hud-brand);outline-offset:2px}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-logo{background:transparent}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-logo svg{width:17px;height:17px}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-realm{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="offscreen"] .reticle-rb-realm{display:inline-block;flex:none;height:20px;padding:0 7px;border-radius:6px;background:var(--reticle-hud-surface);border:1px solid var(--reticle-hud-border);font-size:11px;line-height:20px;color:var(--reticle-hud-text-muted);white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-dot{flex:none;width:8px;height:8px;border-radius:50%;box-sizing:border-box;background:var(--reticle-c-active,#3b82f6)}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-steps{flex:none;font:500 12px 'Geist Mono',ui-monospace,monospace;color:var(--reticle-hud-text-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-steps:empty,[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-rec:empty{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-rec{flex:none;height:20px;padding:0 7px;border-radius:6px;background:var(--reticle-hud-surface);border:1px solid var(--reticle-hud-fail-soft);font:500 11px/20px 'Geist Mono',ui-monospace,monospace;color:var(--reticle-hud-fail)}
[data-reticle-overlay] [${RUNBAR_ATTR}] .reticle-rb-rec::before{content:'● '}
[data-reticle-overlay] [${RUNBAR_ATTR}] button.reticle-rb-cta{width:auto;padding:0 12px;border:1px solid var(--reticle-hud-border-strong);background:transparent;font:600 12.5px 'Hanken Grotesk',ui-sans-serif,system-ui,sans-serif;white-space:nowrap}
[data-reticle-overlay] [${RUNBAR_ATTR}] button[hidden]{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="rest"] .reticle-rb-dot{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="rest"] .reticle-rb-text{flex:0 1 auto;color:var(--reticle-hud-text-muted)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="rest"] .reticle-rb-steps{height:18px;padding:0 6px;border:1px solid var(--reticle-hud-border-strong);border-radius:5px;line-height:18px;font-size:11px;color:var(--reticle-hud-text-faint);margin-right:6px}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="working"] .reticle-rb-dot{background:transparent;border:1.5px solid var(--reticle-c-active,#3b82f6)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="working"] .reticle-rb-text{color:var(--reticle-hud-text-muted)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ask"],[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="notes"]{border-color:var(--reticle-hud-brand)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ask"] .reticle-rb-dot,[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="notes"] .reticle-rb-dot{background:var(--reticle-hud-brand)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ask"] button.reticle-rb-cta{background:var(--reticle-hud-brand);border-color:var(--reticle-hud-brand);color:var(--reticle-hud-ground)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="notes"] button.reticle-rb-cta{background:var(--reticle-hud-text);border-color:var(--reticle-hud-text);color:var(--reticle-hud-ground)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="paused"]{border-color:var(--reticle-hud-partial)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="paused"] .reticle-rb-dot{background:var(--reticle-hud-partial)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="takeover"] .reticle-rb-dot{background:var(--reticle-hud-brand)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="takeover"] button.reticle-rb-cta{background:var(--reticle-hud-text);border-color:var(--reticle-hud-text);color:var(--reticle-hud-ground)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="harness"] .reticle-rb-dot{background:var(--reticle-hud-running)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="unreachable"]{border-color:var(--reticle-hud-fail-soft)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="unreachable"] .reticle-rb-dot{background:var(--reticle-hud-fail)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ended"] .reticle-rb-dot{display:none}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="ended"] .reticle-rb-text{flex:0 1 auto;font-weight:700;letter-spacing:-.01em}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-result="pass"] .reticle-rb-text{color:var(--reticle-hud-pass)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-result="fail"]{border-color:var(--reticle-hud-fail-soft)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-result="fail"] .reticle-rb-text{color:var(--reticle-hud-fail)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-result="none"] .reticle-rb-text{color:var(--reticle-hud-partial)}
[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="offscreen"] .reticle-rb-dot{background:transparent;border:1.5px solid var(--reticle-c-active,#3b82f6)}
@media (prefers-reduced-motion:no-preference){[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="acting"] .reticle-rb-dot,[data-reticle-overlay] [${RUNBAR_ATTR}][data-mode="harness"] .reticle-rb-dot{animation:reticle-rb-pulse 1.2s ease-in-out infinite}}
@keyframes reticle-rb-pulse{0%,100%{opacity:1}50%{opacity:.35}}
`;

const ICON = {
  PAUSE:
    '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 3v8M9 3v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  RESUME:
    '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M4.5 2.8v8.4l7-4.2z" fill="currentColor"/></svg>',
  END: '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
} as const;

export interface RunBarSources {
  state: () => SessionState | undefined;
  tip: {
    now(): { tone: string; text: string } | undefined;
    steps(): number;
    quietMs(): number;
    elsewhere(): boolean;
  };
  ask: { question(): string | undefined; kind(): string | undefined; focus(): void };
  takeover: { holding(): boolean; handBack(): void };
  /** The verdicts of this run so far. */
  tally: () => { passes: number; fails: number };
  /** How long this run has gone on. */
  runMs: () => number;
  /** Reticle's own agent (the Harness) drives this run. */
  harness: () => boolean;
  /** The address the page tried, when it cannot reach Reticle. */
  unreachable: () => string | undefined;
  /** Notes pinned while in notes mode (undefined outside it), and how to leave it. */
  notes: { count(): number | undefined; done(): void };
  /** The page blurs private data for a recording now. */
  recording: () => boolean;
  /** The run on screen did something: a step or a log row. */
  ran: () => boolean;
  now: () => number;
  /** Open or close the panel: the logo, See result and Fix. */
  open: () => void;
  emit: (intent: { kind: HumanControlKind }) => void;
}

/** How often the bar reads its sources. It also counts the seconds of "4 of 9 · 6 s". */
const REFRESH_MS = 500;
/** How long a passed run's verdict stays on the capsule. A broken run's stays until it is seen. */
const DONE_SHOW_MS = 12_000;

export class RunBar {
  readonly #sources: RunBarSources;
  #root: HTMLElement | undefined;
  #bar: HTMLElement | undefined;
  #stop: (() => void) | undefined;
  #plan: number | undefined;
  #last = '';
  /** When the run on screen ended, while its result shows. */
  #endedAt: number | undefined;
  /** The person opened the panel after the run ended: its result was seen. */
  #seen = false;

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
    bar.innerHTML = `<button type="button" class="reticle-rb-logo" ${BTN_ATTR}="${Act.OPEN}" aria-label="${WORDS.OPEN}" title="${WORDS.OPEN}">${logo}</button><span class="reticle-rb-realm">${browserName(navigator.userAgent)}</span><span class="reticle-rb-dot"></span><span class="reticle-rb-text"></span><span class="reticle-rb-steps"></span><span class="reticle-rb-rec"></span><button type="button" class="reticle-rb-cta" ${BTN_ATTR}="${Act.CTA}"></button><button type="button" ${BTN_ATTR}="${Act.PAUSE}" aria-label="${WORDS.PAUSE}" title="${WORDS.PAUSE}">${ICON.PAUSE}</button><button type="button" ${BTN_ATTR}="${Act.RESUME}" aria-label="${WORDS.RESUME}" title="${WORDS.RESUME}">${ICON.RESUME}</button><button type="button" ${BTN_ATTR}="${Act.END}" aria-label="${WORDS.END}" title="${WORDS.END}">${ICON.END}</button>`;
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
    const tally = s.tally();
    const view = runBarView({
      state: s.state(),
      tip: s.tip.now(),
      ask: s.ask.question(),
      takeover: s.takeover.holding(),
      steps: s.tip.steps(),
      plan: this.#plan,
      quietMs: s.tip.quietMs(),
      elsewhere: s.tip.elsewhere(),
      tally,
      askKind: s.ask.kind(),
      harness: s.harness(),
      unreachable: s.unreachable(),
      notes: s.notes.count(),
      recording: s.recording(),
      runMs: s.runMs(),
      finished: this.#finished(tally.fails),
    });
    const key = JSON.stringify(view);
    if (key === this.#last) {
      return;
    }
    this.#last = key;
    this.#root?.setAttribute(RUNBAR_ON_ATTR, '1');
    bar.setAttribute('data-mode', view.mode);
    bar.setAttribute('data-result', view.result ?? '');
    setText(bar, '.reticle-rb-rec', view.rec ? REC : '');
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

  /** A run that ended shows its result: a pass for a while, a break until the person looks. */
  #finished(fails: number): boolean {
    const s = this.#sources;
    if (SessionState.ENDED !== s.state() || !s.ran()) {
      this.#endedAt = undefined;
      return false;
    }
    if (this.#endedAt === undefined) {
      this.#endedAt = s.now();
      this.#seen = false;
    }
    if (0 < fails) {
      return !this.#seen;
    }
    return !this.#seen && s.now() - this.#endedAt < DONE_SHOW_MS;
  }

  #click(ev: Event): void {
    const button = ev.target instanceof Element ? ev.target.closest(`[${BTN_ATTR}]`) : null;
    const act = button?.getAttribute(BTN_ATTR);
    const s = this.#sources;
    if (Act.OPEN === act) {
      this.#seen = true;
      s.open();
    } else if (Act.PAUSE === act) {
      s.emit({ kind: HumanControlKind.PAUSE });
    } else if (Act.RESUME === act) {
      s.emit({ kind: HumanControlKind.RESUME });
    } else if (Act.END === act) {
      const harness = RunBarMode.HARNESS === this.#bar?.getAttribute('data-mode');
      s.emit({ kind: harness ? HumanControlKind.HARNESS_STOP : HumanControlKind.END });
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
    } else if (RunBarMode.ENDED === mode || RunBarMode.UNREACHABLE === mode) {
      this.#seen = true;
      s.open();
    } else if (RunBarMode.NOTES === mode) {
      s.notes.done();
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
