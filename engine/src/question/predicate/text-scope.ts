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
