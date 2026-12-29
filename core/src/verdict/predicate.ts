/**
 * The predicate: what a caller can declare, as a shape that crosses the wire.
 *
 * This is the CONTRACT half of the predicate language, and it is here for the reason everything
 * else in this package is: a message that crosses browser ↔ bridge ↔ agent is defined in core, and
 * a predicate is now one. `FlowStep.expect` is a `Predicate`, which means a saved flow file carries
 * one, which means core has to be able to parse what it reads off disk.
 *
 * It was in `@reticlehq/engine` and it was already half here: `PredicateKind` has always lived in
 * `verdict/consequence.ts`, so the engine's schema imported its own vocabulary back from its parent.
 * This finishes that migration rather than starting one.
 *
 * WHAT DID NOT COME WITH IT, and the line is deliberate. Evaluation stays in the engine:
 * `satisfiesProperty`, the residual-query checks, the grammar and nested-key introspection. Core is
 * the contract, not the reasoning. A reader looking for "what may I write" is in the right file; a
 * reader looking for "what does it decide" is one package out.
 */
import * as z from 'zod';
import { ElementQuerySchema, type ElementQuery } from '@/wire/types.js';
import { ElementState } from '@/wire/constants/constants.js';
import {
  CompareAs,
  CompareSourceSchema,
  sameCompareSource,
  type CompareSource,
} from './compare-source.js';
import { PredicateKind, SettledChannel } from '@/verdict/consequence.js';
import { propertyAssertionSchema, type PropertyAssertion } from './property-assertion.js';

export type Predicate =
  | {
      kind: typeof PredicateKind.ELEMENT;
      query: ElementQuery;
      state?: ElementState;
      absent?: boolean;
      /**
       * The element's whole box is inside the viewport and inside every clipping ancestor
       * (#1539). `state: "inViewport"` only asks that SOME of the box shows; a control half
       * off the bottom of the screen satisfies it, which is the responsive-layout complaint
       * this field exists to answer.
       */
      fullyInViewport?: boolean;
      /**
       * The element's text is cut off by the nearest clipping box: its own, or the nearest
       * ancestor's for inline content, which has no clipping box of its own. Content beyond the
       * client box under `overflow: hidden | clip`, or `text-overflow: ellipsis` in effect (#1539).
       */
      textClipped?: boolean;
      /**
       * Another element, as a query, whose box this element's box must intersect (#1539).
       * Assert the negative with the `not` combinator around the whole predicate.
       */
      overlaps?: ElementQuery;
      /** How many elements a person can see match (or in `state`). Zero means none. */
      count?: number;
    }
  | {
      kind: typeof PredicateKind.TEXT;
      contains?: string;
      visible?: boolean;
      absent?: boolean;
      /**
       * Restrict the match to a subtree, as a CSS selector or a ref — the same field, and the same
       * meaning, as `scope` on an element query.
       *
       * Without it the match is page-wide, and a word that appears both in a background tab label
       * and in the dialog that just opened satisfies the predicate BEFORE the action runs, so
       * `act_and_wait` reports `already_true` for an action that did exactly the right thing.
       */
      scope?: string;
      /** Match the scope root itself and check its combined subtree text. Requires `scope`. */
      self?: boolean;
      /**
       * Assert a PROPERTY of the rendered text rather than its exact bytes.
       *
       * The same reasoning `state` carries, applied where the user actually reads the value: an
       * app whose output IS a model's output is different on every run and correct on every one of
       * them, so `contains` is the one assertion it cannot satisfy twice. Both may be supplied and
       * then both must hold — `satisfies` narrows, it never excuses.
       */
      satisfies?: PropertyAssertion;
      /** Match `contains` regardless of case. Off by default: a check compares case exactly. */
      ignoreCase?: boolean;
    }
  | {
      kind: typeof PredicateKind.NET;
      method?: string;
      urlContains?: string;
      status?: number;
      /** Did the call succeed? The honest field for IPC, which has no status code. */
      ok?: boolean;
      since?: number;
      count?: number;
      /** A substring the RESPONSE body must contain — what the server answered, not what was sent. */
      bodyContains?: string;
      /** JSON field match over the RESPONSE body: this FIELD holds this value (#987). A key may be a dotted path. */
      bodyMatches?: Record<string, unknown>;
      /** A substring the REQUEST body must contain — what the UI sent, not what came back. */
      requestBodyContains?: string;
      /** JSON field match over the REQUEST body, in the style of `signal.dataMatches`. */
      requestBodyMatches?: Record<string, unknown>;
      /** Repeats of this call are expected (a read over POST), so they are not a double submit. */
      repeatable?: boolean;
    }
  | { kind: typeof PredicateKind.ROUTE; pathname?: string; contains?: string; since?: number }
  | {
      kind: typeof PredicateKind.CONSOLE;
      level?: string;
      /**
       * A substring the captured message must contain. With `absent: true` this flips the meaning
       * from "no console entries at all" to "THIS message did not appear" — the assertion people
       * actually write regression checks for (deprecation warnings, no-op handler notices).
       */
      contains?: string;
      absent?: boolean;
      since?: number;
    }
  | {
      kind: typeof PredicateKind.ANIMATION;
      name?: string;
      /** Target element as a Reticle ref (`e12`) or a CSS selector resolved against the live page. */
      target?: string;
      completed?: boolean;
      since?: number;
    }
  | {
      kind: typeof PredicateKind.SIGNAL;
      name?: string;
      dataMatches?: Record<string, unknown>;
      /**
       * Exact number of matching signals in the window — the same cardinality assertion `net`
       * carries, on the channel the app itself speaks. Omit for presence (≥1).
       */
      count?: number;
      since?: number;
    }
  | {
      kind: typeof PredicateKind.STATE;
      store?: string;
      path: string;
      equals?: unknown;
      satisfies?: PropertyAssertion;
    }
  | { kind: typeof PredicateKind.SETTLED; quietMs?: number; channel?: SettledChannel }
  | {
      kind: typeof PredicateKind.COMPARE;
      left: CompareSource;
      right: CompareSource;
      /** `value` (default): strict equality. `number`: one number read from each side. */
      as?: CompareAs;
      /** How far apart two numbers may be and still agree. Only with `as: "number"`. */
      tolerance?: number;
    }
  | { kind: typeof PredicateKind.ALL_OF; predicates: Predicate[] }
  | { kind: typeof PredicateKind.ANY_OF; predicates: Predicate[] }
  | { kind: typeof PredicateKind.NOT; predicate: Predicate };

