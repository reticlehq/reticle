/**
 * The control panel's views as HTML, from the HUD state. Pure: no DOM, so every view is tested
 * as a string. Every piece of text that came from an agent, an app or a page is escaped.
 *
 * One capsule (always there), one panel above it with tabs (Now, Activity, Impact, Memory, and the
 * gear), and one first-run sheet. The ask card and the run's result live IN the panel: on the
 * computer the pointer is a window of its own, and one panel means one place to look (HUD mock,
 * boards 1, 5, 6 and 11).
 */
import { AskKind } from '@reticlehq/core';
import { esc } from '../presenter/chrome/presenter-safe-html.js';
import {
  buildLinkedInShareUrl,
  buildXShareUrl,
} from '../presenter/chrome/presenter-report-copy.js';
import { MARK_SVG } from '../presenter/chrome/presenter-brand.js';
import {
  CAPSULE_WORDS,
  CapsuleAct,
  Glyph,
  capsuleView,
  clock,
  type CapsuleButton,
  type CapsuleView,
} from './capsule.js';
import {
  HudRealm,
  HudSession,
  HudTab,
  StepResult,
  runCounts,
  type HudAsk,
  type HudState,
  type HudStep,
} from './hud-state.js';

/** On every part a person sees and uses: the host's window is the box round these. */
export const HUD_PART_ATTR = 'data-hud-part';
/** On every control: what it does. Also the HUD telemetry control id. */
export const HUD_ACT_ATTR = 'data-hud-act';
/** On a tab: which one. */
export const HUD_TAB_ATTR = 'data-hud-tab';
/** On an option of a choice ask, and on a settings switch: which one. */
export const HUD_VALUE_ATTR = 'data-hud-value';

export const HudPart = { CAPSULE: 'capsule', PANEL: 'panel', SHEET: 'sheet' } as const;

/** Controls inside the panel, beside the capsule's own (`CapsuleAct`). */
export const PanelAct = {
  TAB: 'tab',
  SEND_NOTE: 'send-note',
  ANSWER_OPTION: 'answer-option',
  /** Send the options picked on a multi ask. */
  ANSWER_MULTI: 'answer-multi',
  ANSWER_TEXT: 'answer-text',
  ANSWER_SECRET: 'answer-secret',
  SECRET_TYPED: 'secret-typed',
  ALLOW: 'allow',
  SKIP: 'skip',
  SETTING: 'setting',
  STOP_RETICLE: 'stop-reticle',
  WELCOMED: 'welcomed',
  /** Replay a saved flow (Memory). */
  REPLAY: 'replay',
  SIGN_IN: 'sign-in',
  /** The Harness switch in Settings: Reticle's own agent may drive this project. */
  HARNESS_TOGGLE: 'harness-toggle',
  HARNESS_RUN: 'harness-run',
  /** The end of the person's turn from a yield. */
  TURN_DONE: 'turn-done',
  /** Kept from the old page panel: copy the run, a prompt, the sign-out command. */
  COPY_LOG: 'copy-log',
  COPY_PROMPT: 'copy-prompt',
  COPY_SIGNOUT: 'copy-signout',
  /** Pin notes on the page (a page only). */
  NOTES_START: 'notes-start',
  /** Hide the panel until the page reloads (a page only). */
  HIDE: 'hide',
} as const;

/** An ask that is the person's turn from a yield (no question to answer, only "Done"). */
export const TURN_KIND = 'turn';
export type PanelAct = (typeof PanelAct)[keyof typeof PanelAct];

/** The settings the control panel offers (HUD mock, board 12, the rows that apply here). */
export const HudSetting = {
  POINTER_TIP: 'pointerTip',
  SPOTLIGHT: 'spotlight',
  SPONSORED: 'sponsored',
  REDUCE_MOTION: 'reduceMotion',
} as const;
export type HudSetting = (typeof HudSetting)[keyof typeof HudSetting];
export type HudSettings = Record<HudSetting, boolean>;

export const DEFAULT_HUD_SETTINGS: HudSettings = {
  pointerTip: true,
  spotlight: true,
  sponsored: false,
  reduceMotion: false,
};

