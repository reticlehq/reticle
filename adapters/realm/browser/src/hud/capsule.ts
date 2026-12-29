/**
 * The capsule: the one surface of the HUD that is always there (HUD mock, boards 2 and 10). It
 * says, in one line, whether the person must act, what the agent does now, and how the run goes.
 * Colour says who must act and a glyph says it again, so colour is never the only sign. Pure.
 */
import { AskKind } from '@reticlehq/core';
import {
  HudRealm,
  HudSession,
  othersLive,
  runCounts,
  showsResult,
  type HudState,
} from './hud-state.js';

export const CapsuleMode = {
  REST: 'rest',
  ACTING: 'acting',
  QUIET: 'quiet',
  ASK: 'ask',
  PAUSED: 'paused',
  TAKEOVER: 'takeover',
  HARNESS: 'harness',
  DONE: 'done',
  ELSEWHERE: 'elsewhere',
  NOTES: 'notes',
  UNREACHABLE: 'unreachable',
} as const;
export type CapsuleMode = (typeof CapsuleMode)[keyof typeof CapsuleMode];

/** Who must act, which is the colour: the agent, the person, Reticle's own agent, or nobody. */
export const CapsuleTone = {
  AGENT: 'agent',
  PERSON: 'person',
  RETICLE: 'reticle',
  PAUSED: 'paused',
  PASS: 'pass',
  FAIL: 'fail',
  NONE: 'none',
  MUTED: 'muted',
} as const;
export type CapsuleTone = (typeof CapsuleTone)[keyof typeof CapsuleTone];

/** What a capsule button does. Also its HUD telemetry control id. */
export const CapsuleAct = {
  PANEL: 'panel',
  PAUSE: 'pause',
  RESUME: 'resume',
  END: 'end',
  STOP_HARNESS: 'stop-harness',
  ANSWER: 'answer',
  HAND_BACK: 'hand-back',
  RESULT: 'result',
  NOTES_DONE: 'notes-done',
  FIX: 'fix',
} as const;
export type CapsuleAct = (typeof CapsuleAct)[keyof typeof CapsuleAct];

export interface CapsuleButton {
  act: CapsuleAct;
  /** Words on the button; an icon button has none and says it in `label`. */
  text?: string;
  label: string;
  primary?: boolean;
}

export interface CapsuleView {
  mode: CapsuleMode;
  tone: CapsuleTone;
  /** A glyph before the text when the state has one: ✓ ✗ ◐ ❚❚. */
  glyph?: string;
  text: string;
  /** Small mono chips after the text: "4/9", "✓ 3", "1:48". */
  meta: string[];
  /** Where the step happens, on the control panel: "in Notes", "in localhost:3000/checkout". */
  place?: string;
  rec: boolean;
  buttons: CapsuleButton[];
}

/** After this long with no step, the capsule says so: Reticle sees steps, not thought. */
export const QUIET_AFTER_MS = 30_000;

export const CAPSULE_WORDS = {
  READY: 'Ready',
  WORKING: 'Agent working',
  QUIET: 'No step from the agent for 30 s',
  PAUSED_AT: (n: number) => `Paused at step ${String(n)}`,
  PAUSED: 'Paused by you',
  TAKEOVER: 'You have the controls',
  HAND_BACK: 'Hand back',
  ELSEWHERE: "Working in Reticle's browser",
  NOTES: 'Click to pin a note',
  NOTES_DONE: 'Done',
  NEEDS_YOU: (q: string) => `Needs you: ${q}`,
  ANSWER: 'Answer',
  SHOW_FIELD: 'Show field',
  ALLOW: 'Allow or skip',
  HARNESS: (step: string) => `Reticle's agent: ${step}`,
  UNREACHABLE: (at: string) => `Cannot reach Reticle on ${at}`,
  FIX: 'Fix',
  OPEN: 'Open',
  PASSED: (n: number) => `${String(n)} passed`,
  BROKE: (n: number) => `${String(n)} broke`,
  REFUSED: (n: number) => `${String(n)} step${1 === n ? '' : 's'} refused`,
  STEP: (n: number) => `Step ${String(n)}`,
  NOTHING_PROVED: 'Nothing proved',
  IN: (app: string) => `in ${app}`,
  PINNED: (n: number) => `${String(n)} pinned`,
  SHARED_DRIVER: 'Person detection off',
  OTHERS: (n: number) => `+${String(n)} agent${1 === n ? '' : 's'}`,
  PANEL: 'Open the Reticle panel',
  PAUSE: 'Pause the agent',
  RESUME: 'Resume the agent',
  END: 'End the run',
  STOP_HARNESS: "Stop Reticle's agent",
} as const;

