/**
 * Element and text predicates: everything that resolves a locator against the live DOM.
 *
 * Split out of `predicate.ts` when it crossed the file cap. It is a cohesive unit on its own terms —
 * one round-trip protocol (`matchOnce`), the fields the browser locator drops and this side enforces
 * back (`residualQueryChecks`), the absent/present asymmetry, and the near-miss diagnostics that only
 * ever enrich a failure. Nothing else in the predicate layer talks to `ReticleCommand.MATCH`.
 */

import {
  isFadedReason,
  MatchArg,
  QueryBy,
  REDACTED_VALUE,
  ReticleCommand,
  TRANSPORT_LIMITS,
  type ElementDescriptor,
  type ElementQuery,
  ElementState,
  type MatchResult,
} from '@reticlehq/core';
import {
  describeAltOnNonImage,
  describeUnusableElementQuery,
  residualQueryChecks,
  withAltProjected,
  satisfiesResiduals,
  describeResidual,
  type EvalResult,
} from './predicate-eval.js';
// Type-only, so the cycle back to `predicate.ts` is erased at compile time and never exists at
// runtime. `PredicateSession` is the predicate layer's interface to a session and belongs with the
// evaluator that defines it.
import type { PredicateSession } from './predicate-session.js';
import { clipBody, ELEMENT_STATE_ASSERTION, sdkPredates } from './predicate-eval-kit.js';
import { describeTestidMiss } from './testid-near-miss.js';
import { describeCaseMiss, describeSplitTextMiss } from './split-text-miss.js';
import { satisfiesProperty, type Baseline, type PropertyAssertion } from './property.js';
import { describeNameNearMiss } from './name-near-miss.js';

export const ARIA_HIDDEN_NOTE =
  'text is inside an aria-hidden subtree — drawn on screen but excluded from the accessible tree';

export const ARIA_HIDDEN_STATE_NOTE =
  'the element is painted on screen but hidden from assistive technology by aria-hidden="true" — use state: "painted" to assert only that it renders';

/**
 * HTML tag names mapped to the ARIA role that `getRole` gives them. A query like `{ role: "iframe" }`
 * always returns zero results because `iframe` is a tag, not a role. The map names the correct role
 * so the hint can say exactly what to use instead.
 */
export const HTML_TAG_TO_ARIA_ROLE = new Map([
  ['iframe', 'generic'],
  ['div', 'generic'],
  ['span', 'generic'],
  ['video', 'generic'],
  ['audio', 'generic'],
  ['canvas', 'generic'],
  ['embed', 'generic'],
  ['object', 'generic'],
  ['input', 'textbox'],
  ['textarea', 'textbox'],
  ['a', 'link'],
  ['select', 'combobox'],
  ['nav', 'navigation'],
  ['li', 'listitem'],
  ['ul', 'list'],
  ['ol', 'list'],
  ['p', 'paragraph'],
  ['h1', 'heading'],
  ['h2', 'heading'],
  ['h3', 'heading'],
  ['h4', 'heading'],
  ['h5', 'heading'],
  ['h6', 'heading'],
  ['header', 'banner'],
  ['footer', 'contentinfo'],
  ['aside', 'complementary'],
  ['section', 'region'],
]);

/**
 * When the query's role is a raw HTML tag name, name the correct ARIA role to use instead.
 * Context-dependent tags state the condition so the hint is never wrong.
 */
function describeUnreachableRole(role: string | undefined): string | undefined {
  if (role === undefined) {
    return undefined;
  }
  const tag = role.toLowerCase();
  const ariaRole = HTML_TAG_TO_ARIA_ROLE.get(tag);
  if (ariaRole === undefined) {
    return undefined;
  }
  if ('section' === tag) {
    return (
      `'section' is not an ARIA role — ` +
      `a named <section> (with aria-label, aria-labelledby, or title) has role 'region'; ` +
      `an unnamed one has role 'generic'`
    );
  }
  if ('a' === tag) {
    return `'a' is not an ARIA role — <a> elements have role 'link' when they carry an href, otherwise 'generic'`;
  }
  if ('select' === tag) {
    return `'select' is not an ARIA role — <select> elements have role 'combobox', or 'listbox' when the multiple attribute is set`;
  }
  if ('input' === tag) {
    return (
      `'input' is not an ARIA role — <input> role depends on its type attribute: ` +
      `'textbox' for text/email/url/password, 'checkbox', 'radio', 'button', or 'slider' for range`
    );
  }
  if ('generic' === ariaRole) {
    return `'${role}' is not an ARIA role — <${role}> elements have role 'generic'; try { role: 'generic' } with a name or title, or use a testid`;
  }
  return `'${role}' is not an ARIA role — <${role}> elements have role '${ariaRole}'; try { role: '${ariaRole}' }`;
}

