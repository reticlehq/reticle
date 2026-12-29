/**
 * What the caller DECLARED before acting — the oracle, read back.
 *
 * `act_and_wait` asks the agent to name the expected consequence BEFORE the action, and that
 * declaration was then thrown away: everything downstream judged the window as if nobody had said
 * what they were expecting. Two measured consequences, one bug:
 *
 *  - An error path can be declared exactly — `{ net, POST, /api/login, status: 500 }` — and the
 *    contradiction hunter still reported `ui-advanced-request-failed`, because a failed request plus
 *    a moved DOM is all it can see. The failure was EXPECTED and said so in the predicate, so a
 *    verdict of "channels disagree" is a statement about a disagreement nobody had.
 *  - A destination whose content was asserted and FOUND was still reported as
 *    `route-rendered-nothing`, a clause the element evidence beside it disproves.
 *
 * Deliberately conservative about what counts as declared. Only what the caller REQUIRED is read:
 * the top level and `allOf` chains. An `anyOf` branch may never have held, and a `not` declares the
 * opposite of a consequence — honouring either would suppress a real finding on the strength of
 * something that never happened. Pure: a predicate in, a description out.
 */

import { PredicateKind, QueryBy, compareSourceClauses, type ElementQuery } from '@reticlehq/core';
import type { Predicate } from './predicate/predicate-eval.js';

/** A failure or cancellation the caller named in advance — matched against the window's real calls. */
export interface DeclaredNetFailure {
  method?: string;
  urlContains?: string;
  status?: number;
  cancelled?: true;
}

/**
 * A net clause that declared repeats on its endpoint, and its method if named. Without `count` it
 * said `repeatable: true`: the endpoint reads, so any number of calls is expected (#1353). With
 * `count` it said `count: N`: up to N calls there are the declared consequence (#2273).
 */
export interface DeclaredRead {
  urlContains: string;
  method?: string;
  count?: number;
}

interface DeclaredExpectations {
  /** Requests the caller declared would fail or be cancelled, so that outcome is expected. */
  netFailures: readonly DeclaredNetFailure[];
  /** The caller required something to be ON SCREEN — an element or text, present rather than absent. */
  rendersContent: boolean;
  /** The caller required the page to be on a route. Read like `rendersContent`: top level and `allOf`. */
  declaresRoute: boolean;
  /**
   * The `urlContains` of every net clause the predicate carries, failure or not.
   *
   * Distinct from `netFailures`, which is about EXPECTED failures. This answers a different
   * question: which traffic did the caller actually mention? A rule that reports on writes the
   * assertion never named is reporting on something else, and must not decide this verdict (#673).
   *
   * A net clause with no `urlContains` names ALL traffic — it asked about the whole channel — which
   * is why an empty-string entry is meaningful and is preserved rather than skipped.
   */
  netUrls: readonly string[];
  /**
   * The net clauses that declared repeats: `repeatable: true` (reads, not writes, #1353) or a
   * `count` (that many calls, #2273). One with no `urlContains` is never here: it would excuse
   * every request.
   */
  repeatableNetUrls: readonly DeclaredRead[];
  /**
   * The `path` of every state clause, and the `name` of every signal clause (#1531).
   *
   * A store change or a signal the caller named is the consequence they expected, so it ties that
   * change to the action. `action-had-no-effect` reads it to tell the click's own effect from
   * background churn in the same window.
   */
  statePaths: readonly string[];
  signalNames: readonly string[];
}

/** The store paths and signals `until` named, which tie their changes to the action (#1531). */
export function namedReactions(declared: DeclaredExpectations): {
  namedStatePaths: readonly string[];
  namedSignals: readonly string[];
} {
  return { namedStatePaths: declared.statePaths, namedSignals: declared.signalNames };
}

/**
 * What a held declaration proves, for the contradiction rules that infer from absence.
 *
 * `held` is the verdict passed AND the consequence was not already true before the action. A
 * consequence that was already true proves nothing about the action. The act path and the assert
 * path both call this, so the two cannot drift apart.
 */
export function provedConsequences(
  declared: DeclaredExpectations,
  held: boolean,
): { renderProved: boolean; routeProved: boolean } {
  return {
    renderProved: held && declared.rendersContent,
    routeProved: held && declared.declaresRoute,
  };
}

/** Below this, a status is a success or a redirect: not a declared failure. */
const FAILURE_STATUS_MIN = 400;

