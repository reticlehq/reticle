/**
 * What a planned sequence proved, from what its steps DECLARED.
 *
 * A batch that acts without declaring a consequence is the fastest way yet built to prove nothing —
 * it drives a whole journey in one round trip and every step reports `ok`, which reads as success and
 * is not. The engine already refuses this shape for a single action (`no-fault`: "nothing was declared
 * to prove -- this is not verification"); a plan has to refuse it too, or batching becomes a false
 * green with a speed improvement attached.
 *
 * Pure on purpose: the decision is separable from the driving, so it is tested without a browser,
 * exactly as `runVerify` is separable from the connection it runs over.
 *
 * The coverage is never averaged away. A plan of twelve steps where three declared and all three held
 * is verified FOR THOSE THREE and silent about nine, and `because` says so — reporting it as "25%
 * verified" would be the arithmetic that hides the nine.
 */

import { ReticleTool, Verified, VerifiedReason } from '@reticlehq/core';

/**
 * What to do when a step's declared consequence does not hold.
 *
 * `halt` is the default because a dependent chain is the common case: continuing past a broken login
 * produces a run of meaningless failures that bury the one real finding. `continue` is right for a
 * sweep of independent controls, where stopping at the first would hide the other thirteen.
 */
export const DeviationMode = { HALT: 'halt', CONTINUE: 'continue' } as const;
export type DeviationMode = (typeof DeviationMode)[keyof typeof DeviationMode];

/** What one step's declared consequence produced. `declared: false` means the step asserted nothing. */
export interface StepExpectation {
  declared: boolean;
  /** Whether the declared consequence held. Absent when nothing was declared. */
  held?: boolean;
  /** What was seen instead, on a miss — the half of the answer a repair actually needs. */
  observed?: string;
  expected?: string;
  /**
   * Contradiction kinds positively observed in this step's window — deciding ones only, the same
   * filter act_and_wait applies. A held step with one is a UI that advanced over a failed write.
   */
  contradicted?: readonly string[];
  /**
   * Why this step could not be judged at all: its target was missing (nothing was acted on), the
   * page left the app and the observation went with it, or the predicate could not be read. Such a
   * step is undecided, never a miss — `unknown`, as act_and_wait says.
   */
  undecided?: string;
  /** The step's action (`click`, `fill`), so a plan that could not judge a step can name it. */
  action?: string;
  /** A real frame flushed after this step's action, as `settled` on its act result says. */
  settled?: boolean;
  /**
   * Absence-derived contradiction kinds seen in this step's window (a request that never settled,
   * for example). They do not decide a miss, but they stop a plan from claiming no channel saw a
   * problem.
   */
  doubted?: readonly string[];
}

export interface SequenceGrade {
  verified: Verified;
  /** The deciding clause, from core's list, so a sequence verdict is counted by reason like any other. */
  reason: VerifiedReason;
  /** Steps that declared a consequence. */
  declared: number;
  total: number;
  /** One sentence naming the deciding evidence — a miss first, coverage otherwise. */
  because: string;
}

/**
 * The plan this grade is about, which is not the same as the steps that were reached.
 *
 * `total` used to be `steps.length` — the steps that got far enough to carry an expectation — while
 * the caller's `coverage.total` counted the plan. A two-step sequence refused at step one answered
 * "all 1 step(s) declared nothing" beside `coverage: { total: 2 }`: two numbers for one plan.
 */
interface SequencePlan {
  /** How many steps the caller asked for. */
  readonly planned: number;
  /** Whether anything actually reached the page. */
  readonly dispatched: boolean;
  /** The capture lost events inside the plan's window, so no channel saw all of it. */
  readonly captureLost?: boolean;
}

