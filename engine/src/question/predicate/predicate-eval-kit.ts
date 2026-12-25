import {
  PredicateKind,
  REDACTED_VALUE,
  asNumber,
  asString,
  selectPath,
  type ElementState,
} from '@reticlehq/core';
import type { Predicate } from './predicate-schema.js';

/** Assertion tag `evalElement` returns when the target is mounted in another state. */
export const ELEMENT_STATE_ASSERTION = 'element.state';

/**
 * What an evaluation ANSWERS, and the small comparisons every oracle answers it with.
 *
 * A leaf. `predicate-console.ts` and `predicate-request-body.ts` are called BY `predicate-eval.ts`
 * and both had to import back out of it — the result type to declare their own signatures, and four
 * comparison helpers to do the comparing. Nothing here reads an event or decides a verdict; it is
 * the vocabulary those decisions are written in, which is why it can sit underneath all of them.
 */

export interface EvalResult {
  pass: boolean;
  /**
   * For a TIME-based failure: how long until this predicate could first become true, if nothing else
   * changes. Purely a scheduling hint for `waitForPredicate` — it replaces a blind poll tick with one
   * timed to the moment that matters, and never decides anything. Absent when the wait is on an
   * external event (a request in flight settles when the server answers, not on a clock).
   */
  retryAfterMs?: number;
  /**
   * Set when the assertion could not be EVALUATED — the call was under-specified or there was
   * nothing instrumented to read — rather than evaluated and found false. Carries the sentence that
   * names what is missing.
   *
   * `pass` stays false because nothing was proven, but a false that nobody could have made true is
   * not a defect in the user's app, and reporting it as one puts agent mistakes into the bug count.
   */
  inconclusive?: string;
  /**
   * No later event in this window can change this answer, so waiting out the rest of the budget
   * buys nothing.
   *
   * Set ONLY where that is provable, which is rarer than it looks. "The toast never appeared" is not
   * decided — it is only knowable when the budget ends, and ending early there would manufacture the
   * false negative the budget exists to prevent. Exact cardinality IS decided once exceeded, because
   * a window only accumulates matches and a count cannot come back down.
   *
   * A scheduling fact, never a verdict: `pass` already says what the answer is, and this only says
   * that it is final.
   */
  decided?: boolean;
  evidence?: unknown;
  /** How many elements an element check matched, where it passed. A `count` check reads it. */
  matched?: number;
  failureReason?: string;
  /**
   * The wait ended because the TAB went away, not because the app did anything observable.
   *
   * A sibling of `inconclusive` and for the same reason: `pass` is false because nothing was
   * proven, but nobody could have made it true, so grading it as a defect in the user's app is a
   * false claim. Without this the verdict rule saw only `pass: false` and answered
   * `assertion_failed` — "the declared consequence did not hold" — naming the component the agent
   * had just clicked. See VerifiedReason.OBSERVATION_LOST.
   */
  observationLost?: boolean;
  /**
   * The exact message of a page read that threw, when that throw is why this result is
   * inconclusive.
   *
   * A composite reads each clause on its own, so a clause that throws no longer rejects the whole
   * composite (#1656). This field keeps what the rejection used to say. The wait ends on it, as it
   * ended on the rejection, and the pre-check before an action throws it again. Absent when a
   * clause failed or passed, because then the composite has an answer.
   */
  readError?: string;
  /**
   * The failure, structured — what was seen, what was required, and which oracle judged it.
   *
   * `failureReason` says the same thing in prose, and prose is the WRONG shape for this: measured on
   * three seeded bugs, an agent handed observed/expected/assertion alongside the source pointer used
   * fewer tool calls than one handed the pointer alone, and the repair literature has structured
   * feedback beating rich natural-language feedback by 10.5pp. The prose stays for humans reading a
   * log; these three fields are for the agent.
   *
   * Optional because they are populated per oracle, not globally — see the note in predicate.ts on
   * which classes carry them today.
   */
  observed?: string;
  expected?: string;
  assertion?: string;
  /**
   * The text IS on the page, in another case. `pass` stays false — a capitalisation defect is a
   * defect — and `wouldHold` names the check that would have held, so the retry is one decision
   * (does case matter here?) rather than a hunt.
   */
  caseOnlyMiss?: boolean;
  wouldHold?: string;
}

/** The start of the `inconclusive` sentence for a read that threw. See `unansweredRead`. */
const PAGE_DID_NOT_ANSWER = 'the page did not answer: ';

/**
 * A read that threw never looked at the app: the page did not answer, or went away. That is "could
 * not tell", not "looked and it was false", so it is inconclusive, which the verdict rule turns into
 * unknown. As a plain false it was graded assertion_failed: a command timeout on a live, throttled
 * tab came back verified:no against a page that was never read.
 */
