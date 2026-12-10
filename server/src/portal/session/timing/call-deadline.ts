/**
 * A total deadline for one tool call (#2301).
 *
 * `timeout_ms` on `reticle_lease` and `reticle_navigate` bounded only ONE wait inside the call: the
 * readiness wait after the page loaded, or the arrival scan. The steps before it had their own
 * bounds, or none. `pool.acquire` waits up to the pool's navigation timeout for `goto`, whatever
 * `timeout_ms` says. A dev server that accepted the connection and compiled for minutes kept the
 * call open for minutes, and the agent host had to stop it.
 *
 * Now the dispatcher races the handler against `timeout_ms` plus {@link CALL_DEADLINE_MARGIN_MS}.
 * After the deadline the call answers with a refusal that names the step that was still waiting.
 * The handler marks its steps with {@link callStep}. The label lives in an AsyncLocalStorage
 * store, so a step does not have to pass it down by hand.
 *
 * The handler is not killed: JavaScript cannot stop a promise. It is told. {@link callSignal}
 * aborts at the deadline. A step that finishes late sees with {@link callAbandoned} that nobody
 * waits for its result, and undoes it (a lease that arrives after the deadline is released, not
 * left to the reaper). A slow step that cannot take a signal gets its own bound from
 * {@link callDeadlineMs}: the lease's page load does.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ReticleTool } from '@reticlehq/core';

/**
 * The tools whose `timeout_ms` is the caller's budget for the whole call, so it can bound the call.
 * Not every `timeout_ms` means that: on `reticle_act_sequence` it bounds each step, and on
 * `reticle_act_and_wait` it bounds the wait after the action. Those tools are not listed here.
 */
export const DEADLINED_TOOLS: ReadonlySet<string> = new Set([
  ReticleTool.LEASE,
  ReticleTool.LEASE_ACQUIRE,
  ReticleTool.NAVIGATE,
]);

/**
 * Time on top of `timeout_ms` before the call gives up. `timeout_ms` bounds the WAIT the caller
 * asked for. The work around that wait (open a context, read the answer, build the result) needs
 * some time too, and must not turn a call that is nearly done into a refusal.
 */
export const CALL_DEADLINE_MARGIN_MS = 5_000;

/** The step label when the handler has not marked one. */
export const UNNAMED_STEP = 'the tool handler';

interface CallScope {
  step: string | undefined;
  readonly signal: AbortSignal;
}

const scope = new AsyncLocalStorage<CallScope>();

/** The total deadline for a call with this `timeout_ms`, or `undefined` when it has none. */
export function callDeadlineMs(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    return undefined;
  }
  return timeoutMs + CALL_DEADLINE_MARGIN_MS;
}

/** Thrown when a call passes its total deadline. `step` is the step that was still waiting. */
export class CallDeadlineError extends Error {
  constructor(
    readonly tool: string,
    readonly step: string,
    readonly deadlineMs: number,
  ) {
    super(
      `${tool} did not finish in ${String(deadlineMs)} ms (timeout_ms plus ` +
        `${String(CALL_DEADLINE_MARGIN_MS)} ms). It was still waiting for: ${step}. ` +
        'Nothing more will come from this call. If the app is still starting (a first compile), ' +
        'call again with a larger timeout_ms.',
    );
    this.name = 'CallDeadlineError';
  }
}

/**
 * Run `fn` under a total deadline of `timeoutMs` plus the margin. With no `timeoutMs`, `fn` runs as
 * before, with no deadline. The timer is cleared when `fn` settles, so a quick call leaves nothing
 * behind.
 */
export async function withCallDeadline<T>(
  tool: string,
  timeoutMs: number | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const deadlineMs = callDeadlineMs(timeoutMs);
  if (deadlineMs === undefined) {
    return fn();
  }
  const controller = new AbortController();
  const current: CallScope = { step: undefined, signal: controller.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new CallDeadlineError(tool, current.step ?? UNNAMED_STEP, deadlineMs);
      controller.abort(error);
      reject(error);
    }, deadlineMs);
  });
  const work = scope.run(current, fn);
  // A handler that fails AFTER the deadline has nobody to tell. Without this its rejection is
  // unhandled, and Node ends the daemon.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mark the step `fn` runs, so a deadline names it. Outside a call with a deadline it only runs
 * `fn`. Steps nest: the inner label holds while the inner step runs, then the outer label is back.
 */
export async function callStep<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const current = scope.getStore();
  if (current === undefined) {
    return fn();
  }
  const outer = current.step;
  current.step = label;
  try {
    return await fn();
  } finally {
    current.step = outer;
  }
}

/** The signal that aborts at this call's deadline. `undefined` when the call has no deadline. */
export function callSignal(): AbortSignal | undefined {
  return scope.getStore()?.signal;
}

/** True when this call had a deadline and it has passed: nobody waits for the result now. */
export function callAbandoned(): boolean {
  return true === scope.getStore()?.signal.aborted;
}