/**
 * The caveat for a present-testid list that was cut at its cap, or nothing when it was whole.
 *
 * Phrased as what the list IS — "the first N of M in document order" — rather than as an apology,
 * because the agent's next move depends on knowing the shape: a region absent from a capped list is
 * unexamined, not absent. Empty when nothing was cut, so an ordinary miss keeps the message it had.
 */
function describePresentTestidsCut(shown: number, total: number | undefined): string {
  if (total === undefined || total <= shown) {
    return '';
  }
  return ` (the present-testid list shows the first ${String(shown)} of ${String(total)} in document order — absence from it proves nothing)`;
}

/**
 * How many elements a CSS scope matched, when it matched more than one, or nothing. The search covers
 * all of them, and without the count a miss across a list of items read like a miss in one (#1663).
 */
function describeScopeMatches(scopeMatches: number | undefined): string {
  if (scopeMatches === undefined || scopeMatches <= 1) {
    return '';
  }
  return ` (searched all ${String(scopeMatches)} elements the scope matched)`;
}

/** ` (ref e3)` for a described element, or '' when there is none or it has no ref. */
function describeRef(element: ElementDescriptor | undefined): string {
  return element === undefined || '' === element.ref ? '' : ` (ref ${element.ref})`;
}

/**
 * Why an `absent` check failed. `absent` means removed from the DOM, so an element the app hid but
 * kept mounted still fails it, correctly. But "found 1" beside `visible: false` evidence reads as a
 * stuck UI, so when every match is hidden the reason says so and names `state: "hidden"`, the
 * predicate for "no longer shown" (#1360). Only when every match was described: with a truncated
 * list a visible one may be among the rest, and the hint would then be wrong. And only when the
 * check names no state: with `state: "hidden"` the advice would repeat the check itself, and with any
 * other state it would ask the caller to drop the condition they actually wrote.
 */
function describeAbsentMiss(
  match: MatchResult,
  state: ElementState | undefined,
  subject: string,
): string {
  const found = `expected no element matching ${subject} but found ${String(match.count)}`;
  const allDescribedHidden =
    undefined === state &&
    match.elements.length > 0 &&
    match.elements.length === match.count &&
    match.elements.every((element) => !element.visible);
  if (!allDescribedHidden) {
    return found;
  }
  const which = 1 === match.count ? 'it is' : 'every one is';
  return (
    `${found}, but ${which} hidden — \`absent\` means removed from the DOM; ` +
    `to assert it isn't shown, use \`state: "${ElementState.HIDDEN}"\``
  );
}

/**
 * Why a match under a framework error dialog proves nothing. The element is in the DOM, but a user
 * sees only the dialog, so a `yes` here was a false green (#1768).
 */
function describeCovered(dialog: string): string {
  return (
    `a ${dialog} covers the page, so a user cannot see this match. ` +
    'Read the error in the dialog and fix it, then check again'
  );
}

/**
 * Why a match that a person cannot read proves nothing. The text is in the DOM, but its colour is
 * almost the colour behind it, or it is almost transparent. A `yes` here was a false green (#1797).
 */
function describeUnreadable(why: string): string {
  const reason =
    `the text is on the page, but a user cannot read it (${why}). ` +
    'Fix the colour or the opacity, then check again';
  if (!isFadedReason(why)) {
    return reason;
  }
  return (
    `${reason}. To assert that the text faded away, check that it is absent in ` +
    `\`state: "${ElementState.VISIBLE}"\``
  );
}

/**
 * Why a match is refused before the round-trip (#1990): the page DECLARED its commands and match is
 * not one of them, so sending it could only end in a timeout that reads as a slow page.
 */
function matchNotServedMessage(
  sdkVersion: string | undefined,
  declared: readonly string[],
): string {
  const sdk = sdkVersion === undefined ? 'does not serve' : `is ${sdkVersion} and does not serve`;
  return (
    `this page's SDK ${sdk} 'match': it declared ${String(declared.length)} command(s) when it ` +
    "connected and this is not one of them. Update the page's @reticlehq packages: " +
    '`reticle update` in the app.'
  );
}