export function unansweredRead(error: unknown): EvalResult {
  const reason = error instanceof Error ? error.message : String(error);
  return {
    pass: false,
    failureReason: reason,
    inconclusive: `${PAGE_DID_NOT_ANSWER}${reason}`,
    readError: reason,
  };
}

/**
 * The result without `readError`, for a caller that shows it to an agent.
 *
 * `readError` is for the wait and the pre-check only. The tool schemas do not declare it, and the
 * same message is already in `failureReason` and `inconclusive`.
 */
export function withoutReadError(result: EvalResult): EvalResult {
  const { readError: _readError, ...answer } = result;
  return answer;
}

/** Core's `asString` and `asNumber`, under the names the oracles here read them by. */
export { asString as str, asNumber as num };

/**
 * Match one value against a pattern. Supports `*` (present), strict equality, and operators:
 * `{$gte,$lte,$gt,$lt}` (numbers), `{$contains}` (array membership or substring), `{$length}`.
 */
export function matchValue(got: unknown, want: unknown): boolean {
  if ('*' === want) return got !== undefined;
  // An object is an OPERATOR container only if it actually carries a `$`-prefixed operator. An empty
  // `{}` (or an object with no `$` key) used to enter this branch, iterate zero recognized operators,
  // and `return true` — so `equals: {}` / `dataMatches: {status: {}}` was a green assertion that
  // passed against ANYTHING, undefined included: the exact false green the oracle exists to catch.
  // Without an operator it is a literal to compare, and falls through to strict equality below.
  const ops =
    'object' === typeof want && want !== null && !Array.isArray(want)
      ? Object.entries(want as Record<string, unknown>)
      : undefined;
  if (ops !== undefined && ops.some(([op]) => op.startsWith('$'))) {
    for (const [op, val] of ops) {
      const n = 'number' === typeof got ? got : NaN;
      switch (op) {
        case '$gte':
          if (!(n >= (val as number))) return false;
          break;
        case '$lte':
          if (!(n <= (val as number))) return false;
          break;
        case '$gt':
          if (!(n > (val as number))) return false;
          break;
        case '$lt':
          if (!(n < (val as number))) return false;
          break;
        case '$contains':
          if (Array.isArray(got)) {
            if (!got.includes(val)) return false;
          } else if ('string' === typeof got) {
            if (!got.includes(String(val))) return false;
          } else {
            return false;
          }
          break;
        case '$length':
          if (!((Array.isArray(got) || 'string' === typeof got) && got.length === val)) {
            return false;
          }
          break;
        default:
          return false;
      }
    }
    return true;
  }
  return structurallyEqual(got, want);
}

/**
 * Detects the #1117 pattern: an MCP client stringified a primitive before sending it, so
 * `false` arrived as `"false"`, `42` as `"42"`, `null` as `"null"`. The store holds the real
 * type and the comparison is a type mismatch, not a value mismatch — inconclusive, not `no`.
 */
export function isStringifiedPrimitiveMismatch(got: unknown, want: unknown): boolean {
  if ('string' !== typeof want) return false;
  if ('boolean' === typeof got || 'number' === typeof got || null === got) {
    return String(got) === want;
  }
  return false;
}

/**
 * The inconclusive result for a stringified-primitive mismatch on a state `equals` check.
 * Shared by both `evalStateNamed` and `evalState` so the reason and evidence shape stay in one
 * place.
 */
export function stringifiedPrimitiveResult(
  storeName: string,
  path: string,
  got: unknown,
  want: unknown,
  capDepth: (v: unknown, d: number) => unknown,
): {
  pass: false;
  failureReason: string;
  inconclusive: string;
  assertion: string;
  evidence: Record<string, unknown>;
} {
  const gotType = null === got ? 'null' : typeof got;
  const reason =
    `state '${path}' is ${JSON.stringify(got)} (${gotType}), ` +
    `but the expected value ${JSON.stringify(want)} is a string that looks like its stringified form — ` +
    `use the ${gotType} literal ${JSON.stringify(got)} instead`;
  return {
    pass: false,
    failureReason: reason,
    inconclusive: reason,
    assertion: 'state.equals',
    evidence: { store: storeName, path, value: capDepth(got, 1) },
  };
}

/**
 * Value equality for the leaf comparison, because `===` could never match a literal.
 *
 * The expected side of a predicate is parsed out of the agent's JSON, so it is a fresh object every
 * time — reference equality made `equals: ["a", "b"]` false against a store holding exactly
 * `["a", "b"]`, and there was no value of the app's state that could have made it true. The mirror of
 * a false green: an assertion nobody could satisfy, on the commonest thing there is to assert about.
 *
 * Deliberately strict about shape. An array is not an object, an extra key is a difference, and order
 * is part of a list's value — `equals` means equals; `dataMatches` is the field-by-field one.
 */