/**
 * Spellings an agent plausibly reaches for, mapped to the real field.
 *
 * `route` spells its field `pathname` while `state`, in the same union, spells its `path`. Every one
 * of these was silently DROPPED before, and because these kinds have all-optional fields, dropping
 * the only key supplied left a predicate that asserts nothing and passes on anything.
 */
const PREDICATE_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // `text`/`value`/`query` on a `text` predicate: the kind is called "text", so `text:` is the first
  // thing anyone writes for it, `value` follows from the element query's own `value` field, and
  // `query` from `element`'s nested locator, the spelling agents reach for after `reticle_query`.
  // All were hard rejections, and a rejected predicate produces NO verdict at all — the drive ends
  // with nothing rather than with a failure, which is the worst outcome of the three.
  [PredicateKind.TEXT]: { text: 'contains', value: 'contains', query: 'contains' },
  // `urlContains`/`url` reported from the field: an agent that had just written
  // `net { urlContains }` applied the same word to `route`, which spells it `contains`, and got
  // `unrecognized_keys` with no list of what would have worked. The parallel it assumed is a fair
  // one — route's `contains` matches the WHOLE route (path + query + fragment), so "the URL
  // contains this" is precisely what it does — and asserting a redirect after login is the single
  // most common thing an agent reaches for here.
  // `pathContains` is the spelling agents reach for after writing `pathname`; it means what
  // `urlContains` already means here (the route contains this), so it is the same unambiguous lift.
  [PredicateKind.ROUTE]: {
    path: 'pathname',
    urlContains: 'contains',
    url: 'contains',
    pathContains: 'contains',
  },
  // `pathContains` on `net`: the request's URL contains it — `urlContains`, which matches the path
  // the agent meant plus anything else in the URL, exactly as the route alias above does.
  [PredicateKind.NET]: {
    url: 'urlContains',
    responseBodyMatches: 'bodyMatches',
    pathContains: 'urlContains',
  },
  // `textContains` on a `console` predicate: the reporter who hit the missing matcher reached for
  // it first, by analogy with `net { urlContains }` — and that parallel is exactly right, since
  // both mean "this entry must contain this substring". Accepted as an alias for `contains`.
  [PredicateKind.CONSOLE]: { textContains: 'contains' },
  [PredicateKind.SIGNAL]: { data: 'dataMatches' },
  // `of` on a composite: it reads naturally, several assertion libraries spell it that way, and it has
  // no other meaning here. Observed twice in one drive on a real app, and each rejection cost a round
  // trip AND produced no verdict — a composite is what an agent reaches for precisely when it has two
  // things to prove at once, so failing it is expensive at the worst moment.
  // The kind's own name as the key (`{ allOf: [...] }`) is the shorthand `inferKind` reads.
  [PredicateKind.ALL_OF]: { of: 'predicates', allOf: 'predicates' },
  [PredicateKind.ANY_OF]: { of: 'predicates', anyOf: 'predicates' },
  // `of` on `not` for the same reason it is accepted on the composites above — an agent that learned
  // the spelling one line earlier applies it to the third composite, and `not` was the one that
  // rejected it. The refusal did name `predicate`, but naming a field still costs the round trip
  // that produced no verdict, and the guess is unambiguous: `not` has exactly one child.
  [PredicateKind.NOT]: { of: 'predicate', not: 'predicate' },
};

/**
 * The word half the assertion world spells `kind`.
 *
 * A discriminated union rejects `{ type: "text", ... }` with "Invalid discriminator value" on a field
 * the caller never wrote, so the reply reads as being about `kind` — which is absent — and never
 * says the word `type`. Observed on a live drive as the first rung of a ladder: one field name
 * learned per rejected call, each costing a verdict. No predicate kind declares a `type` field, so
 * lifting it is unambiguous, and an explicit `kind` still wins.
 */