export const Glyph = { PASS: '✓', FAIL: '✗', PARTIAL: '◐', PAUSE: '❚❚' } as const;

/** "1:48": minutes and seconds. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}

const PAUSE: CapsuleButton = { act: CapsuleAct.PAUSE, label: CAPSULE_WORDS.PAUSE };
const RESUME: CapsuleButton = { act: CapsuleAct.RESUME, label: CAPSULE_WORDS.RESUME };
const END: CapsuleButton = { act: CapsuleAct.END, label: CAPSULE_WORDS.END };

/** "4/9" with a plan, "4" without; nothing before the first step. */
function progress(state: HudState): string[] {
  const steps = state.run?.steps.length ?? 0;
  if (0 === steps) {
    return [];
  }
  const plan = state.run?.plan?.length;
  return [
    plan !== undefined && 0 < plan
      ? `${String(Math.min(steps, plan))}/${String(plan)}`
      : CAPSULE_WORDS.STEP(steps),
  ];
}

function passChip(state: HudState): string[] {
  const { passes } = runCounts(state.run);
  return 0 < passes ? [`${Glyph.PASS} ${String(passes)}`] : [];
}

/**
 * "in Notes" on the control panel: it sits on the screen, not inside the app or the page, so it
 * says where the step happens. The place of the last step wins; else the joined app.
 */
function where(state: HudState): { place?: string } {
  if (HudRealm.COMPUTER !== state.realm) {
    return {};
  }
  const place = state.run?.steps.at(-1)?.place?.where ?? state.app;
  return place === undefined ? {} : { place: CAPSULE_WORDS.IN(place) };
}

function askButton(kind: string): CapsuleButton {
  if (AskKind.SECRET === kind) {
    return {
      act: CapsuleAct.ANSWER,
      text: CAPSULE_WORDS.SHOW_FIELD,
      label: CAPSULE_WORDS.SHOW_FIELD,
      primary: true,
    };
  }
  const text = AskKind.CONFIRM === kind ? CAPSULE_WORDS.ALLOW : CAPSULE_WORDS.ANSWER;
  return { act: CapsuleAct.ANSWER, text, label: text, primary: true };
}

function doneView(state: HudState): CapsuleView {
  const { passes, fails, refused } = runCounts(state.run);
  const run = state.run;
  const time = run?.endedAt === undefined ? [] : [clock(run.endedAt - run.startedAt)];
  const open: CapsuleButton = {
    act: CapsuleAct.RESULT,
    text: CAPSULE_WORDS.OPEN,
    label: CAPSULE_WORDS.OPEN,
  };
  const base = { mode: CapsuleMode.DONE, rec: false, buttons: [open] };
  if (0 < fails) {
    const proved = 0 < passes ? [`${Glyph.PASS} ${String(passes)}`] : [];
    return {
      ...base,
      tone: CapsuleTone.FAIL,
      glyph: Glyph.FAIL,
      text: CAPSULE_WORDS.BROKE(fails),
      meta: [...proved, ...time],
    };
  }
  // A refused step did not happen: the run did not do what it set out to. Not a failed check, so
  // it says "refused", in the break colour, and it waits to be seen like a break.
  if (0 < refused) {
    const proved = 0 < passes ? [`${Glyph.PASS} ${String(passes)}`] : [];
    return {
      ...base,
      tone: CapsuleTone.FAIL,
      glyph: Glyph.FAIL,
      text: CAPSULE_WORDS.REFUSED(refused),
      meta: [...proved, ...time],
    };
  }
  if (0 < passes) {
    return {
      ...base,
      tone: CapsuleTone.PASS,
      glyph: Glyph.PASS,
      text: CAPSULE_WORDS.PASSED(passes),
      meta: time,
    };
  }
  return {
    ...base,
    tone: CapsuleTone.NONE,
    glyph: Glyph.PARTIAL,
    text: CAPSULE_WORDS.NOTHING_PROVED,
    meta: time,
  };
}

/** The capsule for this moment, by what matters most: the person first, then the run, then rest. */
export function capsuleView(state: HudState): CapsuleView {
  const view = oneRun(state);
  const others = othersLive(state);
  // Another agent works too: said, so a person knows this verdict is one agent's of several.
  // Shared driver: person detection is off, so show it on the capsule beside the run state.
  const extra = [
    ...(state.sharedDriver ? [CAPSULE_WORDS.SHARED_DRIVER] : []),
    ...(0 < others ? [CAPSULE_WORDS.OTHERS(others)] : []),
  ];
  return 0 < extra.length ? { ...view, meta: [...view.meta, ...extra] } : view;
}

