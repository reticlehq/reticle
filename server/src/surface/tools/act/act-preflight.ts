/**
 * Everything refused BEFORE the action window opens.
 *
 * Both checks here share one property, and it is the reason they belong together: each is decidable
 * without touching the page, and each would otherwise be discovered only after the click had landed
 * — when the action is spent, the page has moved, and the honest answer has already been lost.
 *
 * Refusing early is not a convenience. `reticle_act_and_wait` promises a verdict, and a verdict that
 * blames the app for the caller's own mistake is the most damaging thing a verification tool can
 * produce: it sends somebody to fix code that is not broken. "Nothing was acted on" is a far better
 * outcome than "unknown".
 */
import { PredicateSchema } from '@reticlehq/engine/question/predicate/predicate-schema.js';
import { parsePredicate } from '@reticlehq/engine/question/predicate/predicate-parse.js';
import { SESSION_REF, isGlobalPressCall, unissuedRefRefusal } from '@reticlehq/core';
import { isDocumentGoneError } from '@/portal/session/facts/session-replaced.js';
import { SessionReplacedError } from '@/portal/session/page-commands/pending-commands.js';
import { assertNativeInputSupported } from './act-danger.js';
import { targetFieldTypeRefusal } from '@/surface/tools/read/query-shape.js';
import {
  unevaluablePredicateReason,
  vacuousPredicateReason,
} from '@reticlehq/engine/question/predicate/predicate-precheck.js';

/**
 * Refuse a sequence whose steps cannot be addressed.
 *
 * `steps` is a bare array of objects, so a step with neither `ref` nor `target` used to travel on
 * and dispatch as `ref: ''`. The browser then threw `ref '' no longer resolves to an element` —
 * a stale-ref diagnosis for a missing locator — and the caller went looking for a re-render.
 *
 * `target` is the same locator `reticle_act` / `reticle_act_and_wait` take; the handler resolves it
 * with `resolveActTarget` before dispatch. This check asks that every step names one of the two,
 * except a document-key press (Escape, Tab, a modifier shortcut), which is not aimed at an element.
 * It runs before the first step, so a typo in step three cannot leave one and two applied.
 */
/**
 * Keys an agent reaches for when it means "and prove this happened", and that this tool does not read.
 *
 * A sub-step reads `ref`/`target`/`action`/`args`/`expect` and nothing else, and the schema is a
 * permissive record, so any other spelling is accepted and dropped. `until` is the likeliest by a
 * distance: it is what act_and_wait — the tool immediately next to this one — calls its assertion.
 *
 * Silently ignoring one manufactures a false green. A sequence carrying an impossible `until` came
 * back `completed: 1` with no error and nothing said about the predicate, which reads as the
 * consequence having held.
 *
 * `expect` is deliberately NOT here. It used to be, from when a sub-step genuinely could not be
 * graded — and it stayed after that changed, so the tool's own schema advertised `expect` as "what
 * makes a step PROVE something" while this check refused every step carrying one. An agent following
 * the documentation got a hard refusal, and the entire graded path was unreachable. Found by driving
 * a three-step plan against a live daemon; no unit test could see it, because they all call the
 * grader and the handler internals directly and never pass through this door.
 */
const CONSEQUENCE_KEYS = ['until', 'assert', 'waitFor'] as const;

/**
 * What a step says about ITSELF rather than about the action: everything else is an action argument.
 *
 * A step is one `reticle_act` call, and `reticle_act` takes its arguments flat — so
 * `{ ref, action: "fill", value: "…" }` is the obvious way to write one, and the sequence dropped
 * `value` silently. The browser then refused ("fill requires a string `value` — pass it nested"),
 * which is the RIGHT refusal for a missing value: filling with nothing wipes the field, dispatches a
 * real input event so the framework commits the empty string, and reports ok. But the value was not
 * missing, it was discarded here, so a correct-looking call cost a round trip. Measured driving a
 * real install.
 */
const STEP_STRUCTURE_KEYS: ReadonlySet<string> = new Set([
  'ref',
  'target',
  'action',
  'args',
  'timeout_ms',
  'label',
  ...CONSEQUENCE_KEYS,
  'expect',
]);

/**
 * The action arguments of one step, from either spelling.
 *
 * An explicit `args` wins key by key: it is the form the schema documents, so a caller who wrote it
 * meant it.
 */
export function sequenceStepArgs(step: Record<string, unknown>): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(step)) {
    if (!STEP_STRUCTURE_KEYS.has(key)) {
      flat[key] = value;
    }
  }
  const nested = step['args'];
  if ('string' === typeof nested) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(nested);
    } catch {
      throw new Error(
        `step.args is a string that is not valid JSON — pass an object, not a string. Got: ${nested.slice(0, 120)}`,
      );
    }
    if (null === parsed || 'object' !== typeof parsed || Array.isArray(parsed)) {
      throw new Error(
        `step.args is a JSON string but not an object — pass an object, not ${null === parsed ? 'null' : typeof parsed}. Got: ${nested.slice(0, 120)}`,
      );
    }
    return { ...flat, ...(parsed as Record<string, unknown>) };
  }
  return { ...flat, ...(null !== nested && 'object' === typeof nested ? nested : {}) };
}

/**
 * Why `parsePredicate` refuses this `expect`, as the sentence `reticle_assert` gives.
 *
 * Called only after `PredicateSchema` has refused the value, so the parse throws. The schema stays
 * the test for refusal: `parsePredicate` also refuses a value that the schema accepts, and this
 * check must not refuse more than it did before.
 */