const KIND_SPELLING = 'type';

/**
 * Element-query fields an agent writes FLAT on an `element` predicate instead of nested under
 * `query`. `reticle_query` takes exactly these at the top level, so an agent that has just located
 * something writes the same words again when it asserts on it — and got `query: Required` plus an
 * `unknown field` list for its trouble. Lifting them is unambiguous: they have no other meaning on
 * this kind.
 *
 * Derived from the schema rather than listed beside it. The hand-written list this replaces had
 * already fallen four fields behind `ElementQuerySchema` — `scope`, `self`, `attrs` and `source` —
 * so a flat `scope` was refused as an unknown key on the predicate while `reticle_look` accepts it
 * at the top level, and the agent that had just scoped a search wrote the word it had been taught.
 * A list beside a schema is a list that drifts; a list read FROM the schema cannot.
 */
export const ELEMENT_QUERY_FIELDS: readonly (keyof ElementQuery)[] = Object.keys(
  ElementQuerySchema.shape,
) as (keyof ElementQuery)[];

/**
 * Other words for a kind. An agent wrote `{ kind: "url" }` to check where the page went,
 * and spent calls to find `route`. `url` has no other meaning as a kind.
 */
const KIND_ALIASES: Readonly<Record<string, string>> = { url: PredicateKind.ROUTE };

/** `type` read as the discriminator when — and only when — `kind` is absent. */
function renameKindSpelling(obj: Record<string, unknown>): Record<string, unknown> {
  const aliased = 'string' === typeof obj['kind'] ? KIND_ALIASES[obj['kind']] : undefined;
  if (aliased !== undefined) {
    return { ...obj, kind: aliased };
  }
  if (obj['kind'] !== undefined || 'string' !== typeof obj[KIND_SPELLING]) return obj;
  const out: Record<string, unknown> = { ...obj, kind: obj[KIND_SPELLING] };
  delete out[KIND_SPELLING];
  return out;
}

/**
 * Keys that are also the name of a kind. `{ text: "Saved" }` and `{ allOf: [...] }` are what agents
 * write when they leave out `kind`. The key names the kind, and the alias table maps it to a field.
 */
const KIND_NAMED_KEYS: Readonly<Record<string, string>> = {
  text: PredicateKind.TEXT,
  allOf: PredicateKind.ALL_OF,
  anyOf: PredicateKind.ANY_OF,
  not: PredicateKind.NOT,
};

/** Each kind and every key it takes: its fields, its aliases and, for `element`, flat query fields. */
let keysByKind: ReadonlyMap<string, ReadonlySet<string>> | undefined;
function keysOfEachKind(): ReadonlyMap<string, ReadonlySet<string>> {
  if (keysByKind !== undefined) {
    return keysByKind;
  }
  const out = new Map<string, ReadonlySet<string>>();
  for (const option of predicateUnion().options) {
    const shape = (option as unknown as { shape: Record<string, unknown> }).shape;
    const kind = String((shape['kind'] as z.ZodLiteral<string>).value);
    const flat: readonly string[] = PredicateKind.ELEMENT === kind ? ELEMENT_QUERY_FIELDS : [];
    out.set(
      kind,
      new Set([
        ...Object.keys(shape).filter((key) => 'kind' !== key),
        ...Object.keys(PREDICATE_ALIASES[kind] ?? {}),
        ...flat,
      ]),
    );
  }
  keysByKind = out;
  return out;
}

const writtenKeys = (obj: Record<string, unknown>): string[] =>
  Object.keys(obj).filter((key) => obj[key] !== undefined);

/**
 * The kind of a predicate written with no `kind`, when its keys fit exactly one kind.
 *
 * A key that names a kind (`text`, `allOf`, `anyOf`, `not`) selects that kind, if the kind takes
 * every other key too. Otherwise the kind is the only one that takes every key. Keys that fit two
 * kinds (`name` is on `signal` and `animation`) or none give no kind, and the schema refuses them.
 * This only supplies `kind`: the predicate that results is the one the explicit form gives.
 */
function inferKind(obj: Record<string, unknown>): string | undefined {
  const keys = writtenKeys(obj);
  if (0 === keys.length) {
    return undefined;
  }
  const kinds = keysOfEachKind();
  const takesAll = (kind: string): boolean => {
    const accepted = kinds.get(kind);
    return accepted !== undefined && keys.every((key) => accepted.has(key));
  };
  const named = keys.flatMap((key) => {
    const kind = KIND_NAMED_KEYS[key];
    return kind === undefined ? [] : [kind];
  });
  if (1 < named.length) {
    return undefined;
  }
  const [byName] = named;
  if (byName !== undefined) {
    return takesAll(byName) ? byName : undefined;
  }
  const fits = [...kinds.keys()].filter(takesAll);
  return 1 === fits.length ? fits[0] : undefined;
}

