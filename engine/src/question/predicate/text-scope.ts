import type { ElementQuery } from '@reticlehq/core';

import type { EvalResult } from './predicate-eval.js';
import type { PredicateSession } from './predicate-session.js';
import { matchOnce } from './predicate-element.js';

/**
 * The scope of a text check, as a string the page can use: a CSS selector or a ref (#2398).
 *
 * A text predicate's `scope` can be an element query (`{ role, name }`), as `element.query` is. The
 * page takes only a string scope, so the engine asks for that one element first and hands the page
 * its ref. The same function serves the verdict and its baseline, so the two cannot disagree about
 * which element was meant.
 */
export type ResolvedTextScope =
  { resolved: true; scope: string | undefined } | { resolved: false; result: EvalResult };

const ASSERTION = 'text.scope';

/**
 * How many times an object scope is found again when its element was replaced during the check.
 * The scope and the text check are two round trips. A re-render between them detaches the ref, and
 * the page reads the scope as missing. For an absence that read is a pass, so it is a false pass.
 */
const SCOPE_ATTEMPTS = 2;

/** The answer of a text check in a scope: the check's own value, or the scope's refusal. */
export type ScopedTextCheck<T> =
  { resolved: true; value: T } | { resolved: false; result: EvalResult };

/**
 * Resolve the scope, then run `check` inside it. When an object scope went missing between the two
 * round trips (`scopeWentMissing`), find the scope again and check again. When it goes missing each
 * time, the answer is not proved: an absence in a missing scope never passes here.
 */
export async function checkInTextScope<T>(
  session: PredicateSession,
  scope: string | ElementQuery | undefined,
  absent: boolean,
  check: (scope: string | undefined) => Promise<T>,
  scopeWentMissing: (value: T) => boolean,
): Promise<ScopedTextCheck<T>> {
  for (let attempt = 0; attempt < SCOPE_ATTEMPTS; attempt++) {
    const resolved = await resolveTextScope(session, scope, absent);
    if (!resolved.resolved) {
      return resolved;
    }
    const value = await check(resolved.scope);
    if ('object' !== typeof scope || !scopeWentMissing(value)) {
      return { resolved: true, value };
    }
  }
  const subject = 'object' === typeof scope ? describeScope(scope) : String(scope);
  const reason =
    `the scope ${subject} was replaced on the page while the text ` +
    `was checked, ${String(SCOPE_ATTEMPTS)} times. The text in it is not proved. Check again ` +
    'when the page is stable, or use a CSS selector scope';
  return {
    resolved: false,
    result: {
      pass: false,
      failureReason: reason,
      inconclusive: reason,
      observed: 'the scope element was detached each time the text was checked',
      expected: 'the scope element still on the page when the text is checked',
      assertion: ASSERTION,
      evidence: { scopeMissing: true, scopeReplaced: true },
    },
  };
}

/** True when a check reported that its scope was not on the page. */
export function reportsScopeMissing(evidence: unknown): boolean {
  return (
    'object' === typeof evidence &&
    null !== evidence &&
    true === (evidence as { scopeMissing?: unknown }).scopeMissing
  );
}

function describeScope(scope: ElementQuery): string {
  return JSON.stringify(scope);
}

export async function resolveTextScope(
  session: PredicateSession,
  scope: string | ElementQuery | undefined,
  absent: boolean,
): Promise<ResolvedTextScope> {
  if (undefined === scope || 'string' === typeof scope) {
    return { resolved: true, scope };
  }
  const found = await matchOnce(session, scope, undefined);
  const first = found.elements[0];

  if (1 === found.count && 1 === found.elements.length && undefined !== first) {
    return { resolved: true, scope: first.ref };
  }
  if (found.count > 1) {
    const reason =
      `the scope ${describeScope(scope)} matched ${String(found.count)} elements. ` +
      'A scope must name one element. Add a name, or use a ref from reticle_look';
    return {
      resolved: false,
      result: {
        pass: false,
        failureReason: reason,
        inconclusive: reason,
        observed: `${String(found.count)} elements matching the scope`,
        expected: 'one element matching the scope',
        assertion: ASSERTION,
        evidence: { scopeMatches: found.count },
      },
    };
  }
  // No element: the same answer a CSS scope that matches nothing gets. An absence is trivially true
  // of a container that is not there. A presence cannot be proved in it, and must not widen to the page.
  if (absent) {
    return {
      resolved: false,
      result: { pass: true, evidence: { absent: true, scopeMissing: true } },
    };
  }
  return {
    resolved: false,
    result: {
      pass: false,
      failureReason: `the scope ${describeScope(scope)} matched no element — cannot confirm the text is present`,
      observed: 'the requested scope is not on the page (unmounted or no element matched)',
      expected: 'an element matching the scope, with the text inside it',
      assertion: ASSERTION,
      evidence: { scopeMissing: true },
    },
  };
}
