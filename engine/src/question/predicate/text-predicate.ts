/**
 * The text predicate's own pieces: the query it is read through, and its `count` (#2291).
 *
 * Split from `predicate-element.ts` and `predicate.ts` at their line caps. The element evaluator
 * and the wait loop each call in here once, so the rules for counting copies of a text live in one
 * place.
 */
import { PredicateKind, type ElementQuery, type MatchResult } from '@reticlehq/core';
import type { EvalResult, Predicate } from './predicate-eval.js';
import { sdkPredates } from './predicate-eval-kit.js';

/** The first SDK release whose element query accepts `matchCase`; an older page refuses the query. */
export const MATCH_CASE_SINCE = '3.7.0';

/**
 * The first SDK release whose match says when it is the one owner of a split phrase (`splitOwner`).
 * An older page answers the same `count: 1` without saying so, and a text count read on it would
 * pass on a page that shows several copies.
 */
const SPLIT_OWNER_SINCE = '3.10.12';

/**
 * The element query a text predicate is evaluated through — one builder for the verdict and its
 * baseline, so the two cannot disagree about what text was asked for.
 *
 * `matchCase` unless the predicate opts out: a check that matched "Saved Priya" against "Saved
 * priya" could never catch a capitalisation defect. An undefined `contains` must not reach the query
 * as `text: undefined` — that is a locator asking for the empty string.
 */
export function textPredicateQuery(
  predicate: {
    contains?: string | undefined;
    ignoreCase?: boolean | undefined;
    scope?: string | undefined;
    self?: boolean | undefined;
  },
  /** The page SDK's version. A page older than MATCH_CASE_SINCE rejects the field outright. */
  sdkVersion?: string,
): ElementQuery {
  // ponytail: an older page compares case-blind, as the engine did before it sent the field; update the SDK for case-exact checks.
  const matchCase = true !== predicate.ignoreCase && !sdkPredates(sdkVersion, MATCH_CASE_SINCE);
  return {
    ...(undefined === predicate.contains
      ? {}
      : { text: predicate.contains, ...(matchCase ? { matchCase: true } : {}) }),
    ...(undefined === predicate.scope
      ? {}
      : { scope: predicate.scope, ...(true === predicate.self ? { self: true } : {}) }),
  };
}

/**
 * A text `count` that does not hold: how many matched against how many were asked for.
 *
 * Not `decided`, as an over-count is on `net` and `signal` (see `evalExactCount`). Those count a
 * window of events, which only grows. Copies on a page can go away again, after a re-render or a
 * removed duplicate, so a reading of three is not the last word on a check that wants two.
 */
function countMiss(match: MatchResult, want: number, subject: string): EvalResult {
  const copies = (n: number): string => `${String(n)} element(s) matching ${subject}`;
  return {
    pass: false,
    failureReason: `expected exactly ${copies(want)}, saw ${String(match.count)}`,
    observed: copies(match.count),
    expected: `exactly ${copies(want)}`,
    assertion: 'text.count',
    evidence: match.elements,
  };
}

/**
 * The verdict on a text `count` of one or more, or undefined when the count holds (or there is
 * none) and the ordinary presence checks decide.
 *
 * Unknown on a page too old to mark a split phrase, and on a match that is the one owner of one:
 * either way `match.count` is not a number of copies.
 */
export function textCountVerdict(
  count: number | undefined,
  match: MatchResult,
  subject: string,
  sdkVersion: string | undefined,
): EvalResult | undefined {
  if (count === undefined) {
    return undefined;
  }
  if (sdkPredates(sdkVersion, SPLIT_OWNER_SINCE)) {
    const reason =
      `the page's SDK is ${String(sdkVersion)}, and a text count needs ${SPLIT_OWNER_SINCE} or ` +
      'newer: an older page reports one match for a phrase split across child elements, however ' +
      `many copies it shows. Update the page's @reticlehq packages to ${SPLIT_OWNER_SINCE} or newer`;
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  if (true === match.splitOwner) {
    const reason =
      `no element's own text holds ${subject}: the phrase is split across child elements, and the ` +
      `page reports one match for every such copy, so ${String(count)} copies cannot be counted. ` +
      'Count a part of the phrase that sits whole in one element';
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  return match.count === count ? undefined : countMiss(match, count, subject);
}

/** A text `count` of one or more anywhere in the predicate: a number of copies that can go down. */
export function countsPageCopies(predicate: Predicate): boolean {
  if (PredicateKind.ALL_OF === predicate.kind || PredicateKind.ANY_OF === predicate.kind) {
    return predicate.predicates.some(countsPageCopies);
  }
  if (PredicateKind.NOT === predicate.kind) {
    return countsPageCopies(predicate.predicate);
  }
  return PredicateKind.TEXT === predicate.kind && (predicate.count ?? 0) > 0;
}