/** The kind inferred for a predicate written with neither `kind` nor `type`, if any. */
function kindToInfer(given: Record<string, unknown>): string | undefined {
  const renamed = renameKindSpelling(given);
  return renamed['kind'] === undefined ? inferKind(renamed) : undefined;
}

/** `type` renamed to `kind`, then the kind inferred from the keys when neither was written. */
function withKind(given: Record<string, unknown>): Record<string, unknown> {
  const renamed = renameKindSpelling(given);
  const kind = kindToInfer(given);
  return kind === undefined ? renamed : { ...renamed, kind };
}

/**
 * Forms agents send for a predicate that have exactly one reading. See predicate-lenient.test.ts
 * for where each was seen. A form with two readings is refused and names both. Nothing here makes
 * a check weaker: each form becomes the predicate its explicit spelling gives.
 */
interface ShorthandRead {
  /** The predicate to parse: the input itself when no form applied. */
  value: unknown;
  /** What was read, for `predicateAliasesUsed`. */
  note?: string;
  /** Why the form was refused. Set only when the form has two readings or none. */
  refusal?: string;
}

/** The kind written as `absent`. `absent` is a field of `element`, `text` and `console`. */
const ABSENT_FIELD = 'absent';

/**
 * Bare strings that can also be another kind's value. Each one is refused, with both readings.
 * A text check on `/dashboard` fails on a page that does not show that text, so a guess here
 * gives a false "no" and blames the app.
 */
