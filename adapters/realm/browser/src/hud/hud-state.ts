/**
 * The HUD's state: what the person can know about the run, in one value. Pure.
 *
 * Every host turns what it hears into the same events: the computer realm's messages (an app was
 * joined, a step, what the step did, whose turn it is), and the page presenter's. The views read
 * only this state, so the capsule, the panel and the sheets can never describe different moments.
 * The HUD is computer first: an application on the screen is the main case, a page the second.
 */

import type { FlowView, ImpactView } from './hud-data.js';

/** Where the HUD shows. The control panel sits on the computer's screen; a page HUD is the fallback. */
export const HudRealm = { COMPUTER: 'computer', PAGE: 'page' } as const;
export type HudRealm = (typeof HudRealm)[keyof typeof HudRealm];

/** Where a step happens. One panel shows the steps of every realm, each with its place. */
export const StepRealm = {
  COMPUTER: 'computer',
  BROWSER: 'browser',
  TERMINAL: 'terminal',
} as const;
export type StepRealm = (typeof StepRealm)[keyof typeof StepRealm];

/** The realm and the place of a step: the app ("Notes"), the page ("localhost:3000/checkout"), the command. */
export interface StepPlace {
  realm: StepRealm;
  where: string;
}

/** The panel's tabs, in order, then the gear. */
export const HudTab = {
  NOW: 'now',
  ACTIVITY: 'activity',
  IMPACT: 'impact',
  MEMORY: 'memory',
  SETTINGS: 'settings',
} as const;
export type HudTab = (typeof HudTab)[keyof typeof HudTab];

/** What one step did. A step with no result yet is the step now. */
export const StepResult = {
  /** The step changed what it should: the realm saw the effect. */
  OK: 'ok',
  /** The step ran and nothing changed. */
  NONE: 'none',
  /** The realm refused the step (the point was covered, the element was gone). */
  REFUSED: 'refused',
  /** A check passed. */
  PASS: 'pass',
  /** A check failed. */
  FAIL: 'fail',
} as const;
export type StepResult = (typeof StepResult)[keyof typeof StepResult];

/** The session as the agent's `yield` and the person's controls set it. */
export const HudSession = {
  ACTIVE: 'active',
  PAUSED: 'paused',
  ENDED: 'ended',
} as const;
export type HudSession = (typeof HudSession)[keyof typeof HudSession];

export interface HudStep {
  text: string;
  /** Why the agent takes this step: the expectation the step is checked against. */
  why?: string;
  at: number;
  /** Where the step happens, when the host knows. */
  place?: StepPlace;
  /** The daemon session the step was taken in: the panel's controls name it. */
  sessionId?: string;
  result?: StepResult;
  /** What the step did, in a few words each: "2 changes", "POST /cart 200". */
  evidence: string[];
  /** Where to fix a failed check: "src/receipt.tsx:48". */
  source?: string;
}

export interface HudAsk {
  askId: string;
  question: string;
  /** `AskKind`: text, secret, choice, multi or confirm. */
  kind: string;
  options: string[];
}

export interface HudRun {
  startedAt: number;
  endedAt?: number;
  steps: HudStep[];
  /** The agent's plan (`plan` on reticle_intent), when it sent one. */
  plan?: string[];
  /** Reticle's own agent (the Harness) drives, not the person's coding agent. */
  harness: boolean;
}