export const PANEL_WORDS = {
  TABS: {
    now: 'Now',
    activity: 'Activity',
    impact: 'Impact',
    memory: 'Memory',
    settings: 'Settings',
  },
  PANEL: 'Reticle',
  PLAN: (n: number, m: number) => `Plan · ${String(n)} of ${String(m)}`,
  STEPS: (n: number) => `Steps · ${String(n)}`,
  ON_TRACK: 'On track',
  NO_RUN: 'No run yet. Ask your agent to check a change, and watch it work here.',
  NOTE_PLACEHOLDER: 'Note for the agent…',
  SEND: 'Send',
  NOTE_HINT: 'The agent reads this at its next step. To stop it here, press Pause first.',
  SHARED_DRIVER: 'Person detection is off (shared driver). Press Pause to stop the agent.',
  NOTES_WAITING: 'Your notes · wait for the next step',
  ASKS: 'Your agent asks',
  ASKS_PRIVATE: 'Your agent asks · private',
  ANSWER_PLACEHOLDER: 'Type an answer…',
  SECRET_PLACEHOLDER: 'Type it here. The agent never sees it.',
  FILL: 'Fill',
  SECRET_SELF: 'Type it in the field yourself, then press Done. The agent never sees it.',
  DONE: 'Done',
  ALLOW: 'Allow',
  SKIP: 'Skip',
  WAITS: 'The agent waits. Nothing else runs.',
  RESULT_PROOF: 'Proof',
  FIX_AT: 'Fix at',
  EMPTY_ACTIVITY: 'Steps show here as the agent takes them, each with what it did.',
  IMPACT_RUN: 'This run',
  CHECKS: 'checks passed',
  BROKE: 'checks failed',
  STEPS_TAKEN: 'steps taken',
  IMPACT_MORE: 'Impact over weeks shows here when this machine is signed in.',
  MEMORY_EMPTY: 'Saved flows show here. Your agent replays them after a change.',
  FLOWS: (n: number) => `Flows · ${String(n)}`,
  REPLAY: 'Replay',
  REPLAY_LABEL: (name: string) => `Replay ${name}`,
  PROJECT: (name: string | undefined) => (name === undefined ? 'This project' : name),
  PASSED: 'checks passed',
  FAILED: 'failed checks your agent saw',
  UNKNOWN: 'not proved',
  CHART_NOTE: 'Each day: checks that passed, and below them the ones that failed.',
  BROKE_MOST: 'Broke most',
  ACCOUNT: 'Account',
  SIGNED_IN: (who: string | undefined) => (who === undefined ? 'Signed in' : `Signed in as ${who}`),
  NOT_SIGNED_IN: 'Not signed in. Sign in to keep runs and share proof.',
  SIGN_IN: 'Sign in',
  HARNESS: [
    'Allow Reticle to drive',
    "Off by default. Lets Reticle's own agent test this project.",
  ],
  HARNESS_NOT_ENTITLED: 'Your plan does not include it.',
  RUN_HARNESS: "Run Reticle's agent",
  RUN_HARNESS_NOTE: 'It tests this project by itself and says what broke.',
  SETTINGS: {
    pointerTip: ['Pointer tip', "The step beside the agent's pointer."],
    spotlight: ['Spotlight lines', 'A short line from Reticle when the run is quiet.'],
    sponsored: ['Sponsored lines', 'Off by default. Always marked Sponsored.'],
    reduceMotion: ['Reduce motion', 'Fewer animations in the panel.'],
  },
  RECORDINGS: ['Recordings', 'Only when the agent asks, for one run. REC shows while it records.'],
  STOP: ['Stop Reticle', 'Ends every run on this machine. Click two times.'],
  STOP_BUTTON: 'Stop',
  STOP_ARMED: 'Click again',
  VERSION: (v: string) => `Reticle ${v}`,
  WELCOME_TITLE: 'Reticle is connected',
  WELCOME_BODY:
    'Your coding agent can now see and use this machine. Ask it to check a change, and watch it work here.',
  WELCOME_LINES: [
    'The pointer shows each step before it runs.',
    'This bar asks when the agent needs you.',
    'Click the bar for the panel. Esc closes it.',
  ],
  GOT_IT: 'Got it',
  SHOWS_ONCE: 'Shows once',
  AGENT_NONE: 'No coding agent connected',
  AGENT_ON: (names: string) => `${names} connected`,
  COPY_PROMPT: 'Copy prompt',
  PROMPT: (url: string) =>
    `Use Reticle to check ${url} in my running app, then tell me the verdict.`,
  COPY_LOG: 'Copy run log',
  PIN_NOTES: 'Pin notes on the page',
  PIN_NOTES_NOTE: 'Click a part of the page to pin a note to it for the agent.',
  SIGN_OUT: 'Copy sign-out command',
  SIGN_OUT_COMMAND: 'reticle logout',
  DASHBOARD: 'Open dashboard ↗',
  SHARE: 'Share',
  SHARE_X: 'Post on X',
  SHARE_LINKEDIN: 'Share on LinkedIn',
  HIDE: ['Hide until reload', 'The panel comes back when the page reloads.'] as const,
  HIDE_BUTTON: 'Hide',
} as const;