/** Statuses that mean the caller was refused — the proof of an auth/authz denial, not a fault. */
const AUTH_DENIAL_STATUSES = [401, 403] as const;

/** ARIA roles that ARE the error UI — waiting for an alert is how the first report asserted a 401. */
const DENIAL_ROLES = new Set(['alert', 'alertdialog']);

/**
 * Phrases that name a denial rather than a success. Conservative and multi-word where a short
 * token would match a greeting ("invalid date" is not an auth failure).
 */
const DENIAL_TEXT_MARKERS = [
  'access denied',
  'unauthorized',
  'forbidden',
  'invalid key',
  'invalid credentials',
  'incorrect email',
  'incorrect password',
  'not authorized',
  'permission denied',
  'unauthenticated',
  'not allowed',
] as const;

function isDenialPhrase(text: string): boolean {
  const lower = text.toLowerCase();
  return DENIAL_TEXT_MARKERS.some((marker) => lower.includes(marker));
}

function isDenialRole(role: string): boolean {
  return DENIAL_ROLES.has(role.toLowerCase());
}

function isDenialQuery(query: ElementQuery): boolean {
  if (undefined !== query.role && isDenialRole(query.role)) {
    return true;
  }
  if (QueryBy.ROLE === query.by && undefined !== query.value && isDenialRole(query.value)) {
    return true;
  }
  for (const field of [query.name, query.text, query.value, query.label]) {
    if ('string' === typeof field && isDenialPhrase(field)) {
      return true;
    }
  }
  return false;
}

function pushAuthDenialStatuses(into: DeclaredNetFailure[]): void {
  for (const status of AUTH_DENIAL_STATUSES) {
    into.push({ status });
  }
}

export function declaredExpectations(predicate: Predicate | undefined): DeclaredExpectations {
  const netFailures: DeclaredNetFailure[] = [];
  const netUrls: string[] = [];
  const repeatableNetUrls: DeclaredRead[] = [];
  const statePaths: string[] = [];
  const signalNames: string[] = [];
  let rendersContent = false;
  let declaresRoute = false;

  const walk = (p: Predicate): void => {
    switch (p.kind) {
      case PredicateKind.ALL_OF:
        for (const child of p.predicates) {
          walk(child);
        }
        return;
      case PredicateKind.COMPARE:
        for (const child of compareSourceClauses(p)) {
          walk(child);
        }
        return;
      case PredicateKind.NET: {
        netUrls.push(p.urlContains ?? '');
        if (p.urlContains !== undefined && p.urlContains.trim() !== '') {
          if (true === p.repeatable) {
            repeatableNetUrls.push({
              urlContains: p.urlContains,
              ...(p.method === undefined ? {} : { method: p.method }),
            });
          } else if (p.count !== undefined) {
            repeatableNetUrls.push({
              urlContains: p.urlContains,
              count: p.count,
              ...(p.method === undefined ? {} : { method: p.method }),
            });
          }
        }
        const declaredFailure =
          false === p.ok || (p.status !== undefined && p.status >= FAILURE_STATUS_MIN);
        if (true !== p.cancelled && !declaredFailure) {
          return;
        }
        netFailures.push({
          ...(p.method === undefined ? {} : { method: p.method }),
          ...(p.urlContains === undefined ? {} : { urlContains: p.urlContains }),
          ...(p.status === undefined ? {} : { status: p.status }),
          ...(true === p.cancelled ? { cancelled: true } : {}),
        });
        return;
      }
      case PredicateKind.ELEMENT:
        if (true !== p.absent) {
          rendersContent = true;
          if (isDenialQuery(p.query)) {
            pushAuthDenialStatuses(netFailures);
          }
        }
        return;
      case PredicateKind.ROUTE:
        declaresRoute = true;
        return;
      case PredicateKind.STATE:
        statePaths.push(p.path);
        return;
      case PredicateKind.SIGNAL:
        if (p.name !== undefined) {
          signalNames.push(p.name);
        }
        return;
      case PredicateKind.TEXT:
        if (true !== p.absent) {
          rendersContent = true;
          if (p.contains !== undefined && isDenialPhrase(p.contains)) {
            pushAuthDenialStatuses(netFailures);
          }
        }
        return;
      default:
        return;
    }
  };

  if (predicate !== undefined) {
    walk(predicate);
  }
  return {
    netFailures,
    rendersContent,
    declaresRoute,
    netUrls,
    repeatableNetUrls,
    statePaths,
    signalNames,
  };
}