const BARE_STRING_OTHER_READINGS: readonly {
  test: RegExp;
  example: (quoted: string) => string;
}[] = [
  { test: /:\/\//, example: (quoted) => `{ kind: "route", contains: ${quoted} }` },
  { test: /^\//, example: (quoted) => `{ kind: "route", pathname: ${quoted} }` },
  {
    test: /^[#.[]/,
    example: (quoted) => `{ kind: "element", query: { scope: ${quoted}, self: true } }`,
  },
  { test: /^[\w-]+:[\w:.-]+$/, example: (quoted) => `{ kind: "signal", name: ${quoted} }` },
];

/**
 * Words that make a bare string read as a description of the outcome ("the receipt appears"), not
 * as text on the page. Read as text, a description fails on every page and blames the app, so it
 * is refused. A refusal costs one call. A false "no" sends the agent to fix code that works.
 */
const DESCRIPTION_WORDS =
  /\b(should|must|appears?|shown|shows|displays|displayed|navigates|redirects|succeeds|expect(ed)?)\b/i;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** `"Saved"`: text that must be visible. Visible, so that a hidden copy does not pass. */
function readBareString(written: string): ShorthandRead {
  const quoted = JSON.stringify(written);
  if (0 === written.trim().length) {
    return {
      value: written,
      refusal:
        'an empty string names no check: empty text is on every page. Write the text the page ' +
        'must show: { kind: "text", contains: "Saved", visible: true }',
    };
  }
  if (DESCRIPTION_WORDS.test(written)) {
    return {
      value: written,
      refusal:
        `the string ${quoted} reads as a description of the outcome, so it was not checked as ` +
        'text. Write the exact text the page shows: { kind: "text", contains: "Saved" }, or ' +
        'the consequence by its kind (signal, net, route, state)',
    };
  }
  const other = BARE_STRING_OTHER_READINGS.find((reading) => reading.test.test(written));
  if (other !== undefined) {
    return {
      value: written,
      refusal:
        `the string ${quoted} has two readings, so it was not guessed. Write the one you mean: ` +
        `${other.example(quoted)} or { kind: "text", contains: ${quoted} }`,
    };
  }
  return {
    value: { kind: PredicateKind.TEXT, contains: written, visible: true },
    note: `${quoted} → { kind: "text", contains: ${quoted}, visible: true }`,
  };
}

/**
 * Fields of `{ text: { ... } }` that mean the same in both places that form is read: here, and in
 * the `text` part of a version 1 flow `expect` (`flowExpectToPredicate`). `absent` is not one of
 * them: that format adds a settle gate to it, so `absent` has two readings and is refused.
 */
const TEXT_WRAPPER_FIELDS: ReadonlySet<string> = new Set(['contains', 'scope', 'visible']);

/** `{ text: { contains } }`: the form agents send after reading a grammar keyed by kind. */
function readTextWrapper(obj: Record<string, unknown>): ShorthandRead | undefined {
  const keys = writtenKeys(obj);
  const inner = obj[PredicateKind.TEXT];
  if (1 !== keys.length || !isPlainRecord(inner)) {
    return undefined;
  }
  const fields = writtenKeys(inner);
  if (!fields.includes('contains') || !fields.every((field) => TEXT_WRAPPER_FIELDS.has(field))) {
    return undefined;
  }
  return {
    value: { ...inner, kind: PredicateKind.TEXT },
    note: '{ text: { ... } } → { kind: "text", ... }',
  };
}

/** `{ kind: "absent", text: "Error" }`: the absence of the one kind the other keys name. */
function readAbsentKind(obj: Record<string, unknown>): ShorthandRead | undefined {
  if (ABSENT_FIELD !== obj['kind'] || false === obj[ABSENT_FIELD]) {
    return undefined;
  }
  const rest: Record<string, unknown> = { ...obj };
  delete rest['kind'];
  delete rest[ABSENT_FIELD];
  const kind = inferKind(rest);
  if (kind === undefined || true !== keysOfEachKind().get(kind)?.has(ABSENT_FIELD)) {
    return undefined;
  }
  return {
    value: { ...rest, kind, [ABSENT_FIELD]: true },
    note: `kind: "${ABSENT_FIELD}" → kind: "${kind}", ${ABSENT_FIELD}: true`,
  };
}

/**
 * `"{\"kind\":\"text\",...}"`: the predicate object sent as a JSON string (#1117). Read as page
 * text, it is on no page, so a check that held answered `no`. A JSON object is read as that object.
 * Any other string that starts with `{` is refused: it has no reading as text on a page.
 */
function readJsonString(written: string): ShorthandRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(written);
  } catch {
    parsed = undefined;
  }
  if (!isPlainRecord(parsed)) {
    return {
      value: written,
      refusal:
        'this string starts with { but is not a JSON object, so it was not read as text. Send the ' +
        'predicate as an object: { kind: "text", contains: "Saved" }',
    };
  }
  const inner = readShorthand(parsed);
  const note = 'a JSON string → the object it holds';
  return { ...inner, note: inner.note === undefined ? note : `${note}; ${inner.note}` };
}

/** The one place a lenient form is read. The parse and the report both call it. */
function readShorthand(input: unknown): ShorthandRead {
  if ('string' === typeof input) {
    return input.trimStart().startsWith('{') ? readJsonString(input) : readBareString(input);
  }
  if (!isPlainRecord(input)) {
    return { value: input };
  }
  const renamed = renameKindSpelling(input);
  return readTextWrapper(renamed) ?? readAbsentKind(renamed) ?? { value: input };
}

/** Why a predicate with no `kind` was refused: the keys it had, and the kinds there are. */
function noKindRefusal(obj: Record<string, unknown>): string {
  const keys = writtenKeys(obj).map((key) => `\`${key}\``);
  return (
    `this predicate has no \`kind\`, and its keys (${keys.length > 0 ? keys.join(', ') : 'none'}) ` +
    `do not fit exactly one kind. Add \`kind\`: one of ${[...keysOfEachKind().keys()].join(', ')}`
  );
}

/**
 * Which aliases a predicate as WRITTEN would have renamed, as `kind.from → to` (and `type → kind`).
 *
 * The parse itself is silent on purpose — it is a preprocess step — so this reads the same table
 * to tell the caller its spelling was normalised: a forgiving parse that never says so teaches a
 * spelling that only works here. Walks `allOf`/`anyOf`/`not` the way the schema does. Unknown
 * fields are never guessed at: they are not in the table, so they are never reported here, and the
 * schema still refuses them.
 */
export function predicateAliasesUsed(input: unknown, depth = 0): string[] {
  if (depth > 8) {
    return [];
  }
  const read = readShorthand(input);
  const used: string[] = read.note === undefined ? [] : [read.note];
  if (!isPlainRecord(read.value)) {
    return used;
  }
  const given = read.value;
  if (given['kind'] === undefined && 'string' === typeof given[KIND_SPELLING]) {
    used.push(`${KIND_SPELLING} → kind`);
  }
  const inferred = kindToInfer(given);
  if (inferred !== undefined) {
    used.push(`(no kind) → kind: "${inferred}"`);
  }
  const obj = withKind(given);
  const kind = 'string' === typeof obj['kind'] ? obj['kind'] : '';
  for (const [from, to] of Object.entries(PREDICATE_ALIASES[kind] ?? {})) {
    if (obj[from] !== undefined && obj[to] === undefined) used.push(`${kind}.${from} → ${to}`);
  }
  if (PredicateKind.ELEMENT === kind && obj['query'] === undefined) {
    for (const field of ELEMENT_QUERY_FIELDS) {
      if (obj[field] !== undefined) used.push(`element.${field} → query.${field}`);
    }
  }
  for (const field of ['predicates', 'of', 'predicate', 'allOf', 'anyOf', 'not']) {
    const child = obj[field];
    for (const nested of Array.isArray(child) ? child : [child]) {
      used.push(...predicateAliasesUsed(nested, depth + 1));
    }
  }
  return used;
}

/** Rename known aliases before parse; an explicit canonical key always wins. */
function applyPredicateAliases(input: unknown, ctx: z.RefinementCtx): unknown {
  const read = readShorthand(input);
  if (read.refusal !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: read.refusal });
    return input;
  }
  if (!isPlainRecord(read.value)) {
    return read.value;
  }
  const given = read.value;
  const obj = withKind(given);
  if (obj['kind'] === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: noKindRefusal(obj) });
  }
  const kind = 'string' === typeof obj['kind'] ? obj['kind'] : '';
  const aliases = PREDICATE_ALIASES[kind];
  let out = obj;
  if (aliases !== undefined) {
    out = { ...obj };
    for (const [from, to] of Object.entries(aliases)) {
      if (out[from] === undefined) continue;
      if (out[to] === undefined) out[to] = out[from];
      delete out[from];
    }
  }
  return PredicateKind.ELEMENT === kind ? liftElementQuery(out) : out;
}