const ICON: Partial<Record<CapsuleButton['act'], string>> = {
  pause:
    '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 3v8M9 3v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  resume:
    '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M4.5 2.8v8.4l7-4.2z" fill="currentColor"/></svg>',
  end: '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  'stop-harness':
    '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
};
const GEAR =
  '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

const act = (a: string, extra = ''): string => `${HUD_ACT_ATTR}="${a}"${extra}`;

function buttonHtml(b: CapsuleButton): string {
  const icon = ICON[b.act];
  if (b.text === undefined && icon !== undefined) {
    return `<button type="button" class="rh-ib" ${act(b.act)} aria-label="${esc(b.label)}" title="${esc(b.label)}">${icon}</button>`;
  }
  const cls = true === b.primary ? 'rh-btn rh-btn-primary' : 'rh-btn';
  return `<button type="button" class="${cls}" ${act(b.act)}>${esc(b.text ?? b.label)}</button>`;
}

/** The key that opens the panel in a page: Option on a Mac, Alt elsewhere. */
const PANEL_KEY = { MAC: '⌥R', OTHER: 'Alt+R' } as const;
const MAC_PLATFORM = /Mac|iPhone|iPad|iPod/i;

/** The panel key as this platform names it. */
export function panelKeyLabel(platform: string): string {
  return MAC_PLATFORM.test(platform) ? PANEL_KEY.MAC : PANEL_KEY.OTHER;
}

export function capsuleHtml(view: CapsuleView, panelOpen: boolean, keyHint?: string): string {
  const glyph =
    view.glyph === undefined
      ? ''
      : `<span class="rh-glyph" aria-hidden="true">${esc(view.glyph)}</span>`;
  const meta = view.meta.map((m) => `<span class="rh-meta">${esc(m)}</span>`).join('');
  const place = view.place === undefined ? '' : `<span class="rh-place">${esc(view.place)}</span>`;
  const rec = view.rec ? '<span class="rh-rec">REC</span>' : '';
  const buttons = view.buttons.map(buttonHtml).join('');
  return `<div ${HUD_PART_ATTR}="${HudPart.CAPSULE}" class="rh-capsule" data-mode="${view.mode}" data-tone="${view.tone}" role="status" aria-live="polite"><button type="button" class="rh-mark" ${act(CapsuleAct.PANEL)} aria-label="${esc(CAPSULE_WORDS.PANEL)}" aria-expanded="${String(panelOpen)}">${MARK_SVG}</button><span class="rh-dot" aria-hidden="true"></span>${glyph}<span class="rh-text">${esc(view.text)}</span>${meta}${place}${rec}${keyHint === undefined ? '' : `<span class="rh-key" aria-hidden="true">${esc(keyHint)}</span>`}${buttons}</div>`;
}

function stepGlyph(step: HudStep, current: boolean): string {
  if (StepResult.PASS === step.result || StepResult.OK === step.result) {
    return `<span class="rh-g rh-g-pass">${Glyph.PASS}</span>`;
  }
  if (StepResult.FAIL === step.result || StepResult.REFUSED === step.result) {
    return `<span class="rh-g rh-g-fail">${Glyph.FAIL}</span>`;
  }
  if (StepResult.NONE === step.result) {
    return `<span class="rh-g rh-g-none">${Glyph.PARTIAL}</span>`;
  }
  return current ? '<span class="rh-g rh-g-now">●</span>' : '<span class="rh-g">○</span>';
}

/** A sentence of evidence wraps as text; a short token ("1 change", "POST /cart 200") is a chip. */
const CHIP_MAX = 24;

/**
 * What a step did, and where it happened. The place shows only where it changes: one panel follows a
 * run from an app to a page to a terminal, and the change is the news, not the same name on every row.
 */
function chips(step: HudStep, previous: HudStep | undefined): string {
  const notes: string[] = [];
  const parts: string[] = [];
  for (const e of step.evidence) {
    if (e.length > CHIP_MAX && e.includes(' ')) {
      notes.push(`<p class="rh-ev-note">${esc(e)}</p>`);
    } else {
      parts.push(`<span class="rh-chip">${esc(e)}</span>`);
    }
  }
  if (step.source !== undefined) {
    parts.push(`<span class="rh-chip rh-chip-fail">${esc(step.source)}</span>`);
  }
  const moved = step.place !== undefined && step.place.where !== previous?.place?.where;
  if (moved && step.place !== undefined) {
    parts.push(`<span class="rh-chip rh-chip-place">${esc(step.place.where)}</span>`);
  }
  const row = 0 === parts.length ? '' : `<span class="rh-chips">${parts.join('')}</span>`;
  return `${notes.join('')}${row}`;
}