function oneRun(state: HudState): CapsuleView {
  if (state.unreachable !== undefined) {
    return {
      mode: CapsuleMode.UNREACHABLE,
      tone: CapsuleTone.FAIL,
      glyph: Glyph.FAIL,
      text: CAPSULE_WORDS.UNREACHABLE(state.unreachable),
      meta: [],
      rec: false,
      buttons: [{ act: CapsuleAct.FIX, text: CAPSULE_WORDS.FIX, label: CAPSULE_WORDS.FIX }],
    };
  }
  const rec = state.recording;
  if (state.takeover) {
    return {
      mode: CapsuleMode.TAKEOVER,
      tone: CapsuleTone.PERSON,
      text: CAPSULE_WORDS.TAKEOVER,
      meta: [],
      rec,
      buttons: [
        {
          act: CapsuleAct.HAND_BACK,
          text: CAPSULE_WORDS.HAND_BACK,
          label: CAPSULE_WORDS.HAND_BACK,
          primary: true,
        },
      ],
    };
  }
  if (state.ask !== undefined) {
    return {
      mode: CapsuleMode.ASK,
      tone: CapsuleTone.PERSON,
      text: CAPSULE_WORDS.NEEDS_YOU(state.ask.question),
      meta: progress(state),
      rec,
      buttons: [askButton(state.ask.kind)],
    };
  }
  if (state.notes !== undefined) {
    return {
      mode: CapsuleMode.NOTES,
      tone: CapsuleTone.PERSON,
      text: CAPSULE_WORDS.NOTES,
      meta: [CAPSULE_WORDS.PINNED(state.notes)],
      rec: false,
      buttons: [
        {
          act: CapsuleAct.NOTES_DONE,
          text: CAPSULE_WORDS.NOTES_DONE,
          label: CAPSULE_WORDS.NOTES_DONE,
          primary: true,
        },
      ],
    };
  }
  if (showsResult(state)) {
    return doneView(state);
  }
  const run = state.run;
  const live = run !== undefined && run.endedAt === undefined && HudSession.ENDED !== state.session;
  if (live && HudSession.PAUSED === state.session) {
    const n = run.steps.length;
    return {
      mode: CapsuleMode.PAUSED,
      tone: CapsuleTone.PAUSED,
      glyph: Glyph.PAUSE,
      text: 0 < n ? CAPSULE_WORDS.PAUSED_AT(n) : CAPSULE_WORDS.PAUSED,
      meta: progress(state),
      ...where(state),
      rec,
      buttons: [RESUME, END],
    };
  }
  if (live && run.harness) {
    const step = run.steps.at(-1)?.text ?? CAPSULE_WORDS.WORKING;
    return {
      mode: CapsuleMode.HARNESS,
      tone: CapsuleTone.RETICLE,
      text: CAPSULE_WORDS.HARNESS(step),
      meta: progress(state),
      rec,
      buttons: [{ act: CapsuleAct.STOP_HARNESS, label: CAPSULE_WORDS.STOP_HARNESS }],
    };
  }
  if (live) {
    const last = run.steps.at(-1);
    const quiet = last !== undefined && state.now - last.at >= QUIET_AFTER_MS;
    if (quiet) {
      return {
        mode: CapsuleMode.QUIET,
        tone: CapsuleTone.MUTED,
        text: CAPSULE_WORDS.QUIET,
        meta: progress(state),
        ...where(state),
        rec,
        buttons: [END],
      };
    }
    return {
      mode: CapsuleMode.ACTING,
      tone: CapsuleTone.AGENT,
      text: last?.text ?? CAPSULE_WORDS.WORKING,
      meta: [...progress(state), ...passChip(state)],
      ...where(state),
      rec,
      buttons: [PAUSE, END],
    };
  }
  if (state.elsewhere) {
    return {
      mode: CapsuleMode.ELSEWHERE,
      tone: CapsuleTone.AGENT,
      text: CAPSULE_WORDS.ELSEWHERE,
      meta: [],
      rec: false,
      buttons: [],
    };
  }
  return {
    mode: CapsuleMode.REST,
    tone: CapsuleTone.MUTED,
    text: CAPSULE_WORDS.READY,
    meta: [],
    rec: false,
    buttons: [],
  };
}