function structurallyEqual(got: unknown, want: unknown): boolean {
  if (got === want) return true;
  if (null === got || null === want) return false;
  if ('object' !== typeof got || 'object' !== typeof want) return false;
  if (Array.isArray(got) !== Array.isArray(want)) return false;
  if (Array.isArray(got) && Array.isArray(want)) {
    return got.length === want.length && got.every((v, i) => structurallyEqual(v, want[i]));
  }
  const a = got as Record<string, unknown>;
  const b = want as Record<string, unknown>;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => k in b && structurallyEqual(a[k], b[k]));
}

/** One pattern key read out of a payload: its value, or where the walk stopped. */
export interface FieldReading {
  found: boolean;
  value: unknown;
  /** On a miss, the keys that were there at the deepest level reached. */
  availableKeys?: string[];
}

/** A JSON object or a JSON array. Both can be walked by a field path. */
export type JsonFields = Record<string, unknown> | unknown[];

/** An own field. An array is read through `selectPath`, so `length` and canonical indices both work. */
function ownField(actual: JsonFields, key: string): unknown {
  if (Array.isArray(actual)) {
    return selectPath(actual, key).value;
  }
  return actual[key];
}

/**
 * Read one pattern key out of a payload.
 *
 * A key the payload holds AS WRITTEN wins, so a literal `"a.b"` key keeps meaning what it always
 * meant. Otherwise a dotted key, or a bracket index (`items[0]`), is a path in the grammar
 * `state.path` already speaks — own keys and canonical array indices, via `selectPath` — because
 * most APIs wrap their answer (`{ data: { status } }`) and a top-level-only match left
 * `bodyContains` as the only reach for a nested field, the substring a key name has already fooled
 * once.
 */
export function readField(actual: JsonFields, key: string): FieldReading {
  if (Object.hasOwn(actual, key)) return { found: true, value: ownField(actual, key) };
  if (!key.includes('.') && !key.includes('['))
    return { found: false, value: undefined, availableKeys: Object.keys(actual) };
  const selection = selectPath(actual, key);
  return selection.found
    ? { found: true, value: selection.value }
    : {
        found: false,
        value: undefined,
        ...(selection.availableKeys === undefined
          ? {}
          : { availableKeys: selection.availableKeys }),
      };
}

/**
 * JSON pattern match: each key in `pattern` must match (see matchValue).
 *
 * A key is a field name or a dotted path to one (see readField). A nested literal OBJECT is still
 * compared whole, as `equals` is: loosening that would quietly turn every existing exact assertion
 * into a partial one, and the dotted path is the field-by-field form.
 */
export function dataMatches(actual: JsonFields, pattern: Record<string, unknown>): boolean {
  for (const [key, want] of Object.entries(pattern)) {
    if (!matchValue(readField(actual, key).value, want)) return false;
  }
  return true;
}

/**
 * The first pattern key that did not hold, said the way an agent can act on: what the field held,
 * or that it was missing and which keys were there instead.
 *
 * A whole-object comparison that failed only because the payload carries MORE keys gets told the
 * dotted path that would have matched the one field, because that is the mistake it almost always is.
 */
export function describeFieldMiss(
  actual: JsonFields,
  pattern: Record<string, unknown>,
): string | undefined {
  for (const [key, want] of Object.entries(pattern)) {
    const reading = readField(actual, key);
    if (matchValue(reading.value, want)) continue;
    if (!reading.found) {
      const keys = reading.availableKeys ?? [];
      return `${JSON.stringify(key)} is missing${0 === keys.length ? '' : ` (keys there: ${keys.join(', ')})`}`;
    }
    const held = `${JSON.stringify(key)} is ${JSON.stringify(reading.value)}`;
    const firstNested = nestedLiteralKey(want);
    return firstNested === undefined
      ? held
      : `${held} — a nested object is compared WHOLE; to match one field, key it by its path: ${JSON.stringify(`${key}.${firstNested}`)}`;
  }
  return undefined;
}

/** The first key of a nested literal object pattern, or undefined for anything else. */
function nestedLiteralKey(want: unknown): string | undefined {
  if ('object' !== typeof want || null === want || Array.isArray(want)) return undefined;
  const keys = Object.keys(want);
  if (keys.some((k) => k.startsWith('$'))) return undefined;
  return keys[0];
}