function askHtml(ask: HudAsk, canFill: boolean, chosen: readonly string[]): string {
  const secret = AskKind.SECRET === ask.kind;
  const kicker = secret ? PANEL_WORDS.ASKS_PRIVATE : PANEL_WORDS.ASKS;
  let body: string;
  if (AskKind.CHOICE === ask.kind || AskKind.MULTI === ask.kind) {
    const multi = AskKind.MULTI === ask.kind;
    const options = ask.options
      .map((o, i) => {
        const pressed = multi ? ` aria-pressed="${String(chosen.includes(o))}"` : '';
        return `<button type="button" class="rh-option"${pressed} ${act(PanelAct.ANSWER_OPTION, ` ${HUD_VALUE_ATTR}="${String(i)}"`)}><span>${esc(o)}</span><span class="rh-key">${String(i + 1)}</span></button>`;
      })
      .join('');
    const done = multi
      ? `<div class="rh-row rh-end"><button type="button" class="rh-btn rh-btn-person" ${act(PanelAct.ANSWER_MULTI)}${0 === chosen.length ? ' disabled' : ''}>${PANEL_WORDS.SEND}</button></div>`
      : '';
    body = options + done;
  } else if (AskKind.CONFIRM === ask.kind) {
    body = `<div class="rh-row rh-end"><button type="button" class="rh-btn" ${act(PanelAct.SKIP)}>${PANEL_WORDS.SKIP}</button><button type="button" class="rh-btn rh-btn-person" ${act(PanelAct.ALLOW)}>${PANEL_WORDS.ALLOW}</button></div>`;
  } else if (TURN_KIND === ask.kind) {
    body = `<div class="rh-row rh-end"><button type="button" class="rh-btn rh-btn-person" ${act(PanelAct.TURN_DONE)}>${PANEL_WORDS.DONE}</button></div>`;
  } else if (secret && !canFill) {
    body = `<p class="rh-sub">${PANEL_WORDS.SECRET_SELF}</p><div class="rh-row rh-end"><button type="button" class="rh-btn rh-btn-person" ${act(PanelAct.SECRET_TYPED)}>${PANEL_WORDS.DONE}</button></div>`;
  } else {
    const type = secret ? 'password' : 'text';
    const placeholder = secret ? PANEL_WORDS.SECRET_PLACEHOLDER : PANEL_WORDS.ANSWER_PLACEHOLDER;
    const send = secret ? PanelAct.ANSWER_SECRET : PanelAct.ANSWER_TEXT;
    const label = secret ? PANEL_WORDS.FILL : PANEL_WORDS.SEND;
    body = `<form class="rh-box" data-hud-form="${send}"><input class="rh-input" type="${type}" autocomplete="off" placeholder="${placeholder}" aria-label="${esc(ask.question)}"><button type="submit" class="rh-btn rh-btn-person">${label}</button></form>`;
  }
  const skip =
    AskKind.CONFIRM === ask.kind || TURN_KIND === ask.kind
      ? ''
      : `<button type="button" class="rh-link" ${act(PanelAct.SKIP)}>${PANEL_WORDS.SKIP}</button>`;
  return `<div class="rh-ask" role="group" aria-label="${esc(ask.question)}"><span class="rh-lbl rh-lbl-person">${kicker}</span><p class="rh-q">${esc(ask.question)}</p>${body}<div class="rh-row"><span class="rh-sub">${PANEL_WORDS.WAITS}</span>${skip}</div></div>`;
}