/**
 * Fold flat query fields into `query`. With an explicit `query` nothing is folded and nothing is
 * dropped: merging would invent a locator neither side wrote, and dropping a flat `value` checked
 * only that the element exists. The strict schema refuses the flat field instead, by name.
 */
function liftElementQuery(obj: Record<string, unknown>): Record<string, unknown> {
  if (obj['query'] !== undefined) return obj;
  const loose = ELEMENT_QUERY_FIELDS.filter((field) => obj[field] !== undefined);
  if (0 === loose.length) return obj;
  const out = { ...obj };
  const query: Record<string, unknown> = {};
  for (const field of loose) {
    query[field] = out[field];
    delete out[field];
  }
  out['query'] = query;
  return out;
}

/**
 * Strict on every branch. A key that is nobody's spelling is now a schema error naming it, instead of
 * a stripped field and a green — see predicate-strict.test.ts for the MCP session that found this.
 *
 * Built on demand rather than at module scope: the `allOf`/`anyOf`/`not` branches reference
 * `PredicateSchema` itself, which does not exist yet while this module is initialising. Calling it
 * after init is what makes the union introspectable — see `predicateFieldsFor`.
 */
function predicateUnion() {
  return z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal(PredicateKind.ELEMENT),
        query: ElementQuerySchema,
        state: z.nativeEnum(ElementState).optional(),
        absent: z.boolean().optional(),
        /**
         * The element's whole box is inside the viewport and inside every clipping ancestor
         * (#1539). `state: "inViewport"` only asks that SOME of the box shows; a control half
         * off the bottom of the screen satisfies it, which is the responsive-layout complaint
         * this field exists to answer.
         */
        fullyInViewport: z.boolean().optional(),
        /**
         * The element's text is cut off by the nearest clipping box: its own, or the nearest
         * ancestor's for inline content, which has no clipping box of its own. Content beyond the
         * client box under `overflow: hidden | clip`, or `text-overflow: ellipsis` in effect (#1539).
         */
        textClipped: z.boolean().optional(),
        /**
         * Another element, as a query, whose box this element's box must intersect (#1539).
         * Assert the negative with the `not` combinator around the whole predicate.
         */
        overlaps: ElementQuerySchema.optional(),
        /**
         * How many elements match: "exactly two Delete buttons". It counts the elements a person
         * can see, unless `state` names another. Zero means none. Not with `absent`.
         */
        count: z.number().int().nonnegative().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.TEXT),
        /**
         * Optional ONLY because `satisfies` can carry the claim instead — see the refinement below,
         * which refuses a text predicate that names neither. A `text` predicate with nothing to
         * assert resolves to "some element, some text" and passes on every page that has one.
         */
        contains: z.string().optional(),
        visible: z.boolean().optional(),
        absent: z.boolean().optional(),
        scope: z.string().optional(),
        self: z.boolean().optional(),
        satisfies: propertyAssertionSchema.optional(),
        /**
         * Match `contains` regardless of case. Off by default: a check that passed "Saved Priya"
         * against "Saved priya" could never catch a capitalisation defect.
         */
        ignoreCase: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.NET),
        method: z.string().optional(),
        urlContains: z.string().optional(),
        status: z.number().optional(),
        ok: z.boolean().optional(),
        since: z.number().optional(),
        count: z.number().int().nonnegative().optional(),
        /**
         * A substring the call's RESPONSE body must contain - what the server answered.
         *
         * The only channel that can catch a UI echoing its own input instead of the server's answer.
         * Reported from a real payments UI: a refund posted `{"amount":"1187.01"}`, the server read it
         * as paise and answered 200 with `{"refunded":11.87}`, and the page displayed the number the
         * user had typed. Request fired, exactly once, status 200, console clean, page settled — every
         * assertable channel green on a hundred-fold wrong refund, so the verdict was `yes`.
         *
         * A substring rather than a JSON path, deliberately: `"refunded":11.87` is the whole assertion
         * for the money case, it needs no schema for the body, and it works the same on JSON, form
         * encoding and plain text. A path-and-equals form can be added later if a real case needs one;
         * this is the shape that turns "a blob I read" into a verdict.
         *
         * Requires body capture (`reticle({ captureNetworkBodies: true })`), and says so when the body
         * was never recorded rather than reporting an ordinary mismatch.
         */
        bodyContains: z.string().min(1).optional(),
        /**
         * JSON field match over the RESPONSE body, keyed like `signal.dataMatches` and sharing its
         * `matchValue` operators (`*`, `$gte`, `$contains`, …) — the field-level half of
         * `bodyContains` (#987).
         *
         * `bodyContains` is a substring test, and the comment above says why that shape was chosen.
         * It leaves one assertion unsayable: "this FIELD holds this value". Reported from the field
         * as the only false green in that export — `bodyContains: "completed"` returned
         * `verified: "yes"` for a job whose status was `queued`, because the body carried
         * `"completedAt": null` and the needle matched the KEY. An enum state in a JSON response is
         * the natural reach for a substring and the one thing a substring cannot decide:
         * `completed`/`completedAt`, `success`/`successRate`, `sent`/`unsent`.
         *
         * `{ bodyMatches: { status: "completed" } }` cannot be satisfied by a key name, by a longer
         * sibling value, or by key order, whitespace and serialisation — all of which a substring
         * answers to. Use `bodyContains` for a non-JSON body, or when the substring IS the claim.
         *
         * A field whose captured value was REDACTED cannot be matched, and the verdict says so
         * instead of reporting a mismatch: a redacted field is unknown, not different.
         */
        bodyMatches: z.record(z.string(), z.unknown()).optional(),
        /**
         * A substring the REQUEST body must contain — the other half of `bodyContains`.
         *
         * `bodyContains` deliberately searches only the response, and the comment above says why:
         * searching the request too would let it pass on the very defect it exists to catch. That
         * reasoning is sound and it leaves a real gap. For a filter, a search or a form, the thing
         * under test IS the outgoing payload: "applying this filter actually sends it" had no
         * verdict at all, only `reticle_network { bodies: true }` and a human reading `requestBody`
         * by eye (#798).
         *
         * A separate field rather than a mode on `bodyContains`, so neither assertion can ever be
         * satisfied by the wrong half of the exchange.
         *
         * Requires body capture, and says so when the request body was never recorded rather than
         * reporting an ordinary mismatch.
         */
        requestBodyContains: z.string().min(1).optional(),
        /**
         * JSON field match over the REQUEST body, keyed like `signal.dataMatches` and sharing its
         * `matchValue` operators (`*`, `$gte`, `$contains`, …).
         *
         * `{ requestBodyMatches: { filter: "manual_review" } }` is the one-call verdict for "the UI
         * put the selected value into the payload", and it does not care about key order,
         * whitespace or how the client serialised the object — all of which a substring does.
         *
         * A field whose captured value was REDACTED cannot be matched, and the verdict says so
         * instead of reporting a mismatch: a redacted field is unknown, not different.
         */
        requestBodyMatches: z.record(z.string(), z.unknown()).optional(),
        /**
         * The endpoint READS, so running twice in one window is not a double submit (#1353). GraphQL
         * queries, tRPC batches, query buses and read Server Actions all read over POST, and React
         * StrictMode runs the effect behind them twice in development. Scoped to this verdict and to
         * the duplicate rule only: the request is still waited for and still counted. Needs a
         * non-empty `urlContains`, and honours `method` when one is given (`checkRepeatableShape`).
         */
        repeatable: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.ROUTE),
        pathname: z.string().optional(),
        contains: z.string().optional(),
        since: z.number().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.CONSOLE),
        level: z.string().optional(),
        contains: z.string().min(1).optional(),
        absent: z.boolean().optional(),
        since: z.number().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.ANIMATION),
        name: z.string().optional(),
        /** Target element as a Reticle ref (`e12`) or a CSS selector resolved against the live page. */
        target: z.string().optional(),
        completed: z.boolean().optional(),
        since: z.number().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.SIGNAL),
        name: z.string().optional(),
        dataMatches: z.record(z.string(), z.unknown()).optional(),
        /**
         * Exact number of matching signals since the action — presence becomes cardinality.
         *
         * The double-fire is the defect no state-only oracle can see: a handler wired twice fires
         * the signal twice, the store ends up in the right shape either way, and a presence check
         * is green on both. The wrong-name variant is the same blind spot from the other side — the
         * intended signal fires once while a mistyped sibling fires alongside it, and only a count
         * scoped to the matched name tells the two apart. Omit = presence (≥1); `0` asserts the
         * signal never fired, which is a claim in its own right and NOT the same as omitting it.
         */
        count: z.number().int().nonnegative().optional(),
        since: z.number().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.STATE),
        store: z.string().optional(),
        path: z.string(),
        equals: z.unknown().optional(),
        /*
         * Assert a PROPERTY instead of exact bytes, for output that is right differently every run.
         * `equals` cannot express a generated summary, a classification or a computed total; this
         * can, and stays decidable here with no model and no network. Supplying both is allowed and
         * both must hold.
         */
        satisfies: propertyAssertionSchema.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.SETTLED),
        quietMs: z.number().positive().optional(),
        channel: z.enum([SettledChannel.NETWORK, SettledChannel.APP]).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.COMPARE),
        left: CompareSourceSchema,
        right: CompareSourceSchema,
        as: z.enum([CompareAs.VALUE, CompareAs.NUMBER]).optional(),
        tolerance: z.number().finite().nonnegative().optional(),
      })
      .strict(),
    /*
     * `.min(1)` on both combinators, because an EMPTY one is a false green and not an edge case.
     *
     * `allOf` over no members is vacuous truth — every member holds because there are none — so it
     * evaluated `pass: true` and reported `verified: "yes"` for a drive that asserted nothing.
     * Nobody writes that by hand; an agent that builds `predicates` by mapping over a list of
     * channels to check emits it the moment the list comes back empty.
     *
     * `anyOf` over no members is the mirror and is merely a false RED, which is honest-ish and far
     * cheaper. It is refused here anyway: one rule is easier to hold than two, and an empty `anyOf`
     * is a mistake in either direction.
     */
    z
      .object({
        kind: z.literal(PredicateKind.ALL_OF),
        predicates: z.array(PredicateSchema).min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal(PredicateKind.ANY_OF),
        predicates: z.array(PredicateSchema).min(1),
      })
      .strict(),
    z.object({ kind: z.literal(PredicateKind.NOT), predicate: PredicateSchema }).strict(),
  ]);
}