/**
 * Did the caller name a consequence that does not depend on the response body?
 *
 * The unread-body clause exists for the case where the body is the ONLY channel that could have
 * contradicted the screen — a 200 with per-item failures inside, a GraphQL error that is also a
 * 200. A declared string on screen, store path, signal, route, or an element located by role /
 * name / testid that held is a different channel, and grading `unknown` there costs a real
 * verdict (measured: a 201 plus the unique row, unread body, agent went to enable capture instead
 * of finishing the drive).
 *
 * Same conservatism as `declaredExpectations`: only the top level and `allOf`, plus an `anyOf` whose
 * every branch is body-independent. An `anyOf` with a net branch may have held on that branch alone,
 * so it must not skip the unread caveat. An `absent` element is not a consequence the body cannot
 * own.
 */
export function declaresBodyIndependentChannel(predicate: Predicate | undefined): boolean {
  if (predicate === undefined) {
    return false;
  }

  const walk = (p: Predicate): boolean => {
    switch (p.kind) {
      case PredicateKind.ALL_OF:
        return p.predicates.some(walk);
      case PredicateKind.ANY_OF:
        return p.predicates.every(walk);
      case PredicateKind.TEXT:
        return true !== p.absent;
      case PredicateKind.SIGNAL:
      case PredicateKind.STATE:
      case PredicateKind.ROUTE:
        return true;
      // Only through a side the body does not own. Two body fields compared with each other are
      // still body evidence, and another write's unread answer stays unread beside them.
      case PredicateKind.COMPARE:
        return [p.left, p.right].some((side) => PredicateKind.NET !== side.from);
      case PredicateKind.ELEMENT:
        return (
          true !== p.absent &&
          (p.query.value !== undefined ||
            p.query.text !== undefined ||
            p.query.role !== undefined ||
            p.query.name !== undefined ||
            p.query.testid !== undefined)
        );
      default:
        return false;
    }
  };

  return walk(predicate);
}

/**
 * Does a call the window recorded match a failure or cancellation the caller declared?
 * Only a declaration with `cancelled: true` matches a cancellation. It cannot excuse a failure.
 *
 * Every field the caller named must agree — a declaration about `POST /api/login → 500` says nothing
 * about `POST /api/orders`, and treating it as a blanket amnesty for failed requests would remove
 * the check rather than inform it. Fields the caller left out are not constraints.
 */
export function matchesDeclaredFailure(
  call: {
    method: string;
    url: string;
    matchUrl?: string;
    status: number | undefined;
    cancelled: boolean;
  },
  declared: readonly DeclaredNetFailure[],
): boolean {
  return declared.some((d) => {
    if (call.cancelled !== (true === d.cancelled)) {
      return false;
    }
    if (d.method !== undefined && d.method.toUpperCase() !== call.method.toUpperCase()) {
      return false;
    }
    const haystack = call.matchUrl ?? call.url;
    if (d.urlContains !== undefined && !haystack.includes(d.urlContains)) {
      return false;
    }
    if (d.status !== undefined && d.status !== call.status) {
      return false;
    }
    return true;
  });
}

/**
 * Does this clause name this call? Same matching as `matchesDeclaredFailure`: the URL must contain
 * the clause's `urlContains`, and a method the clause named must agree, so a repeatable GET never
 * excuses a POST to the same endpoint (#1353).
 */
function declares(
  r: DeclaredRead,
  call: { method: string; url: string; matchUrl?: string },
): boolean {
  return (
    (call.matchUrl ?? call.url).includes(r.urlContains) &&
    (r.method === undefined || r.method.toUpperCase() === call.method.toUpperCase())
  );
}

/**
 * Was this call declared a read? A clause with `repeatable: true` (no `count`) that names it,
 * matched as in `declares` (#1353).
 */
export function isDeclaredRead(
  call: { method: string; url: string; matchUrl?: string },
  reads: readonly DeclaredRead[] | undefined,
): boolean {
  return (reads ?? []).some((r) => r.count === undefined && declares(r, call));
}

/**
 * How many calls the assertion declared for this call's endpoint with `count`: the largest such
 * count among the clauses that name it, or 0 when none does (#2273).
 */
export function declaredCountFor(
  call: { method: string; url: string; matchUrl?: string },
  reads: readonly DeclaredRead[] | undefined,
): number {
  return (reads ?? []).reduce(
    (most, r) => (r.count !== undefined && declares(r, call) ? Math.max(most, r.count) : most),
    0,
  );
}