function nowHtml(state: HudState, canFill: boolean, chosen: readonly string[]): string {
  const ask = state.ask === undefined ? '' : askHtml(state.ask, canFill, chosen);
  const shared = state.sharedDriver
    ? `<p class="rh-sub rh-hint">${PANEL_WORDS.SHARED_DRIVER}</p>`
    : '';
  const run = state.run;
  if (run === undefined || 0 === run.steps.length) {
    const harness = state.impact?.harness;
    const run =
      true === harness?.enabled && harness.entitled
        ? `<div class="rh-row rh-between"><span class="rh-sub">${PANEL_WORDS.RUN_HARNESS_NOTE}</span><button type="button" class="rh-btn rh-btn-reticle" ${act(PanelAct.HARNESS_RUN)}>${PANEL_WORDS.RUN_HARNESS}</button></div>`
        : '';
    return `${ask}${shared}<p class="rh-empty">${PANEL_WORDS.NO_RUN}</p>${agentHtml(state)}${run}${noteBox(state)}`;
  }
  const plan = run.plan ?? [];
  const done = run.steps.length;
  const live = run.endedAt === undefined;
  let rows: string;
  if (0 < plan.length) {
    rows = plan
      .map((text, i) => {
        const step = run.steps[i];
        const current = live && i === done - 1;
        const glyph = step === undefined ? '<span class="rh-g">○</span>' : stepGlyph(step, current);
        const cls =
          step === undefined ? 'rh-step rh-step-todo' : `rh-step${current ? ' rh-step-now' : ''}`;
        return `<li class="${cls}">${glyph}<span>${esc(text)}</span></li>`;
      })
      .join('');
  } else {
    rows = run.steps
      .slice(-6)
      .map((step, i, shown) => {
        const current = live && i === shown.length - 1;
        return `<li class="rh-step${current ? ' rh-step-now' : ''}">${stepGlyph(step, current)}<span>${esc(step.text)}</span></li>`;
      })
      .join('');
  }
  const head =
    0 < plan.length
      ? PANEL_WORDS.PLAN(Math.min(done, plan.length), plan.length)
      : PANEL_WORDS.STEPS(done);
  const why = live ? run.steps.at(-1)?.why : undefined;
  const whyLine = why === undefined ? '' : `<p class="rh-why">${esc(why)}</p>`;
  const time = `<span class="rh-sub">${clock((run.endedAt ?? state.now) - run.startedAt)}</span>`;
  return `${ask}${shared}<div class="rh-row rh-between"><span class="rh-lbl">${head}</span>${time}</div><ol class="rh-steps">${rows}</ol>${whyLine}${noteBox(state)}`;
}

/** The coding agent, on a page: who is connected, or a prompt to paste into one. */
function agentHtml(state: HudState): string {
  const agents = state.impact?.agents;
  if (HudRealm.PAGE !== state.realm || agents === undefined) {
    return '';
  }
  if (0 < agents.length) {
    return `<div class="rh-row rh-agent"><span class="rh-dot-on" aria-hidden="true"></span><span class="rh-sub">${esc(PANEL_WORDS.AGENT_ON(agents.join(', ')))}</span></div>`;
  }
  return `<div class="rh-row rh-between rh-agent"><span class="rh-sub">${PANEL_WORDS.AGENT_NONE}</span><button type="button" class="rh-btn" ${act(PanelAct.COPY_PROMPT)}>${PANEL_WORDS.COPY_PROMPT}</button></div>`;
}

function noteBox(state: HudState): string {
  const waiting =
    0 === state.outbox.length
      ? ''
      : `<span class="rh-lbl">${PANEL_WORDS.NOTES_WAITING}</span><ul class="rh-outbox">${state.outbox.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`;
  return `${waiting}<form class="rh-box rh-note" data-hud-form="${PanelAct.SEND_NOTE}"><input class="rh-input" type="text" autocomplete="off" placeholder="${PANEL_WORDS.NOTE_PLACEHOLDER}" aria-label="${PANEL_WORDS.NOTE_PLACEHOLDER}"><button type="submit" class="rh-btn rh-btn-primary">${PANEL_WORDS.SEND}</button></form><p class="rh-sub rh-hint">${PANEL_WORDS.NOTE_HINT}</p>`;
}

function resultHtml(state: HudState): string {
  const run = state.run;
  if (run?.endedAt === undefined || HudSession.ENDED !== state.session || 0 === run.steps.length) {
    return '';
  }
  const view = capsuleView({ ...state, seenEnd: false, now: run.endedAt });
  const broken = run.steps.find(
    (s) => StepResult.FAIL === s.result || StepResult.REFUSED === s.result,
  );
  const detail =
    broken === undefined
      ? ''
      : `<div class="rh-broken"><div class="rh-row">${stepGlyph(broken, false)}<b>${esc(broken.text)}</b></div>${broken.evidence.map((e) => `<p class="rh-sub">${esc(e)}</p>`).join('')}${broken.source === undefined ? '' : `<p class="rh-src">${PANEL_WORDS.FIX_AT} <code>${esc(broken.source)}</code></p>`}</div>`;
  return `<div class="rh-result" data-tone="${view.tone}"><div class="rh-row"><span class="rh-verdict">${esc(view.glyph ?? '')} ${esc(view.text)}</span><span class="rh-sub rh-push">${view.meta.map(esc).join(' · ')}</span></div>${detail}</div>`;
}