export interface HudState {
  realm: HudRealm;
  now: number;
  /** The application the computer realm works in, or the page's host. */
  app?: string;
  session: HudSession;
  run?: HudRun;
  ask?: HudAsk;
  /** The person holds the controls (they clicked or typed during the run). */
  takeover: boolean;
  /** The address the HUD tried, while it cannot reach Reticle. */
  unreachable?: string;
  /** Notes pinned, while the person is in notes mode. */
  notes?: number;
  /** A recording runs, so the page blurs private data. */
  recording: boolean;
  /** The agent works somewhere this HUD cannot show (Reticle's own browser). */
  elsewhere: boolean;
  /** Another automation driver shares this tab: automatic person detection is off. */
  sharedDriver: boolean;
  /** Notes the person sent that the agent has not read yet. */
  outbox: string[];
  panel: { open: boolean; tab: HudTab };
  /** The person looked at the result of the run that ended. */
  seenEnd: boolean;
  /** The first-run sheet was shown and closed. */
  welcomed: boolean;
  /** Whose run the panel shows: the agent it belongs to, when the stream names one. */
  runKey?: string;
  /** Other agents' runs on this machine, kept apart so two agents never share one verdict. */
  others: Record<string, { run?: HudRun; session: HudSession }>;
  /** The project's impact, the account and the Harness, from the daemon's IMPACT push. */
  impact?: ImpactView;
  /** The saved flows, from the daemon's FLOWS push: Memory lists them, each with Replay. */
  flows: FlowView[];
}

export type HudEvent =
  | { type: 'tick'; now: number }
  | { type: 'app'; name: string; now: number }
  | { type: 'step'; text: string; why?: string; place?: StepPlace; sessionId?: string; now: number }
  | { type: 'effect'; text: string; result: StepResult; source?: string }
  | { type: 'session'; state: HudSession; now: number }
  | { type: 'plan'; steps: string[]; now: number }
  | { type: 'ask'; ask: HudAsk | undefined }
  | { type: 'takeover'; holding: boolean }
  | { type: 'harness'; driving: boolean; now: number }
  | { type: 'unreachable'; at: string | undefined }
  | { type: 'notes'; count: number | undefined }
  | { type: 'recording'; on: boolean }
  | { type: 'elsewhere'; on: boolean }
  | { type: 'sharedDriver'; on: boolean }
  | { type: 'note'; text: string }
  | { type: 'notesRead' }
  | { type: 'panel'; open: boolean; tab?: HudTab }
  | { type: 'welcomed' }
  | { type: 'impact'; impact: ImpactView }
  | { type: 'flows'; flows: FlowView[] }
  /** The person switched the Harness; the next IMPACT push confirms it. */
  | { type: 'harnessAllowed'; enabled: boolean }
  /** A run's owner became known: the stream named the agent behind this realm's own steps. */
  | { type: 'owner'; from: string; to: string };

/** How long a passed run's result stays on the capsule. A broken run's stays until it is seen. */
export const DONE_SHOW_MS = 12_000;
/** Steps kept for Activity. Older steps leave; the run's counts stay right (they count all). */
export const STEPS_KEPT = 200;

export function initialHudState(realm: HudRealm, now: number): HudState {
  return {
    realm,
    now,
    session: HudSession.ENDED,
    takeover: false,
    recording: false,
    elsewhere: false,
    sharedDriver: false,
    outbox: [],
    panel: { open: false, tab: HudTab.NOW },
    seenEnd: true,
    welcomed: false,
    others: {},
    flows: [],
  };
}

/** A new run, or the one going on. A step after the run ended starts a new run. */
function liveRun(state: HudState, now: number, harness = false): HudRun {
  const run = state.run;
  if (run !== undefined && run.endedAt === undefined) {
    return run;
  }
  return { startedAt: now, steps: [], harness };
}

function withLastStep(run: HudRun, change: (step: HudStep) => HudStep): HudRun {
  const last = run.steps.at(-1);
  if (last === undefined) {
    return run;
  }
  return { ...run, steps: [...run.steps.slice(0, -1), change(last)] };
}