/*
 * Cross-field rules, applied to every predicate INCLUDING the ones nested in a composite.
 *
 * They live on the union rather than on the member because `z.discriminatedUnion` takes plain
 * objects only — wrapping one member in a refinement makes the whole union refuse to build, and
 * `shapeForKind` walks those same options to derive the accepted-field list in a rejection message.
 */
function checkPredicateShape(predicate: unknown, ctx: z.RefinementCtx): void {
  // Structural and narrowed HERE, not in the signature: the refinement runs on the union zod
  // inferred, whose optional fields are spelled `| undefined`, and naming any concrete type in the
  // parameter makes the overload unresolvable. Only the fields this reads are looked at.
  if ('object' !== typeof predicate || null === predicate) return;
  const p = predicate as {
    kind?: unknown;
    contains?: unknown;
    satisfies?: unknown;
    scope?: unknown;
    repeatable?: unknown;
    urlContains?: unknown;
  };
  if (PredicateKind.NET === p.kind) {
    checkRepeatableShape(p.repeatable, p.urlContains, ctx);
    return;
  }
  if (PredicateKind.COMPARE === p.kind) {
    checkCompareShape(predicate as Extract<Predicate, { kind: typeof PredicateKind.COMPARE }>, ctx);
    return;
  }
  if (PredicateKind.TEXT !== p.kind) return;
  if (undefined === p.contains && undefined === p.satisfies) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'a text predicate must say WHAT about the text: `contains` for a substring, `satisfies` ' +
        'for a property of it. With neither it matches any element with any text and cannot fail',
    });
  }
  if (undefined !== p.satisfies && undefined === p.contains && undefined === p.scope) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        '`satisfies` needs a subject: add `scope` (the element whose text is tested, with ' +
        '`self: true` to read the scope root itself) or a `contains` that selects one. Without ' +
        'either, the locator is every element on the page and the property would run against ' +
        'whichever one happened to match first',
    });
  }
}

