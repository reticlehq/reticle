import { REDACTED_VALUE, TRANSPORT_LIMITS } from '@reticlehq/core';
import type { EvalResult } from './predicate-eval.js';
import { clipBody } from './predicate-eval-kit.js';
import { satisfiesProperty, type Baseline, type PropertyAssertion } from './property.js';

/**
 * Narrow a passing text match with a PROPERTY of the text it found.
 *
 * Sits here rather than in the evaluator because the descriptors it reads are this module's own
 * output shape, and because it must run only over a match that already held: a property asserted
 * against the text of an element that is not there is a statement about nothing.
 *
 * Several matches are JOINED before the property runs. `scope` + `self` reads one subtree and is
 * the shape this is for; a locator broad enough to return several is asking about the text they
 * make together, and testing only the first would pass on a page where the rest is the failure.
 */
/** The text an element descriptor reported, or ''. Never `String(unknown)` — see `show` in property.ts. */
function textOf(element: unknown): string {
  if ('object' !== typeof element || null === element) {
    return '';
  }
  const value = (element as { text?: unknown }).text;
  return 'string' === typeof value ? value : '';
}

/** The text of every element a passing match described, joined — what a reader sees there. */
export function joinedText(evidence: unknown): string {
  const described = Array.isArray(evidence) ? evidence : [];
  return described.map(textOf).join(' ').trim();
}

/**
 * A match re-bounded to the text an agent is shown.
 *
 * The property was judged on the full text; the verdict that carries the match back is output,
 * and judging more must not make it bigger.
 */
function shownBounded(element: unknown): unknown {
  if ('object' !== typeof element || null === element) {
    return element;
  }
  const max = TRANSPORT_LIMITS.MAX_DESCRIBED_TEXT;
  const text = textOf(element);
  return text.length > max ? { ...element, text: `${text.slice(0, max)}…` } : element;
}

/**
 * An absence check that carries a property: "no element whose text satisfies it".
 *
 * The recorder writes "no 'bookmark 02'" as text containing 'bookmark' that matches /bookmark \d+/.
 * Read as a plain absence, any other 'bookmark' on the page ("Add bookmark") failed it, and the
 * property was then judged on an empty text. Only a match whose text satisfies the property fails
 * it. A match that was not described, or not read in full, could be the one, so it is undecided.
 */
export function absentUnlessSatisfied(
  match: { count: number; elements: unknown[] },
  assertion: PropertyAssertion,
  subject: string,
): EvalResult {
  const hits = match.elements.filter((el) => satisfiesProperty(textOf(el), assertion).ok);
  if (0 < hits.length) {
    return {
      pass: false,
      failureReason: `expected no element matching ${subject} to satisfy ${assertion.property}, but found ${String(hits.length)}`,
      observed: `${String(hits.length)} element(s) matching ${subject} satisfy ${assertion.property}`,
      expected: `no element matching ${subject} that satisfies ${assertion.property}`,
      assertion: 'element.absent',
      evidence: hits.map(shownBounded),
    };
  }
  if (match.count > match.elements.length || match.elements.some(wasCutAtFullBound)) {
    const reason =
      `${String(match.count)} element(s) match ${subject} and not all of their text was read, so ` +
      `whether one satisfies ${assertion.property} was not decided. Scope the predicate to a smaller element`;
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  return { pass: true, evidence: { absent: true, unsatisfiedMatches: match.count } };
}

/**
 * Whether a described text was cut at the full-text bound. A cut text is that many characters and
 * an ellipsis, so only a cut one is ever longer than the bound.
 */
function wasCutAtFullBound(element: unknown): boolean {
  return textOf(element).length > TRANSPORT_LIMITS.MAX_FULL_TEXT;
}

/**
 * The whole text of a passing match read in full (see `evalElement`'s `fullText`), or the result that
 * says it was cut short.
 *
 * Whatever judges the text on a reading that stopped short could pass or fail on the part not read,
 * so it is not judged: the same refusal a truncated state value gets. `undecided` names what was
 * left undecided, so the caller's own question is the one the message answers.
 */
export function wholeTextOf(
  evidence: unknown,
  subject: string,
  undecided: string,
): { text: string } | { result: EvalResult } {
  const matched = Array.isArray(evidence) ? evidence : [];
  if (matched.some(wasCutAtFullBound)) {
    const reason =
      `the text of ${subject} is longer than the ${String(TRANSPORT_LIMITS.MAX_FULL_TEXT)} characters ` +
      `Reticle reads to judge it, so ${undecided} was not decided on all of it. ` +
      `Scope the predicate to a smaller element`;
    return { result: { pass: false, failureReason: reason, inconclusive: reason } };
  }
  return { text: joinedText(matched) };
}

/**
 * Whether a match's text was hidden from Reticle (#2277). The page sent the redaction marker, or it
 * sent no text for an element that has an accessible name. An element with no name and no text is
 * empty, so a property over its text is judged.
 */
function textWasHidden(element: unknown): boolean {
  const text = textOf(element);
  if (REDACTED_VALUE === text) {
    return true;
  }
  const name = (element as { name?: unknown } | null)?.name;
  return '' === text.trim() && 'string' === typeof name && '' !== name.trim();
}

/** No `text` field at all: a computer or terminal realm, whose words are the name. Nothing was redacted. */
function hasNoTextField(element: unknown): boolean {
  return 'object' === typeof element && null !== element && !('text' in element);
}

export function withTextProperty(
  base: EvalResult,
  assertion: PropertyAssertion,
  subject: string,
  baseline?: Baseline,
): EvalResult {
  if (!base.pass) {
    return base;
  }
  const matched = Array.isArray(base.evidence) ? base.evidence : [];
  const whole = wholeTextOf(matched, subject, assertion.property);
  if ('result' in whole) {
    return whole.result;
  }
  const { text } = whole;
  const described = matched.map(shownBounded);
  // Text that was never read decides nothing, either way: the redaction marker itself satisfies
  // `contains "RED"` or `nonEmpty`, which was a false yes. Body checks answer the same way.
  if (matched.some(textWasHidden)) {
    if (matched.every(hasNoTextField)) {
      const reason =
        `this realm gives ${subject} a name and no text of its own, so ` +
        `${assertion.property} was not decided. Use \`contains\` with the words you expect: it matches the name`;
      return { pass: false, failureReason: reason, inconclusive: reason, evidence: described };
    }
    const reason =
      `the text of ${subject} was redacted or hidden before Reticle read it, so ` +
      `${assertion.property} was not decided. Check a field the app does not redact`;
    return { pass: false, failureReason: reason, inconclusive: reason, evidence: described };
  }
  const result = satisfiesProperty(text, assertion, baseline);
  // Nothing was compared — a relative property with no before-reading. See the twin in `evalState`.
  if (true === result.unevaluated) {
    return { pass: false, failureReason: result.because, inconclusive: result.because };
  }
  if (result.ok) {
    return { pass: true, evidence: { ...{ matched: described }, satisfied: result.because } };
  }
  return {
    pass: false,
    failureReason: `text of ${subject} ${result.because}`,
    observed: `text of ${subject} = ${JSON.stringify(clipBody(text))}`,
    expected: `text of ${subject} to satisfy ${assertion.property}`,
    assertion: `text.${assertion.property}`,
    evidence: described,
  };
}