export async function matchOnce(
  session: PredicateSession,
  query: ElementQuery,
  state: ElementState | undefined,
  diagnose?: boolean,
  fullText = false,
  /** Ask the page to prove that the ref scope and every match are outside each virtualized list. */
  outsideVirtualized = false,
): Promise<MatchResult> {
  // A page that declared its commands and left match out can never answer (#1990): the session
  // refuses the send, and that refusal used to be read as "zero matches". Refuse before the trip.
  if (session.commands !== undefined && !session.commands.includes(ReticleCommand.MATCH)) {
    throw new Error(matchNotServedMessage(session.sdkVersion, session.commands));
  }
  const res = await session.command(ReticleCommand.MATCH, {
    query,
    state,
    ...(true === diagnose ? { diagnose: true } : {}),
    ...(fullText ? { [MatchArg.FULL_TEXT]: true } : {}),
    ...(outsideVirtualized ? { [MatchArg.OUTSIDE_VIRTUALIZED]: true } : {}),
  });
  // A reply with an error never looked at the page. Read as zero matches, a query the page's schema
  // refused or a matcher that threw became a false `no`. Thrown, the verdict reads it as unknown.
  if (!res.ok) {
    const error = res.error ?? 'no error given';
    // An SDK older than MATCH_CASE_SINCE refuses the whole query for this one key, and a page that
    // reports no version is still sent it. Ask once more without it and check the case here.
    if (true === query.matchCase && error.includes(MATCH_CASE_FIELD)) {
      return matchCaseOnThisSide(session, query, state, diagnose, fullText);
    }
    throw new Error(`the page could not answer 'match': ${error}`);
  }
  // An ok reply with no result said nothing about the page either. Defaulting it to zero matches
  // was the same false `no`.
  if (undefined === res.result || null === res.result) {
    throw new Error(`the page could not answer 'match': the reply carried no result`);
  }
  return res.result as MatchResult;
}

/** The query key an SDK older than MATCH_CASE_SINCE does not know. Its refusal names the key. */
const MATCH_CASE_FIELD = 'matchCase' satisfies keyof ElementQuery;

/**
 * Match without `matchCase`, then keep only the elements whose text holds the exact case.
 *
 * The case is checked on the text the page describes. When that text cannot show the match (a
 * truncated description, or more matches than the page described), the result is not decided: the
 * error makes the verdict unknown, never a false `no`.
 */
async function matchCaseOnThisSide(
  session: PredicateSession,
  query: ElementQuery,
  state: ElementState | undefined,
  diagnose: boolean | undefined,
  fullText: boolean,
): Promise<MatchResult> {
  const caseBlind: ElementQuery = { ...query };
  delete caseBlind.matchCase;
  const match = await matchOnce(session, caseBlind, state, diagnose, fullText);
  const want = query.text;
  if (undefined === want) {
    return match;
  }
  const undecided =
    match.count > match.elements.length ||
    match.elements.some(
      (element) => !(element.text ?? element.name).toLowerCase().includes(want.toLowerCase()),
    );
  if (undecided) {
    throw new Error(
      `the page's SDK cannot match case, and its description of the matches does not show ` +
        `${JSON.stringify(want)}, so the case was not checked. Update the page's @reticlehq packages`,
    );
  }
  const kept = match.elements.filter((element) => satisfiesResiduals(element, [['text', want]]));
  return { ...match, matched: kept.length > 0, count: kept.length, elements: kept };
}

/**
 * Roles that exist to ANNOUNCE something. An empty one is the container, not the message.
 *
 * Every toast and notification library mounts its live region at boot and never removes it, so a
 * bare `{ role: "alert" }` presence check is satisfied on those apps with nothing on screen — it
 * cannot fail, and a predicate that cannot fail is not a check. Restricted to these roles because
 * they are the ones whose whole purpose is content: an unnamed `img`, `separator` or `progressbar`
 * is an ordinary thing to assert the presence of, and is left alone.
 */
const ANNOUNCEMENT_ROLES: ReadonlySet<string> = new Set([
  'alert',
  'alertdialog',
  'status',
  'log',
  'marquee',
  'timer',
]);

/**
 * The matches that actually carry content, for a query that named none of its own.
 *
 * A `name`, `text` or `testid` in the query is already a specific claim and is never second-guessed
 * here — this only fills the gap left by a query that asked for a role and nothing else.
 */
function substantiveMatches(
  query: ElementQuery,
  elements: readonly ElementDescriptor[],
): readonly ElementDescriptor[] {
  const bareRole =
    query.role !== undefined &&
    query.name === undefined &&
    query.text === undefined &&
    query.testid === undefined;
  if (!bareRole || !ANNOUNCEMENT_ROLES.has(query.role ?? '')) {
    return elements;
  }
  // Nothing described, nothing to judge. `elements` is only the described PREFIX of a match — the
  // browser truncates it, and it can be empty while `count` is not. Calling that hollow would turn a
  // truncation into a verdict, so an unjudgeable set keeps the old answer.
  if (0 === elements.length) {
    return elements;
  }
  return elements.filter((e) => e.name.length > 0 || (e.text ?? '').trim().length > 0);
}