/** The sentence for a plan whose steps declared nothing. */
function undeclaredBecause(total: number, dispatched: boolean): string {
  if (0 === total) {
    return 'the plan had no steps, so nothing was driven and nothing was proved';
  }
  // A step refused before dispatch is a malformed call: telling its author to add an `expect`
  // sends them to the wrong thing.
  if (!dispatched) {
    return `nothing was dispatched, so none of the ${String(total)} step(s) ran — read the per-step \`error\` for the one that was refused, and fix that before adding an \`expect\``;
  }
  return `all ${String(total)} step(s) declared nothing, so the app was driven but not verified — give each step an \`expect\` naming the consequence it causes`;
}

/** A step as a sentence names it: its number, counted from 1, and its action when it has one. */
function stepName(index: number, action: string | undefined): string {
  const number = `step ${String(index + 1)}`;
  return action === undefined ? number : `${number} (${action})`;
}

export function gradeSequence(
  steps: readonly StepExpectation[],
  plan: SequencePlan = { planned: steps.length, dispatched: true },
): SequenceGrade {
  const total = Math.max(plan.planned, steps.length);
  const declaring = steps.filter((step) => step.declared);
  const declared = declaring.length;
  // `held: false` on an undeclared step means it could not be performed at all — the journey broke
  // there whether or not anything was declared about it.
  const missed = steps.find(
    (step) =>
      step.undecided === undefined && (step.declared ? true !== step.held : false === step.held),
  );

  // A miss decides the grade before coverage does. How much of the plan declared nothing is
  // context on a red, never a softening of it.
  if (missed !== undefined) {
    const observed = missed.observed ?? 'nothing that matched';
    return {
      verified: Verified.NO,
      reason: VerifiedReason.ASSERTION_FAILED,
      declared,
      total,
      because: `a declared consequence did not hold — observed ${observed}`,
    };
  }

  // Same rule as a single action: an observed contradiction outranks a consequence that held.
  const contradictedAt = steps.findIndex((step) => (step.contradicted ?? []).length > 0);
  if (contradictedAt >= 0) {
    const kinds = (steps[contradictedAt]?.contradicted ?? []).join(', ');
    return {
      verified: Verified.NO,
      reason: VerifiedReason.CONTRADICTED,
      declared,
      total,
      because: `step ${String(contradictedAt + 1)}: channels disagree about this action (${kinds}) even though it went on`,
    };
  }

  // Nothing failed that was seen: a step nobody could judge leaves the plan undecided. The sentence
  // names the step and what was missing, so the agent knows which step to change (#2204).
  const unjudgedAt = steps.findIndex((step) => step.undecided !== undefined);
  if (unjudgedAt >= 0) {
    const unjudged = steps[unjudgedAt];
    return {
      verified: Verified.UNKNOWN,
      reason: VerifiedReason.INCONCLUSIVE,
      declared,
      total,
      because: `${stepName(unjudgedAt, unjudged?.action)} could not be judged: ${unjudged?.undecided ?? ''}`,
    };
  }

  /*
   * Nothing declared is `no-fault` over a quiet plan and `unknown` otherwise. This is the rule a
   * single action follows (`engine/src/evidence/verified.ts`): no-fault claims the whole window was
   * observed, so every step must report a settled frame, no step may carry an absence-derived
   * finding, and the capture must be whole. `unknown` sends an agent to look again with better
   * coverage. When the plan was quiet, that cannot help: the fix is to declare a consequence.
   */
  if (0 === declared) {
    const quiet =
      plan.dispatched &&
      true !== plan.captureLost &&
      steps.length > 0 &&
      steps.every((step) => true === step.settled && 0 === (step.doubted ?? []).length);
    return {
      verified: quiet ? Verified.NO_FAULT : Verified.UNKNOWN,
      reason: VerifiedReason.NOTHING_DECLARED,
      declared,
      total,
      because: undeclaredBecause(total, plan.dispatched),
    };
  }

  // A journey is proved at its END. Declaring only early steps checks that it started, and a yes
  // there was the one a single act_and_wait on the last step would never have given.
  if (steps.length < total) {
    return {
      verified: Verified.UNKNOWN,
      reason: VerifiedReason.EVIDENCE_INCOMPLETE,
      declared,
      total,
      because: `only ${String(steps.length)} of ${String(total)} steps ran, so the journey never reached its end`,
    };
  }
  if (true !== steps.at(-1)?.declared) {
    return {
      verified: Verified.UNKNOWN,
      reason: VerifiedReason.EVIDENCE_INCOMPLETE,
      declared,
      total,
      because: `the last step, where the journey ends, declared nothing — give it an \`expect\` naming the end state (${String(declared)} of ${String(total)} steps declared one)`,
    };
  }

  return {
    verified: Verified.YES,
    reason: VerifiedReason.PROVED,
    declared,
    total,
    because:
      declared === total
        ? `every declared consequence held (${String(declared)} of ${String(total)} steps)`
        : `every declared consequence held, but only ${String(declared)} of ${String(total)} steps declared one — the rest were driven, not verified`,
  };
}