function activityHtml(state: HudState): string {
  const run = state.run;
  if (run === undefined || 0 === run.steps.length) {
    return `<p class="rh-empty">${PANEL_WORDS.EMPTY_ACTIVITY}</p>`;
  }
  const live = run.endedAt === undefined;
  const rows = run.steps
    .map((step, i) => {
      const current = live && i === run.steps.length - 1;
      const fail =
        StepResult.FAIL === step.result || StepResult.REFUSED === step.result ? ' rh-ev-fail' : '';
      return `<li class="rh-ev${fail}"><span class="rh-t">${clock(step.at - run.startedAt)}</span>${stepGlyph(step, current)}<span class="rh-ev-body"><span>${esc(step.text)}</span>${chips(step, run.steps[i - 1])}</span></li>`;
    })
    .join('');
  const copy =
    HudRealm.PAGE === state.realm
      ? `<div class="rh-row rh-end"><button type="button" class="rh-link" ${act(PanelAct.COPY_LOG)}>${PANEL_WORDS.COPY_LOG}</button></div>`
      : '';
  return `${resultHtml(state)}<ol class="rh-activity">${rows}</ol>${copy}`;
}

function impactHtml(state: HudState): string {
  const c = runCounts(state.run);
  const cell = (n: number, words: string, tone = '') =>
    `<div class="rh-stat"><span class="rh-num${tone}">${String(n)}</span><span class="rh-sub">${words}</span></div>`;
  const run =
    0 === c.steps
      ? ''
      : `<span class="rh-lbl">${PANEL_WORDS.IMPACT_RUN}</span><div class="rh-stats">${cell(c.passes, PANEL_WORDS.CHECKS)}${cell(c.fails, PANEL_WORDS.BROKE, 0 < c.fails ? ' rh-num-fail' : '')}${cell(c.steps, PANEL_WORDS.STEPS_TAKEN)}</div>`;
  const impact = state.impact;
  if (impact === undefined) {
    return `${run}<p class="rh-sub">${PANEL_WORDS.IMPACT_MORE}</p>`;
  }
  const top = Math.max(1, ...impact.days.map((d) => d.passed));
  const fails = Math.max(1, ...impact.days.map((d) => d.failed));
  const bars = impact.days
    .map(
      (d) =>
        `<span class="rh-day" title="${esc(d.date)}"><span class="rh-bar" style="height:${String(Math.round((d.passed / top) * 100))}%"></span>${0 < d.failed ? `<span class="rh-bar rh-bar-fail" style="height:${String(Math.round((d.failed / fails) * 100))}%"></span>` : ''}</span>`,
    )
    .join('');
  const broke =
    0 === impact.defects.length
      ? ''
      : `<span class="rh-lbl">${PANEL_WORDS.BROKE_MOST}</span><ul class="rh-outbox rh-defects">${impact.defects
          .map(
            (d) =>
              `<li class="rh-row"><span class="rh-g rh-g-fail">${Glyph.FAIL}</span><span>${esc(d.title)}</span>${d.source === undefined ? '' : `<span class="rh-chip rh-chip-fail rh-push">${esc(d.source)}</span>`}</li>`,
          )
          .join('')}</ul>`;
  const share =
    impact.shareText === undefined
      ? ''
      : `<div class="rh-row rh-share"><span class="rh-lbl">${PANEL_WORDS.SHARE}</span><a class="rh-link" href="${esc(buildXShareUrl(impact.shareText))}" target="_blank" rel="noreferrer noopener">${PANEL_WORDS.SHARE_X}</a><a class="rh-link" href="${esc(buildLinkedInShareUrl())}" target="_blank" rel="noreferrer noopener">${PANEL_WORDS.SHARE_LINKEDIN}</a></div>`;
  return `${share}<span class="rh-lbl">${esc(PANEL_WORDS.PROJECT(impact.projectName))}</span><div class="rh-stats">${cell(impact.passed, PANEL_WORDS.PASSED)}${cell(impact.failed, PANEL_WORDS.FAILED, 0 < impact.failed ? ' rh-num-fail' : '')}${cell(impact.unknown, PANEL_WORDS.UNKNOWN)}</div><div class="rh-chart" role="img" aria-label="${PANEL_WORDS.CHART_NOTE}">${bars}</div><p class="rh-sub">${PANEL_WORDS.CHART_NOTE}</p>${broke}${run}`;
}