/**
 * The first SDK release that can answer each element state added after the vocabulary was first
 * published. A page built before it never finds the name in its state list, so it reports the state
 * as not held, and an `absent` check on it passes whatever the page shows.
 */
const ELEMENT_STATE_SINCE: Readonly<Partial<Record<ElementState, string>>> = {
  // The key is checked against ElementState by the Record type, so a misspelt state cannot compile.
  pressed: '3.4.0',
  receivesPointer: '3.10.0',
  painted: '3.10.0',
};

/** The state, when the page's SDK is older than the first release that answers it. */
function stateTheSdkPredates(
  sdk: string | undefined,
  state: ElementState | undefined,
): { sdk: string; state: ElementState; since: string } | undefined {
  const since = state === undefined ? undefined : ELEMENT_STATE_SINCE[state];
  if (sdk === undefined || state === undefined || since === undefined) {
    return undefined;
  }
  return sdkPredates(sdk, since) ? { sdk, state, since } : undefined;
}

/**
 * Re-run `query` without its state constraint and apply any residual checks on this side (#2298).
 *
 * Shared by both absence spellings so `not(element)` and `absent: true` agree on whether the
 * target control itself is mounted in another state. Drops truncated residual results because a
 * cut prefix cannot prove a residual match.
 *
 * A scoped query also asks the page for the proof that the scope and every match are outside each
 * virtualized list. `outsideVirtualized` is true only when this side asked and the page said yes:
 * an older page does not answer, and an answer that nobody asked for is not used.
 */
async function mountedIgnoringState(
  session: PredicateSession,
  query: ElementQuery,
  residualChecks: readonly [string, string][],
  fullText: boolean,
): Promise<{ elements: ElementDescriptor[]; count: number; outsideVirtualized: boolean }> {
  const asked = query.scope !== undefined;
  const relaxed = await matchOnce(
    session,
    withAltProjected(query, residualChecks),
    undefined,
    false,
    fullText,
    asked,
  );
  const outsideVirtualized = asked && true === relaxed.outsideVirtualized;
  if (0 === residualChecks.length) {
    return { elements: relaxed.elements, count: relaxed.count, outsideVirtualized };
  }
  if (relaxed.count !== relaxed.elements.length) {
    return { elements: [], count: 0, outsideVirtualized: false };
  }
  const kept = relaxed.elements.filter((element) => satisfiesResiduals(element, residualChecks));
  return { elements: kept, count: kept.length, outsideVirtualized };
}

/**
 * A text `count` that does not hold: how many matched against how many were asked for.
 *
 * Not `decided`, as an over-count is on `net` and `signal` (see `evalExactCount`). Those count a
 * window of events, which only grows. Copies on a page can go away again, after a re-render or a
 * removed duplicate, so a reading of three is not the last word on a check that wants two.
 */