/**
 * `repeatable` exempts the endpoint it names from `duplicate-request`, so it has to name one. On a
 * clause with no `urlContains` it would exempt every request in the window, and two identical
 * writes, a real double submit, would pass as reads (#1353).
 */
function checkRepeatableShape(
  repeatable: unknown,
  urlContains: unknown,
  ctx: z.RefinementCtx,
): void {
  if (true !== repeatable) return;
  if ('string' === typeof urlContains && urlContains.trim().length > 0) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message:
      '`repeatable: true` needs a non-empty `urlContains` naming the read endpoint, for example ' +
      '`{ kind: "net", method: "POST", urlContains: "/graphql", repeatable: true }`. Without one it ' +
      'would excuse every request in the window from duplicate-request, a real double submit included',
  });
}

/**
 * The two ways a `compare` can be written so that it cannot fail, refused before it can report `yes`.
 *
 * A side compared with itself agrees with itself on every page, broken or not. And `tolerance` means
 * nothing to a strict equality, so accepting it there would let a caller believe a band was applied.
 */
function checkCompareShape(
  p: Extract<Predicate, { kind: typeof PredicateKind.COMPARE }>,
  ctx: z.RefinementCtx,
): void {
  if (sameCompareSource(p.left, p.right)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        '`left` and `right` read the same value, so this comparison agrees with itself on every ' +
        'page and cannot fail. Compare two different readings: what the page shows against what ' +
        'the server answered, or what was sent against what came back',
    });
  }
  if (p.tolerance !== undefined && CompareAs.NUMBER !== p.as) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '`tolerance` applies to a numeric comparison only: add `as: "number"`',
    });
  }
}

export const PredicateSchema = z.lazy(() =>
  z.preprocess(applyPredicateAliases, predicateUnion()).superRefine(checkPredicateShape),
) as unknown as z.ZodType<Predicate>;
/**
 * The fields one predicate kind accepts, as the schema itself declares them.
 *
 * Exported because the ENGINE's introspection needs it and the union it reads is built here. A
 * second copy of the union next door is how a rejection message comes to name a stale field set,
 * which is worse than naming none: the agent trusts it and retries into the same wall.
 */
export function predicateShapeFor(kind: string): z.ZodRawShape | null {
  for (const option of predicateUnion().options) {
    const shape = (option as unknown as { shape?: Record<string, z.ZodTypeAny> }).shape;
    const literal = shape?.['kind'];
    if (literal instanceof z.ZodLiteral && literal.value === kind) {
      return shape as z.ZodRawShape;
    }
  }
  return null;
}