/**
 * The offer to keep a driven plan as a flow, or nothing.
 *
 * A completed sequence is already a compiled program — anchors resolved, actions ordered, and, where
 * a step declared one, a consequence. It is a flow minus somebody deciding to save it, and the agent
 * holds the whole thing at the moment it is cheapest to keep.
 *
 * The gate is the part that matters: **no consequence, no save.** A plan where every step drove and
 * none declared replays green whatever the app does, so offering to keep it would manufacture
 * regression coverage that cannot go red — the same false green `unverifiable` names on the suite,
 * one step earlier. A plan whose consequence did NOT hold is not offered either: that journey is the
 * bug report, not the regression test, and saving it now would pin the broken behaviour as expected.
 *
 * The coverage travels in the sentence for the same reason it travels on the verdict. Keeping a
 * two-of-twelve plan as a regression flow is a reasonable thing to do and a bad thing to do without
 * knowing it.
 */
/** The stopped recording a proved journey is held under, so the `keep` offer can be taken. */
export const JOURNEY_RECORDING = 'last-journey';

/** Why saving `last-journey` refuses after a journey that was not offered for keeping. */
export const JOURNEY_NOT_KEPT = 'the last journey did not verify yes; nothing to keep';

/**
 * Why saving `last-journey` refuses after an act_and_wait proved something.
 *
 * `last-journey` is the last reticle_act { steps }. An agent that proved its newest action with
 * act_and_wait reads the name as "my last journey", and the save kept an older journey (#2637).
 */
export function journeyOvertaken(driveFlow: string | undefined): string {
  const named = driveFlow === undefined ? 'as a drive flow' : `as a flow named like '${driveFlow}'`;
  return (
    `the newest proved action was a ${ReticleTool.ACT_AND_WAIT}. It came after the last ` +
    `${ReticleTool.ACT} { steps }, so "${JOURNEY_RECORDING}" holds an older journey. ` +
    `Session end saves the ${ReticleTool.ACT_AND_WAIT} ${named}. ` +
    `If the action extends a flow that is already saved, that flow keeps its name. ` +
    `Find the flow with ${ReticleTool.FLOW_LIST} after the session ends. To save the action under ` +
    `your own name now, do it again as ${ReticleTool.ACT} { steps } and save "${JOURNEY_RECORDING}".`
  );
}

export function offerToKeep(grade: SequenceGrade): string | undefined {
  if (grade.verified !== Verified.YES || 0 === grade.declared) {
    return undefined;
  }
  return (
    `this plan proved something (${String(grade.declared)} of ${String(grade.total)} steps declared a ` +
    'consequence and every one held) — keep it as a regression flow with ' +
    `reticle_flow_save { flowName: "${JOURNEY_RECORDING}", saveAs: "<name>" }, and the steps that declared nothing will replay ` +
    'without proving anything, exactly as they did here'
  );
}