/** The same, over a captured body — undefined when the body is not a JSON object. */
export function describeBodyFieldMiss(
  body: string,
  pattern: Record<string, unknown>,
): string | undefined {
  const actual = parseJsonObject(body);
  return actual === undefined ? undefined : describeFieldMiss(actual, pattern);
}

export function parseJsonObject(body: string): JsonFields | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (null === payload || 'object' !== typeof payload) return undefined;
  if (Array.isArray(payload)) {
    return payload as unknown[];
  }
  return payload as Record<string, unknown>;
}

/**
 * Did redaction hide this key, at it or at any parent on its path?
 *
 * A parent redacted wholesale (`{ secrets: "[REDACTED]" }`) makes every field under it unreadable,
 * and reporting that as "missing" would blame the server for the observer's own redaction.
 */
export function redactedOnPath(actual: JsonFields, key: string): boolean {
  if (Object.hasOwn(actual, key)) return REDACTED_VALUE === ownField(actual, key);
  // Every parent ends right before a `.` or a `[`, or at the end of the key.
  for (let i = 1; i <= key.length; i += 1) {
    if (i < key.length && '.' !== key[i] && '[' !== key[i]) {
      continue;
    }
    const prefix = selectPath(actual, key.slice(0, i));
    if (!prefix.found) return false;
    if (REDACTED_VALUE === prefix.value) return true;
  }
  return false;
}

/**
 * What a field-level clause over a captured body came to.
 *
 * Three outcomes, not two: a key the SDK redacted before recording cannot be judged at all, and
 * grading that a mismatch blames the application for the observer's own redaction.
 */
export type BodyFieldVerdict = 'match' | 'mismatch' | { redacted: string };

/**
 * JSON field match over a captured body, for either half of the exchange.
 *
 * One function because both halves ask the identical question, and the request side already had
 * this exact sequence written out — parse, reject a non-object, check the wanted keys for
 * `[REDACTED]`, then `dataMatches`.
 *
 * A body that is not a JSON object counts as a mismatch rather than an error: guessing at form
 * encoding here would answer a different question than the one asked, and the substring clauses
 * exist for those bodies.
 */
export function matchJsonBody(body: string, pattern: Record<string, unknown>): BodyFieldVerdict {
  const actual = parseJsonObject(body);
  if (actual === undefined) return 'mismatch';
  const redacted = Object.keys(pattern).find((key) => redactedOnPath(actual, key));
  if (redacted !== undefined) return { redacted };
  return dataMatches(actual, pattern) ? 'match' : 'mismatch';
}

/**
 * How much of a response body a failure may quote. Enough to see the value that differed on the
 * bodies this field is used against (a JSON answer), and not a whole payload in every verdict.
 */
const MAX_BODY_IN_FAILURE = 200;

/** Enough of a body to see what differed, without paying for a whole payload in the verdict. */
export function clipBody(body: string): string {
  return body.length <= MAX_BODY_IN_FAILURE ? body : `${body.slice(0, MAX_BODY_IN_FAILURE)}…`;
}

/**
 * The filter as APPLIED, every field of it.
 *
 * The count failure used to print `{method, urlContains, status}` while `ok` and `bodyContains` were
 * applied too, so the caller was shown a predicate it had not written and told nothing matched it.
 * A printed filter that is narrower than the real one is worse than none: it is believed.
 */
export function describeNetFilter(
  p: Extract<Predicate, { kind: typeof PredicateKind.NET }>,
): string {
  const { kind: _kind, count: _count, since: _since, ...filter } = p;
  return JSON.stringify(filter);
}

/** Leading `major.minor.patch` as numbers; a pre-release of a version counts as that version. */
function versionParts(version: string): [number, number, number] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return null === m ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Whether the page's SDK is older than `since`. An unknown or unreadable version is not. */
export function sdkPredates(sdk: string | undefined, since: string): boolean {
  const have = sdk === undefined ? undefined : versionParts(sdk);
  const need = versionParts(since);
  if (have === undefined || need === undefined) {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    if (have[i] !== need[i]) {
      return (have[i] ?? 0) < (need[i] ?? 0);
    }
  }
  return false;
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
  selected: '4.4.0',
  current: '4.4.0',
};

/** The state, when the page's SDK is older than the first release that answers it. */
export function stateTheSdkPredates(
  sdk: string | undefined,
  state: ElementState | undefined,
): { sdk: string; state: ElementState; since: string } | undefined {
  const since = state === undefined ? undefined : ELEMENT_STATE_SINCE[state];
  if (sdk === undefined || state === undefined || since === undefined) {
    return undefined;
  }
  return sdkPredates(sdk, since) ? { sdk, state, since } : undefined;
}