function expectParseIssue(value: unknown): string {
  try {
    parsePredicate(value);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function assertSequenceSteps(steps: readonly unknown[]): void {
  if (0 === steps.length) {
    throw new Error(
      'reticle_act_sequence was given no steps. Pass steps: [{ ref, action, args? }] or [{ target, action, args? }] — nothing was acted on.',
    );
  }
  steps.forEach((raw, i) => {
    const step = 'object' === typeof raw && null !== raw ? (raw as Record<string, unknown>) : {};
    const claimed = CONSEQUENCE_KEYS.find((k) => step[k] !== undefined);
    if (claimed !== undefined) {
      throw new Error(
        `step ${String(i)} carries \`${claimed}\`, which reticle_act_sequence does not read. ` +
          'The key would be dropped and the sequence would report success having checked nothing. ' +
          'Rename it to `expect` — this tool grades that per step, halts there when it does not ' +
          'hold, and returns the un-run tail. Nothing was acted on.',
      );
    }
    /*
     * An `expect` this tool cannot parse is refused, never counted as nothing declared.
     *
     * The handler parses with the same schema and, on failure, recorded the step as having declared
     * nothing. So `expect: { signal: "order:placed" }` — a plausible spelling, and wrong — came back
     * as "all 3 steps declared nothing, so the app was driven but not verified". The agent HAD
     * declared; nothing told it the declaration was discarded, and that sentence invites it to add
     * the very thing it just wrote. Same false green as an unreadable key, through a key this tool
     * does read.
     *
     * The reason is the sentence `reticle_assert` gives for the same predicate: the field that failed
     * and the fields that work. A fixed sentence with generic examples did not say that `css` is not a
     * `query` field, so the caller had to guess again. That sentence also carries the schema's own
     * words, such as the keys it saw when it could not tell the kind.
     */
    if (step['expect'] !== undefined && !PredicateSchema.safeParse(step['expect']).success) {
      throw new Error(
        `step ${String(i)} carries an \`expect\` this tool cannot parse: ` +
          `${expectParseIssue(step['expect'])} ` +
          'Refused rather than dropped, because a step whose declaration was discarded reports ' +
          'as a step that declared nothing. Nothing was acted on.',
      );
    }
    if ('string' === typeof step['args']) {
      sequenceStepArgs(step);
    }
    if ('string' === typeof step['ref'] && step['ref'].length > 0) {
      // The same shape check `resolveActTarget` makes, moved ahead of the first step: left there, a
      // malformed ref in step three is only found after steps one and two have already acted.
      if (!SESSION_REF.test(step['ref'])) {
        throw new Error(
          `step ${String(i)}: ${unissuedRefRefusal(step['ref'])} ` +
            'Nothing was acted on — the whole sequence is refused so a bad step cannot leave the earlier ones half-applied.',
        );
      }
      return;
    }
    if (step['target'] !== undefined) {
      const targetError = targetFieldTypeRefusal(step['target']);
      if (targetError !== undefined) {
        throw new Error(
          `step ${String(i)}: ${targetError.message}. ` +
            'Nothing was acted on — the whole sequence is refused so a bad step cannot leave the earlier ones half-applied.',
        );
      }
      return;
    }
    if (isGlobalPressCall(step)) {
      return;
    }
    throw new Error(
      `step ${String(i)} has no \`ref\` or \`target\`. ` +
        'Sequence steps take `ref` (from reticle_query/reticle_snapshot) or `target` ' +
        '(e.g. { testid } or { label }), the same locator reticle_act accepts. ' +
        'A press of Escape, Tab, an arrow key or a modifier shortcut, or any press with `document: true`, is a document key and needs neither. ' +
        'Nothing was acted on — the whole sequence is refused so a bad step cannot leave the earlier ones half-applied.',
    );
  });
}

/**
 * Throws if this call cannot honestly be driven. Call it after the args are parsed and before the
 * first dispatch — anything that depends on what is actually rendered belongs after the action.
 */
export function preflightAct(actArgs: Record<string, unknown>, until: unknown): void {
  // This path cannot honour a native-input request, and taking the argument and ignoring it told
  // the agent its trusted click had happened. See act-danger.
  assertNativeInputSupported(actArgs);
  const unevaluable = unevaluablePredicateReason(until);
  if (unevaluable !== undefined) {
    throw new Error(unevaluable);
  }
  // A predicate that was already true when it was written answered `no-fault` / `already_true` —
  // verdict-shaped, and carrying no proof of anything the action did. See vacuousPredicateReason.
  const vacuous = vacuousPredicateReason(until);
  if (vacuous !== undefined) {
    throw new Error(vacuous);
  }
}

/**
 * Dispatch a write, or report that its outcome went unobserved.
 *
 * Returns null — never throws — when the transport was displaced by a newer connection claiming the
 * same id. That happens on any full-document navigation the act itself causes: the page unloads,
 * re-announces, and the write in flight is rejected by the handle that just died.
 *
 * The write is deliberately NOT re-sent. Re-asking a READ on the successor is free; re-sending a
 * WRITE is not, because nothing can prove the first one did not reach the page — and a duplicated
 * click on a button that charges a card is a far worse outcome than a verdict of "I could not see".
 * Every other failure propagates unchanged: only a replacement is an observation problem, and
 * treating a timeout or a refusal as one would launder a real failure into a shrug.
 */
export async function dispatchAct<T>(send: () => Promise<T>): Promise<T | null> {
  try {
    return await send();
  } catch (error: unknown) {
    if (error instanceof SessionReplacedError || isDocumentGoneError(error)) {
      return null;
    }
    throw error;
  }
}