function countMiss(
  match: { count: number; elements: unknown[] },
  want: number,
  subject: string,
): EvalResult {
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
 * The first SDK release whose match says when it is the one owner of a split phrase (`splitOwner`).
 * An older page answers the same `count: 1` without saying so, and a text count read on it would
 * pass on a page that shows several copies.
 */
const SPLIT_OWNER_SINCE = '3.10.12';

/** The first SDK release whose element query accepts `matchCase`; an older page refuses the query. */
const MATCH_CASE_SINCE = '3.7.0';

export async function evalElement(
  session: PredicateSession,
  query: ElementQuery,
  state: ElementState | undefined,
  absent: boolean,
  diagnose: boolean,
  /** Describe the matches with their full text, for a caller that will JUDGE it (see `withTextProperty`). */
  fullText = false,
  /** For an absence: only an element whose text satisfies this fails it. See `absentUnlessSatisfied`. */
  unlessText?: PropertyAssertion,
  /** Exactly this many matches (a text `count` of one or more). See `countMiss`. */
  count?: number,
): Promise<EvalResult> {
  const tooOld = stateTheSdkPredates(session.sdkVersion, state);
  if (tooOld !== undefined) {
    const reason =
      `the page's SDK is ${tooOld.sdk}, and the '${tooOld.state}' state needs ${tooOld.since} or ` +
      `newer: an older page cannot see it and would report it as not held. Update the page's ` +
      `@reticlehq packages to ${tooOld.since} or newer`;
    return {
      pass: false,
      failureReason: reason,
      inconclusive: reason,
      observed: `SDK ${tooOld.sdk}`,
      expected: `SDK ${tooOld.since} or newer, which can answer '${tooOld.state}'`,
      assertion: ELEMENT_STATE_ASSERTION,
    };
  }
  if (count !== undefined && sdkPredates(session.sdkVersion, SPLIT_OWNER_SINCE)) {
    const reason =
      `the page's SDK is ${String(session.sdkVersion)}, and a text count needs ${SPLIT_OWNER_SINCE} or ` +
      'newer: an older page reports one match for a phrase split across child elements, however ' +
      `many copies it shows. Update the page's @reticlehq packages to ${SPLIT_OWNER_SINCE} or newer`;
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  // Fields the browser's locator would have DROPPED, enforced back here — see residualQueryChecks.
  // Checked before the round-trip when nothing can enforce them: a predicate that cannot be evaluated
  // must say so rather than resolve to whatever the surviving half of it happened to match.
  const residual = residualQueryChecks(query);
  if (residual.unusable.length > 0) {
    const reason = describeUnusableElementQuery(query, residual.unusable);
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  // A `text` checked on this side is checked against the element's text, which is the 80-character
  // display form unless the full text is asked for: words past the cut read as absent.
  const textOnThisSide = residual.checks.some(([field]) => 'text' === field);
  let match = await matchOnce(
    session,
    withAltProjected(query, residual.checks),
    state,
    diagnose,
    fullText || textOnThisSide,
  );
  const subject = JSON.stringify(query);
  // Full text was asked for to JUDGE it, so a reading that is not the full text is not graded.
  if (fullText && !absent && match.matched) {
    // A page too old to know the argument ignores it and answers with the 80-character display form,
    // which looks exactly like a short text. It cannot say so, which is why the page echoes the ask.
    if (true !== match.fullText) {
      const reason =
        `the page's SDK did not return the whole text of ${subject}, so a property of it was not ` +
        `decided. Update the page's @reticlehq packages`;
      return { pass: false, failureReason: reason, inconclusive: reason };
    }
    // `elements` is only the described prefix, and a text property is judged on all that matched.
    if (match.count > match.elements.length) {
      const reason =
        `${String(match.count)} elements matched ${subject} and only ${String(match.elements.length)} ` +
        `were read in full, so a property of their text was not decided on all of it. Narrow the locator`;
      return { pass: false, failureReason: reason, inconclusive: reason };
    }
  }
  // A residual narrows the SET; `count` is every match while `elements` is only the described prefix,
  // so a locator broad enough to be truncated cannot be narrowed honestly. Say so instead of guessing.
  if (residual.checks.length > 0 && match.count > match.elements.length) {
    const reason = `${String(match.count)} elements matched ${subject} and only ${String(match.elements.length)} were described, so ${residual.checks.map(([f]) => `\`${f}\``).join(', ')} could not be checked against all of them — narrow the locator`;
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  // `alt` is only meaningful on an image, and the role that says so is on the matched descriptor, so
  // this cannot be refused before the round-trip the way an uncheckable field is. It runs AFTER the
  // truncation check: judged on a cut-off prefix, "none of these is an image" would be a guess.
  const altRefusal = describeAltOnNonImage(residual.checks, match.elements);
  if (altRefusal !== undefined) {
    return { pass: false, failureReason: altRefusal, inconclusive: altRefusal };
  }
  const kept = match.elements.filter((element) => satisfiesResiduals(element, residual.checks));
  // The locator found something and the dropped fields disagree with it. Reported separately from a
  // plain miss because the fixes are opposite: the element IS there, its value is not what was claimed.
  if (residual.checks.length > 0 && match.matched && 0 === kept.length && !absent) {
    const wanted = residual.checks.map(([f, want]) => `${f}=${JSON.stringify(want)}`).join(', ');
    return {
      pass: false,
      failureReason: `element matching ${subject} is present but ${wanted} does not hold`,
      observed: match.elements
        .map((element) => residual.checks.map(([f]) => describeResidual(element, f)).join(', '))
        .join('; '),
      expected: `an element matching ${subject} with ${wanted}`,
      assertion: `element.${residual.checks[0]?.[0] ?? 'residual'}`,
      evidence: match.elements,
    };
  }
  if (residual.checks.length > 0) {
    match = { ...match, matched: kept.length > 0, count: kept.length, elements: kept };
  }
  // A given-but-missing scope is handled ASYMMETRICALLY, because "absent" and "present" ask different
  // questions of a scope that no longer exists:
  //  - ABSENT: an element is trivially absent from a container that isn't there. This is also the
  //    everyday "wait for the #overlay/#spinner/#modal to disappear" pattern (scope the wait to the
  //    node being removed) — treating scopeMissing as a hard fail there burned the whole timeout and
  //    flipped a correct green to red. So scopeMissing satisfies an absence check.
  //  - PRESENT: you cannot confirm an element is present inside a scope that resolved to nothing, and
  //    silently widening to the whole page is the original false green. So scopeMissing FAILS presence
  //    (on the wait_for path this just keeps polling until the scope appears).
  if (absent) {
    if (true === match.scopeMissing) {
      return { pass: true, evidence: { absent: true, scopeMissing: true } };
    }
    if (match.matched && unlessText !== undefined) {
      return absentUnlessSatisfied(match, unlessText, subject);
    }
    if (match.matched) {
      return {
        pass: false,
        failureReason: describeAbsentMiss(match, state, subject),
        observed: `${String(match.count)} element(s) matching ${subject}`,
        expected: `no element matching ${subject}`,
        assertion: 'element.absent',
        evidence: match.elements,
      };
    }
    // Check whether the locator matches one mounted element in another state (#2298).
    // The blind-spot rule reads this evidence. The mounted match alone proves nothing about
    // unmounted virtual rows: only the page's `outsideVirtualized` answer does. Only attach a
    // single unambiguous match so large match lists never bloat a passing verdict.
    if (diagnose && state !== undefined) {
      const mounted = await mountedIgnoringState(session, query, residual.checks, textOnThisSide);
      if (1 === mounted.count && 1 === mounted.elements.length) {
        return {
          pass: true,
          evidence: {
            absent: true,
            nearMiss: mounted.elements,
            ...(mounted.outsideVirtualized ? { outsideVirtualized: true } : {}),
          },
        };
      }
    }
    return { pass: true, evidence: { absent: true } };
  }
  if (true === match.scopeMissing) {
    return {
      pass: false,
      failureReason: `scope resolved to no element — cannot confirm ${subject} is present`,
      observed: 'the requested scope is not on the page (unmounted or selector matched nothing)',
      expected: `an element matching ${subject} within an existing scope`,
      assertion: 'element.present',
      evidence: { scopeMissing: true },
    };
  }
  // A count that holds goes on to the presence checks below, so a matched copy that is covered or
  // unreadable is still not a pass.
  if (count !== undefined && true === match.splitOwner) {
    const reason =
      `no element's own text holds ${subject}: the phrase is split across child elements, and the ` +
      `page reports one match for every such copy, so ${String(count)} copies cannot be counted. ` +
      'Count a part of the phrase that sits whole in one element';
    return { pass: false, failureReason: reason, inconclusive: reason };
  }
  if (count !== undefined && match.count !== count) {
    return countMiss(match, count, subject);
  }
  const announced = substantiveMatches(query, match.elements);
  if (match.matched && (announced.length > 0 || 0 === match.elements.length)) {
    if (match.coveredBy !== undefined) {
      const reason = describeCovered(match.coveredBy);
      return {
        pass: false,
        failureReason: reason,
        inconclusive: reason,
        observed: `element matching ${subject} is in the DOM under the ${match.coveredBy}`,
        expected: `an element matching ${subject} that a user can see`,
        assertion: 'element.covered',
        evidence: announced,
      };
    }
    if (match.unreadable !== undefined) {
      const reason = describeUnreadable(match.unreadable);
      return {
        pass: false,
        failureReason: reason,
        inconclusive: reason,
        observed: `element matching ${subject} is in the DOM, and ${match.unreadable}`,
        expected: `an element matching ${subject} that a user can read`,
        assertion: 'element.readable',
        evidence: announced,
      };
    }
    return { pass: true, evidence: announced, matched: match.count };
  }
  // Matched, but every match was a mounted-and-empty live region. Reported as its own failure rather
  // than the plain miss below, because the fixes are opposite: the container IS on the page, so
  // "no element matched" would send the caller looking for a render that already happened.
  if (match.matched) {
    return {
      pass: false,
      failureReason:
        `${String(match.count)} element(s) matched ${subject}, and every one is empty — ` +
        'a live region mounted with no name and no text has announced nothing. Assert the ' +
        'message itself (a `name` or `text` in the query) rather than the container',
      observed: `${String(match.count)} empty '${query.role ?? ''}' region(s) with no name or text`,
      expected: `a '${query.role ?? ''}' carrying a name or rendered text`,
      assertion: 'element.announced',
      evidence: match.elements,
    };
  }

  // The near-miss diagnostic below costs one or two EXTRA MATCH round-trips. It only enriches a FAILED
  // verdict, and a wait loop's interim rechecks read nothing but `pass` — so on the poll path (diagnose
  // false) skip straight to the plain fail. Under an event flood a role+name element wait was firing
  // two live-DOM scans per recheck for a diagnostic no interim eval ever reads; the final timeout eval
  // still runs with diagnose=true and produces the full near-miss.
  if (!diagnose) {
    return {
      pass: false,
      failureReason: `no element matched ${subject}${state === undefined ? '' : ` in state '${state}'`}${describeScopeMatches(match.scopeMatches)}`,
      observed: 'no matching element on the page',
      expected: `an element matching ${subject}${state === undefined ? '' : ` in state '${state}'`}`,
      assertion: 'element.present',
    };
  }

  // Diagnostic near-miss: was it there but in the wrong state, or a similar element present?
  if (state !== undefined) {
    const mounted = await mountedIgnoringState(session, query, residual.checks, textOnThisSide);
    if (mounted.elements.length > 0) {
      const ariaNote = true === match.hint?.ariaHiddenState ? ` — ${ARIA_HIDDEN_STATE_NOTE}` : '';
      return {
        pass: false,
        failureReason: `element matching ${subject} exists${describeRef(mounted.elements[0])} but not in state '${state}'${ariaNote}`,
        observed: `element matching ${subject} is present, states: ${
          mounted.elements[0]?.states.join(', ') ?? 'unknown'
        }${ariaNote}`,
        expected: `element matching ${subject} in state '${state}'`,
        assertion: ELEMENT_STATE_ASSERTION,
        evidence: {
          nearMiss: mounted.elements,
          ...(mounted.count > mounted.elements.length ? { nearMissCount: mounted.count } : {}),
          ...(mounted.outsideVirtualized ? { outsideVirtualized: true } : {}),
        },
      };
    }
    // Nothing matches it in any state: it was removed. The role-only list below named other,
    // unrelated elements of that role (a "Huddle" dialog for a removed "Search" dialog).
    if (ElementState.HIDDEN === state) {
      return {
        pass: false,
        failureReason:
          `nothing matching ${subject} is on the page: it was removed, not hidden. ` +
          'To assert that it is gone, use `absent: true`',
        observed: `no element matching ${subject}, in any state`,
        expected: `an element matching ${subject} in state '${state}'`,
        assertion: 'element.state',
      };
    }
  }
  if (query.role !== undefined && query.name !== undefined) {
    // The diagnosis looks where the check looked. A check scoped to one cell must not list the
    // names in every other cell, which can be unrelated user text (#2282).
    const within = scopeOf(query);
    const roleOnly = await matchOnce(session, { role: query.role, ...within }, state);
    if (roleOnly.matched) {
      return {
        pass: false,
        failureReason: `no '${query.role}' named '${query.name}' (query ${subject}); saw: ${roleOnly.elements
          .map((e) => e.name)
          .filter((n) => n.length > 0)
          .join(', ')}`,
        observed: `${String(roleOnly.count)} '${query.role}' element(s), named: ${roleOnly.elements
          .map((e) => e.name)
          .filter((n) => n.length > 0)
          .join(', ')}`,
        expected: `a '${query.role}' named '${query.name}'`,
        assertion: 'element.role+name',
        evidence: { nearMiss: roleOnly.elements },
      };
    }
    // Nothing on the page has that role at all. The control is often there under ANOTHER role — a
    // contenteditable composer is not a `textbox`, a styled div is not a `button` — and the name is
    // the part the agent got right. Name the controls carrying it, with their real roles, so the
    // retry targets what exists instead of guessing again. A diagnosis only: `pass` stays false.
    const byName = await nearestByName(session, query.name, state, within);
    if (byName.length > 0) {
      const seen = byName.map(
        (e) =>
          `${'' === e.role ? 'no role' : e.role} "${'' === e.name ? (e.text ?? '') : e.name}" (${e.ref})`,
      );
      return {
        pass: false,
        failureReason: `no '${query.role}' named '${query.name}' (query ${subject}); that name is on: ${seen.join(', ')}`,
        observed: `no element has role '${query.role}'; elements named '${query.name}': ${seen.join(', ')}`,
        expected: `a '${query.role}' named '${query.name}'`,
        assertion: 'element.role+name',
        evidence: { nearestByName: byName },
      };
    }
  }
  // The testid near-miss: name what IS here, so a typo is one step from fixed rather than a dead
  // end. reticle_query has always done this; the predicate path had no equivalent. See
  // testid-near-miss.ts.
  const present = match.hint?.presentTestids ?? [];
  const alsoHere =
    query.testid === undefined ? undefined : describeTestidMiss(query.testid, present);
  // A text miss where the string is on the page but split across children reads exactly like an
  // element that never rendered. Naming the container is the difference between a retry and a bug
  // report against working code. See split-text-miss.ts.
  const splitText = describeSplitTextMiss(match.hint?.splitText, query.text);
  // Same asymmetry one field over: an exact role+name miss reads like an element that never
  // rendered, while the identical failure through reticle_query lists the labels that role really
  // has. The browser computed them on its way to reporting zero. See name-near-miss.ts.
  // Scoped by role in both spellings, as `query.ts` resolves it: `{ by: 'role', value, name }` carries
  // the role in `value`, and without this the sentence said "the page has" for a list the browser had
  // already limited to that role.
  const nearMissRole = QueryBy.ROLE === query.by ? query.value : query.role;
  const nearMiss = describeNameNearMiss(match.hint?.nameNearMiss, query.name, nearMissRole);
  const caseMiss = describeCaseMiss(match.hint?.caseMiss);
  const ariaNote = true === match.hint?.ariaHiddenMatch ? ARIA_HIDDEN_NOTE : undefined;
  const ariaStateNote = true === match.hint?.ariaHiddenState ? ARIA_HIDDEN_STATE_NOTE : undefined;
  const unreachableRole = describeUnreachableRole(nearMissRole);
  const clause =
    caseMiss ??
    splitText ??
    nearMiss ??
    ariaNote ??
    ariaStateNote ??
    unreachableRole ??
    (alsoHere === undefined || '' === alsoHere ? undefined : alsoHere);
  const suffix = clause === undefined ? '' : ` — ${clause}`;
  // The evidence list is capped in document order, so a region low on the page is exactly what it
  // drops. Handed back with no marker it reads as the whole page, and the field report this came
  // from read a missing detail panel as proof the panel never rendered. Say the cut happened (#793).
  const total = match.hint?.presentTestidsTotal;
  const cut = describePresentTestidsCut(present.length, total);
  return {
    pass: false,
    // The page shows the text in another case. Still a failure — see EvalResult.caseOnlyMiss.
    ...(caseMiss === undefined
      ? {}
      : {
          caseOnlyMiss: true,
          wouldHold: `the same check with ignoreCase: true (the page shows "${match.hint?.caseMiss ?? ''}")`,
        }),
    failureReason: `no element matched ${subject}${state === undefined ? '' : ` in state '${state}'`}${describeScopeMatches(match.scopeMatches)}${suffix}${cut}`,
    observed: `no matching element on the page${suffix}`,
    expected: `an element matching ${subject}${state === undefined ? '' : ` in state '${state}'`}`,
    assertion: 'element.present',
    // `splitText` rides on the evidence because it is a POSITIVE observation: the browser found the
    // string in the rendered page. `annotateThrottledMiss` reads it so a miss on a backgrounded tab
    // is not blamed on a render that demonstrably happened.
    ...(present.length > 0 || splitText !== undefined || caseMiss !== undefined
      ? {
          evidence: {
            ...(present.length > 0 ? { presentTestids: present } : {}),
            ...(total === undefined || 0 === present.length ? {} : { presentTestidsTotal: total }),
            ...(splitText === undefined ? {} : { splitText: match.hint?.splitText }),
            // Positive too: the page rendered the text, in another case.
            ...(caseMiss === undefined ? {} : { caseMiss: match.hint?.caseMiss }),
          },
        }
      : {}),
  };
}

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
function absentUnlessSatisfied(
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

/** The scope of a query, and `self` with it, to carry into a follow-up query. Empty when unscoped. */
function scopeOf(query: ElementQuery): Pick<ElementQuery, 'scope' | 'self'> {
  if (query.scope === undefined) {
    return {};
  }
  return { scope: query.scope, ...(true === query.self ? { self: true } : {}) };
}

/** How many same-name controls a role miss names. */
const MAX_BY_NAME = 3;

/**
 * Elements carrying an accessible name, whatever their role: by label (aria-label, <label>), then by
 * placeholder. The first locator that finds any wins; at most MAX_BY_NAME are named.
 */
async function nearestByName(
  session: PredicateSession,
  name: string,
  state: ElementState | undefined,
  within: Pick<ElementQuery, 'scope' | 'self'>,
): Promise<ElementDescriptor[]> {
  for (const query of [
    { label: name, ...within },
    { placeholder: name, ...within },
  ]) {
    // A diagnosis only. A realm that has no such field (the computer realm has no placeholders)
    // refuses the query; that must not take the verdict with it, so the next locator is tried.
    const found = await matchOnce(session, query, state).catch(() => undefined);
    if (true === found?.matched) {
      return found.elements.slice(0, MAX_BY_NAME);
    }
  }
  return [];
}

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
