/**
 * An element check with a `count`: "exactly two Delete buttons". It counts the elements a person can
 * see, unless the check names another state, so a hidden template row is not a button that is left.
 */
import { ElementState, type ElementQuery } from '@reticlehq/core';

import { evalElement } from './predicate-element.js';
import type { EvalResult } from './predicate-eval-kit.js';
import type { PredicateSession } from './predicate-session.js';

export const ELEMENT_COUNT_ASSERTION = 'element.count';

export async function evalElementCount(
  session: PredicateSession,
  query: ElementQuery,
  state: ElementState | undefined,
  absent: boolean,
  count: number,
  diagnose: boolean,
): Promise<EvalResult> {
  const subject = JSON.stringify(query);
  if (absent) {
    const reason =
      `the check gives both \`count\` and \`absent\` for ${subject}. Give \`count: 0\` for none, ` +
      'or `absent: true` without a count';
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  const seen = state ?? ElementState.VISIBLE;
  if (0 === count) {
    return evalElement(session, query, seen, true, diagnose);
  }
  const found = await evalElement(session, query, seen, false, diagnose);
  if (undefined !== found.inconclusive || true === found.observationLost) {
    return found;
  }
  const matched = found.pass ? (found.matched ?? 0) : 0;
  if (found.pass && matched === count) {
    return found;
  }
  return {
    pass: false,
    failureReason: `${String(matched)} element(s) in state '${seen}' matched ${subject}, not ${String(count)}`,
    observed: `${String(matched)} element(s) matching ${subject} in state '${seen}'`,
    expected: `exactly ${String(count)} element(s) matching ${subject} in state '${seen}'`,
    assertion: ELEMENT_COUNT_ASSERTION,
    evidence: found.evidence,
  };
}
