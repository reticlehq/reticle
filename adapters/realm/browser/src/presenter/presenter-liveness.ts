// What the liveness heartbeat says on each tick. Pure: the presenter reads the clock and paints.

export const LivenessStep = {
  /** Keep what is on screen. */
  NONE: 'none',
  /** The idle-end window passed: the session ends. */
  END: 'end',
  /** Nothing is being planned: say Ready. */
  READY: 'ready',
  /** Alive and between actions: "planning next action · 8s". */
  PLANNING: 'planning',
} as const;
export type LivenessStep = (typeof LivenessStep)[keyof typeof LivenessStep];

export interface LivenessInput {
  /** The session already ended: leave the summary. */
  ended: boolean;
  /** Time since the last agent activity. */
  idleMs: number;
  idleEndMs: number;
  idleNoticeMs: number;
  /** An action was painted in this session. */
  acted: boolean;
  /** The Harness drives now. */
  harnessDriving: boolean;
  /** The Harness made the last logged action. */
  harnessActedLast: boolean;
}

export function livenessStep(input: LivenessInput): LivenessStep {
  if (input.ended) {
    return LivenessStep.NONE;
  }
  // Crossed the idle-end window → auto-end (glow off, panel kept).
  if (input.idleMs >= input.idleEndMs) {
    return LivenessStep.END;
  }
  // Still active (or a brief think): keep the action text.
  if (input.idleMs < input.idleNoticeMs) {
    return LivenessStep.NONE;
  }
  /*
   * Nothing has acted in this session yet, so there is no NEXT action being planned.
   *
   * A page that has just connected and has no agent attached sat there counting — "planning next
   * action · 8s" — which invents an agent and then reports on its thinking. It is the first thing
   * a person sees on their first run, next to a tour explaining that Reticle does not make things
   * up. `Ready` is already on screen and is exactly true: connected, waiting.
   *
   * "Acted" is the right test because the presenter sets the action text on every path that paints
   * an action and on nothing else, so "still empty" means no action has ever been painted.
   */
  if (!input.acted) {
    return LivenessStep.NONE;
  }
  // The Harness is the one driving: "planning next action" would describe an agent that is waiting.
  if (input.harnessDriving) {
    return LivenessStep.NONE;
  }
  // The Harness acted last and is not driving: its run is over (a run that ended on a reload never
  // told this page so), and no agent is planning anything. Ready is what is true.
  if (input.harnessActedLast) {
    return LivenessStep.READY;
  }
  // Alive and between actions — NOT idle. The session is still running and the next action is
  // being decided; END above is the only step that says nothing more is coming.
  return LivenessStep.PLANNING;
}
