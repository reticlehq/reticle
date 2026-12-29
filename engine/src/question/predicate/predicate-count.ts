/**
 * An element check with a `count`: "exactly two Delete buttons", or a range of them. It counts the
 * elements a person can see, unless the check names another state, so a hidden template row is not a
 * button that is left.
 */
import { ElementState, type ElementCount, type ElementQuery } from '@reticlehq/core';

import { evalElement, matchOnce } from './predicate-element.js';
import type { EvalResult } from './predicate-eval-kit.js';
import type { PredicateSession } from './predicate-session.js';

export const ELEMENT_COUNT_ASSERTION = 'element.count';

/** The state a count reads when the check names none. */
export const COUNTED_STATE = ElementState.VISIBLE;

/** The facts a count check adds to its evidence, for the rule that asks if unseen matches matter. */
export const CountFact = {
  /** The check failed because too few matched, so matches that were not seen could change it. */
  FEWER_THAN_ASKED: 'fewerThanAsked',
  /** The page proved that the scope and every match are outside each virtualized list. */
  OUTSIDE_VIRTUALIZED: 'outsideVirtualized',
} as const;
type CountFact = (typeof CountFact)[keyof typeof CountFact];

/** The smallest and largest number a count accepts. No `max` means no upper end. */
export function countBounds(count: ElementCount): { min: number; max?: number } {
  if ('number' === typeof count) {
    return { min: count, max: count };
  }
  return { ...count, min: count.min ?? 0 };
}

/**
 * Does this count hold when nothing matches? `count: 0` and "at most 3" both do, so both are true on
 * a page that has not rendered yet, and both can only fail by matching something.
 */
export function countAllowsNone(count: ElementCount | undefined): boolean {
  return count !== undefined && 0 === countBounds(count).min;
}

/** The words that core's `countWords` puts in the sentence of the check. A test holds them equal. */
function describeBounds({ min, max }: { min: number; max?: number }): string {
  if (max === undefined) {
    return `at least ${String(min)}`;
  }
  if (min === max) {
    return `exactly ${String(min)}`;
  }
  return 0 === min ? `at most ${String(max)}` : `${String(min)} to ${String(max)}`;
}

/** `found` as a record, so that a fact about the count can stand beside the matched elements. */
function withFacts(found: unknown, facts: Partial<Record<CountFact, true>>): unknown {
  if (0 === Object.keys(facts).length) {
    return found;
  }
  if (Array.isArray(found)) {
    return { elements: found as unknown[], ...facts };
  }
  return 'object' === typeof found ? { ...found, ...facts } : facts;
}

/** Ask the page for its proof. Only a scoped check can have one, and an older page gives none. */
async function provedOutside(
  session: PredicateSession,
  query: ElementQuery,
  state: ElementState,
): Promise<boolean> {
  if (query.scope === undefined) {
    return false;
  }
  return true === (await matchOnce(session, query, state, false, false, true)).outsideVirtualized;
}

export async function evalElementCount(
  session: PredicateSession,
  query: ElementQuery,
  state: ElementState | undefined,
  absent: boolean,
  count: ElementCount,
  diagnose: boolean,
): Promise<EvalResult> {
  const subject = JSON.stringify(query);
  if (absent) {
    const reason =
      `the check gives both \`count\` and \`absent\` for ${subject}. Give \`count: 0\` for none, ` +
      'or `absent: true` without a count';
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  const seen = state ?? COUNTED_STATE;
  const bounds = countBounds(count);
  if (0 === bounds.max) {
    return evalElement(session, query, seen, true, diagnose);
  }
  const found = await evalElement(session, query, seen, false, diagnose);
  if (undefined !== found.inconclusive || true === found.observationLost) {
    return found;
  }
  const matched = found.pass ? (found.matched ?? 0) : 0;
  const tooFew = matched < bounds.min;
  const tooMany = bounds.max !== undefined && matched > bounds.max;
  // More matches than were seen could change every answer but these two.
  const final = tooMany || (!tooFew && bounds.max === undefined);
  // The extra trip only serves the final verdict, so a wait does not make it on each recheck.
  const outside = diagnose && !final && (await provedOutside(session, query, seen));
  const evidence = withFacts(found.evidence, {
    ...(tooFew ? { [CountFact.FEWER_THAN_ASKED]: true } : {}),
    ...(outside ? { [CountFact.OUTSIDE_VIRTUALIZED]: true } : {}),
  });
  if (!tooFew && !tooMany) {
    return { pass: true, evidence, matched };
  }
  const wanted = describeBounds(bounds);
  return {
    pass: false,
    failureReason: `${String(matched)} element(s) in state '${seen}' matched ${subject}, not ${wanted}`,
    observed: `${String(matched)} element(s) matching ${subject} in state '${seen}'`,
    expected: `${wanted} element(s) matching ${subject} in state '${seen}'`,
    assertion: ELEMENT_COUNT_ASSERTION,
    evidence,
  };
}