function memoryHtml(state: HudState): string {
  const notes =
    HudRealm.PAGE === state.realm
      ? `<div class="rh-row rh-between"><span class="rh-sub">${PANEL_WORDS.PIN_NOTES_NOTE}</span><button type="button" class="rh-btn" ${act(PanelAct.NOTES_START)}>${PANEL_WORDS.PIN_NOTES}</button></div>`
      : '';
  if (0 === state.flows.length) {
    return `${notes}<p class="rh-empty">${PANEL_WORDS.MEMORY_EMPTY}</p>`;
  }
  const rows = state.flows
    .map(
      (f, i) =>
        `<li class="rh-row rh-flow"><span class="rh-flow-name">/${esc(f.name)}</span><button type="button" class="rh-btn rh-push" aria-label="${esc(PANEL_WORDS.REPLAY_LABEL(f.name))}" ${act(PanelAct.REPLAY, ` ${HUD_VALUE_ATTR}="${String(i)}"`)}>${PANEL_WORDS.REPLAY}</button></li>`,
    )
    .join('');
  return `${notes}<span class="rh-lbl">${PANEL_WORDS.FLOWS(state.flows.length)}</span><ul class="rh-outbox rh-flows">${rows}</ul><p class="rh-sub">${PANEL_WORDS.MEMORY_EMPTY}</p>`;
}

/** Settings a page reads. On the computer nothing reads them yet, so they are not offered there. */
const PAGE_ONLY_SETTINGS: ReadonlySet<HudSetting> = new Set([
  HudSetting.POINTER_TIP,
  HudSetting.SPOTLIGHT,
  HudSetting.SPONSORED,
]);

function accountHtml(state: HudState): string {
  const account = state.impact?.account;
  if (account === undefined) {
    return '';
  }
  const url = state.impact?.dashboardUrl;
  const dashboard =
    url === undefined
      ? ''
      : `<a class="rh-link rh-dashboard" href="${esc(url)}" target="_blank" rel="noreferrer noopener">${PANEL_WORDS.DASHBOARD}</a>`;
  const line = account.signedIn
    ? `<span class="rh-set-l">${esc(PANEL_WORDS.SIGNED_IN(account.who))}</span>${dashboard}<button type="button" class="rh-link" ${act(PanelAct.COPY_SIGNOUT)}>${PANEL_WORDS.SIGN_OUT}</button>`
    : `<span><span class="rh-set-l">${PANEL_WORDS.ACCOUNT}</span><span class="rh-set-d">${PANEL_WORDS.NOT_SIGNED_IN}</span></span><button type="button" class="rh-btn rh-btn-primary" ${act(PanelAct.SIGN_IN)}>${PANEL_WORDS.SIGN_IN}</button>`;
  return `<div class="rh-set">${line}</div>`;
}

function harnessHtml(state: HudState): string {
  const harness = state.impact?.harness;
  if (harness === undefined) {
    return '';
  }
  const [label, desc] = PANEL_WORDS.HARNESS;
  const note = harness.entitled ? desc : PANEL_WORDS.HARNESS_NOT_ENTITLED;
  const disabled = harness.entitled ? '' : ' disabled';
  return `<div class="rh-set"><span><span class="rh-set-l">${label}</span><span class="rh-set-d">${note}</span></span><button type="button" role="switch" aria-checked="${String(harness.enabled)}" aria-label="${label}" class="rh-sw"${disabled} ${act(PanelAct.HARNESS_TOGGLE)}></button></div>`;
}

function settingsHtml(
  state: HudState,
  settings: HudSettings,
  version: string | undefined,
  stopArmed: boolean,
): string {
  const rows = (Object.keys(PANEL_WORDS.SETTINGS) as HudSetting[])
    .filter((key) => HudRealm.PAGE === state.realm || !PAGE_ONLY_SETTINGS.has(key))
    .map((key) => {
      const [label, desc] = PANEL_WORDS.SETTINGS[key];
      const on = settings[key];
      return `<div class="rh-set"><span><span class="rh-set-l">${label}</span><span class="rh-set-d">${desc}</span></span><button type="button" role="switch" aria-checked="${String(on)}" aria-label="${label}" class="rh-sw" ${act(PanelAct.SETTING, ` ${HUD_VALUE_ATTR}="${key}"`)}></button></div>`;
    })
    .join('');
  const [recL, recD] = PANEL_WORDS.RECORDINGS;
  const [stopL, stopD] = PANEL_WORDS.STOP;
  const stopText = stopArmed ? PANEL_WORDS.STOP_ARMED : PANEL_WORDS.STOP_BUTTON;
  const ver =
    version === undefined
      ? ''
      : `<div class="rh-set"><span class="rh-set-l">${esc(PANEL_WORDS.VERSION(version))}</span></div>`;
  const [hideL, hideD] = PANEL_WORDS.HIDE;
  const hide =
    HudRealm.PAGE === state.realm
      ? `<div class="rh-set"><span><span class="rh-set-l">${hideL}</span><span class="rh-set-d">${hideD}</span></span><button type="button" class="rh-btn" ${act(PanelAct.HIDE)}>${PANEL_WORDS.HIDE_BUTTON}</button></div>`
      : '';
  return `${rows}${harnessHtml(state)}${accountHtml(state)}${hide}<div class="rh-set"><span><span class="rh-set-l">${recL}</span><span class="rh-set-d">${recD}</span></span></div>${ver}<div class="rh-set"><span><span class="rh-set-l">${stopL}</span><span class="rh-set-d">${stopD}</span></span><button type="button" class="rh-btn rh-btn-danger" data-armed="${String(stopArmed)}" ${act(PanelAct.STOP_RETICLE)}>${stopText}</button></div>`;
}