export function reduceHud(state: HudState, event: HudEvent): HudState {
  switch (event.type) {
    case 'tick':
      return { ...state, now: event.now };
    case 'app':
      return {
        ...state,
        app: event.name,
        session: HudSession.ACTIVE,
        run: liveRun(state, event.now),
      };
    case 'step': {
      const run = liveRun(state, event.now, state.run?.harness ?? false);
      const step: HudStep = {
        text: event.text,
        at: event.now,
        evidence: [],
        ...(event.why === undefined ? {} : { why: event.why }),
        ...(event.place === undefined ? {} : { place: event.place }),
        ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
      };
      const steps = [...run.steps, step].slice(-STEPS_KEPT);
      return { ...state, session: HudSession.ACTIVE, run: { ...run, steps }, seenEnd: false };
    }
    case 'effect': {
      const run = state.run;
      if (run === undefined) {
        return state;
      }
      const next = withLastStep(run, (step) => ({
        ...step,
        result: event.result,
        evidence: '' === event.text ? step.evidence : [...step.evidence, event.text],
        ...(event.source === undefined ? {} : { source: event.source }),
      }));
      return { ...state, run: next };
    }
    case 'session': {
      if (HudSession.ENDED === event.state) {
        const run = state.run;
        const ended =
          run === undefined || run.endedAt !== undefined ? run : { ...run, endedAt: event.now };
        return {
          ...state,
          session: event.state,
          ...(ended === undefined ? {} : { run: ended }),
          takeover: false,
          seenEnd: run === undefined || 0 === run.steps.length,
        };
      }
      return {
        ...state,
        session: event.state,
        ...(HudSession.ACTIVE === event.state ? { takeover: false } : {}),
      };
    }
    case 'plan': {
      // An agent says its plan before its first step: the plan starts the run.
      const run = liveRun(state, event.now, state.run?.harness ?? false);
      return { ...state, run: { ...run, plan: event.steps } };
    }
    case 'ask': {
      if (event.ask === undefined) {
        const { ask: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, ask: event.ask };
    }
    case 'takeover':
      return { ...state, takeover: event.holding };
    case 'harness': {
      if (!event.driving) {
        return state.run === undefined
          ? state
          : { ...state, run: { ...state.run, harness: false } };
      }
      const run = liveRun(state, event.now, true);
      return { ...state, session: HudSession.ACTIVE, run: { ...run, harness: true } };
    }
    case 'unreachable': {
      if (event.at === undefined) {
        const { unreachable: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, unreachable: event.at };
    }
    case 'notes': {
      if (event.count === undefined) {
        const { notes: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, notes: event.count };
    }
    case 'recording':
      return { ...state, recording: event.on };
    case 'elsewhere':
      return { ...state, elsewhere: event.on };
    case 'sharedDriver':
      return { ...state, sharedDriver: event.on };
    case 'note':
      return { ...state, outbox: [...state.outbox, event.text] };
    case 'notesRead':
      return { ...state, outbox: [] };
    case 'panel': {
      const tab = event.tab ?? state.panel.tab;
      // Opening the panel after a run ended is looking at its result.
      const seenEnd = state.seenEnd || (event.open && HudSession.ENDED === state.session);
      return { ...state, panel: { open: event.open, tab }, seenEnd };
    }
    case 'welcomed':
      return { ...state, welcomed: true };
    case 'impact':
      return { ...state, impact: event.impact };
    case 'flows':
      return { ...state, flows: event.flows };
    case 'owner':
      return ownerKnown(state, event.from, event.to);
    case 'harnessAllowed': {
      const harness = state.impact?.harness;
      if (state.impact === undefined || harness === undefined) {
        return state;
      }
      return {
        ...state,
        impact: { ...state.impact, harness: { ...harness, enabled: event.enabled } },
      };
    }
    default:
      return state;
  }
}

export interface RunCounts {
  passes: number;
  fails: number;
  /** Steps the realm refused: they did not happen. */
  refused: number;
  steps: number;
}

/** The verdicts of a run: checks that passed and failed, and every step taken. */
export function runCounts(run: HudRun | undefined): RunCounts {
  let passes = 0;
  let fails = 0;
  let refused = 0;
  for (const step of run?.steps ?? []) {
    if (StepResult.PASS === step.result) {
      passes += 1;
    } else if (StepResult.FAIL === step.result) {
      fails += 1;
    } else if (StepResult.REFUSED === step.result) {
      refused += 1;
    }
  }
  return { passes, fails, refused, steps: run?.steps.length ?? 0 };
}

/** The run ended and its result still shows: a pass for a while, a break until it is seen. */
export function showsResult(state: HudState): boolean {
  const run = state.run;
  if (HudSession.ENDED !== state.session || run?.endedAt === undefined || state.seenEnd) {
    return false;
  }
  if (0 === run.steps.length) {
    return false;
  }
  const counts = runCounts(run);
  if (0 < counts.fails || 0 < counts.refused) {
    return true;
  }
  return state.now - run.endedAt < DONE_SHOW_MS;
}

/** The focused run goes on, or its result still waits to be seen: the panel keeps it in front. */
function holdsFocus(state: HudState): boolean {
  const run = state.run;
  const live = run !== undefined && run.endedAt === undefined && HudSession.ENDED !== state.session;
  return live || showsResult(state);
}

/**
 * Apply an event that belongs to one agent's run. One daemon serves every agent on the machine, so
 * the stream carries several runs at once; each is kept apart, and the panel shows one. A new
 * agent's run comes to the front only when the one in front is over and its result was seen. An ask
 * is never kept back: a person must see every question.
 */
export function reduceKeyed(state: HudState, key: string | undefined, event: HudEvent): HudState {
  if (
    key === undefined ||
    'ask' === event.type ||
    state.runKey === undefined ||
    key === state.runKey
  ) {
    const next = reduceHud(state, event);
    return key === undefined || next.run === undefined || 'ask' === event.type
      ? next
      : { ...next, runKey: key };
  }
  const kept = state.others[key];
  // The other agent's run alone, never with the run in front: their steps must not mix.
  const { run: _front, ...base } = state;
  const theirs: HudState = {
    ...base,
    session: kept?.session ?? HudSession.ENDED,
    ...(kept?.run === undefined ? {} : { run: kept.run }),
  };
  if (holdsFocus(state)) {
    const aside = reduceHud(theirs, event);
    return {
      ...state,
      others: {
        ...state.others,
        [key]: { session: aside.session, ...(aside.run === undefined ? {} : { run: aside.run }) },
      },
    };
  }
  const others = { ...state.others };
  delete others[key];
  if (state.runKey !== undefined) {
    others[state.runKey] = {
      session: state.session,
      ...(state.run === undefined ? {} : { run: state.run }),
    };
  }
  return reduceHud({ ...theirs, others, runKey: key }, event);
}

/** How many other agents have a run going now. */
export function othersLive(state: HudState): number {
  return Object.values(state.others).filter(
    (o) => o.run !== undefined && o.run.endedAt === undefined && HudSession.ENDED !== o.session,
  ).length;
}

/** Two runs of one agent, as one: their steps in the order they happened. */
function joined(front: HudRun | undefined, aside: HudRun | undefined): HudRun | undefined {
  if (front === undefined || aside === undefined) {
    return front ?? aside;
  }
  const steps = [...front.steps, ...aside.steps].sort((a, b) => a.at - b.at).slice(-STEPS_KEPT);
  return { ...front, startedAt: Math.min(front.startedAt, aside.startedAt), steps };
}

/**
 * The agent behind a run kept under a placeholder became known. Its steps join that agent's run
 * wherever it is, in front or aside, so one agent's work across realms is one run.
 */
function ownerKnown(state: HudState, from: string, to: string): HudState {
  const others = { ...state.others };
  if (state.runKey === from) {
    const theirs = others[to];
    delete others[to];
    const run = joined(state.run, theirs?.run);
    return { ...state, others, runKey: to, ...(run === undefined ? {} : { run }) };
  }
  const kept = others[from];
  if (kept === undefined) {
    return state;
  }
  delete others[from];
  if (state.runKey === to) {
    const run = joined(state.run, kept.run);
    return { ...state, others, ...(run === undefined ? {} : { run }) };
  }
  const there = others[to];
  const run = joined(there?.run, kept.run);
  others[to] = { session: there?.session ?? kept.session, ...(run === undefined ? {} : { run }) };
  return { ...state, others };
}

/** The session the run in front is in now: the last step that named one. Controls are sent there. */
export function runSession(state: HudState): string | undefined {
  const steps = state.run?.steps ?? [];
  for (let i = steps.length - 1; 0 <= i; i -= 1) {
    const id = steps[i]?.sessionId;
    if (id !== undefined) {
      return id;
    }
  }
  return undefined;
}