export interface PanelExtras {
  settings: HudSettings;
  version?: string;
  /** The host can fill a secret itself (a page). On the computer the person types it. */
  canFill: boolean;
  stopArmed: boolean;
  /** The options picked so far on a multi ask. */
  chosen: readonly string[];
}

export function panelHtml(state: HudState, extras: PanelExtras): string {
  const tab = state.panel.tab;
  const tabs = ([HudTab.NOW, HudTab.ACTIVITY, HudTab.IMPACT, HudTab.MEMORY] as const)
    .map(
      (t) =>
        `<button type="button" role="tab" class="rh-tab" aria-selected="${String(t === tab)}" ${act(PanelAct.TAB, ` ${HUD_TAB_ATTR}="${t}"`)}>${PANEL_WORDS.TABS[t]}</button>`,
    )
    .join('');
  const gearOn = HudTab.SETTINGS === tab;
  const gear = `<button type="button" role="tab" class="rh-ib rh-gear" aria-selected="${String(gearOn)}" aria-label="${PANEL_WORDS.TABS.settings}" title="${PANEL_WORDS.TABS.settings}" ${act(PanelAct.TAB, ` ${HUD_TAB_ATTR}="${HudTab.SETTINGS}"`)}>${GEAR}</button>`;
  let body: string;
  if (HudTab.ACTIVITY === tab) {
    body = activityHtml(state);
  } else if (HudTab.IMPACT === tab) {
    body = impactHtml(state);
  } else if (HudTab.MEMORY === tab) {
    body = memoryHtml(state);
  } else if (HudTab.SETTINGS === tab) {
    body = settingsHtml(state, extras.settings, extras.version, extras.stopArmed);
  } else {
    body = nowHtml(state, extras.canFill, extras.chosen);
  }
  return `<section ${HUD_PART_ATTR}="${HudPart.PANEL}" class="rh-panel" role="dialog" aria-label="${PANEL_WORDS.PANEL}"><nav class="rh-tabs" role="tablist">${tabs}${gear}</nav><div class="rh-body" role="tabpanel" data-tab="${tab}">${body}</div></section>`;
}

/** The first-run sheet: once, never during a run (HUD mock, board 14). */
export function welcomeHtml(): string {
  const lines = PANEL_WORDS.WELCOME_LINES.map(
    (l, i) => `<li><span class="rh-chip">${String(i + 1)}</span><span>${l}</span></li>`,
  ).join('');
  return `<section ${HUD_PART_ATTR}="${HudPart.SHEET}" class="rh-sheet" role="dialog" aria-label="${PANEL_WORDS.WELCOME_TITLE}"><div class="rh-row"><span class="rh-g rh-g-pass">${Glyph.PASS}</span><b class="rh-title">${PANEL_WORDS.WELCOME_TITLE}</b></div><p class="rh-sub rh-lead">${PANEL_WORDS.WELCOME_BODY}</p><ol class="rh-welcome">${lines}</ol><div class="rh-row rh-between"><span class="rh-sub">${PANEL_WORDS.SHOWS_ONCE}</span><button type="button" class="rh-btn rh-btn-primary" ${act(PanelAct.WELCOMED)}>${PANEL_WORDS.GOT_IT}</button></div></section>`;
}

/** Whether the first-run sheet shows: at rest, before it was closed once. */
export function showsWelcome(state: HudState): boolean {
  return !state.welcomed && state.run === undefined && state.ask === undefined && !state.panel.open;
}
