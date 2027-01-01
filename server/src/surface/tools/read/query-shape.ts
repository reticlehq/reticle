/**
 * Accepting the element-query shape the rest of the surface teaches.
 *
 * `reticle_query` asks for a strategy and a value — `{ by: 'text', value: 'Deploy' }`. Every
 * predicate asks for named fields — `{ text: 'Deploy' }`, `{ testid: 'submit' }` — and that is where
 * an agent meets element queries most often (`act_and_wait { until: { kind:'element', query } }`,
 * `reticle_assert`, `wait_for`). Carrying the predicate's spelling to `reticle_query` earns
 * `-32602: Unknown parameter for reticle_query: text`.
 *
 * It is a small thing that lands in an expensive place: of the sessions that called any tool in a
 * day, HALF made exactly one call and stopped. A rejected first call is a bounced session, and the
 * agent has no way to know the rejection was about spelling rather than the page.
 *
 * Translation only — `by`/`value` remain the tool's contract, an explicit pair always wins, and a
 * call carrying neither shape is left alone so the schema error still explains itself rather than
 * being replaced by a confident wrong query.
 */

import { QueryBy } from '@reticlehq/core';

/** Most specific first: the order Reticle prefers anchors everywhere else (testid is gold). */
const FIELD_TO_STRATEGY: readonly (readonly [string, string])[] = [
  ['testid', 'testid'],
  ['label', 'label'],
  ['placeholder', 'placeholder'],
  ['alt', 'alt'],
  ['text', 'text'],
  ['role', 'role'],
];

export function normalizeQueryArgs(args: Record<string, unknown>): Record<string, unknown> {
  // An explicit pair is the contract; never second-guess it.
  if ('string' === typeof args['by'] && 'string' === typeof args['value']) {
    return args;
  }
  for (const [field, strategy] of FIELD_TO_STRATEGY) {
    const value = args[field];
    if ('string' === typeof value && value.length > 0) {
      // `name` stays as-is: with role it is the accessible-name filter the predicate also uses.
      return { ...args, by: strategy, value };
    }
  }
  return args;
}

/**
 * Every field `resolveActTarget` and `normalizeQueryArgs` read from a `target` object. All of them
 * carry strings; a non-string value (for example a RegExp serialized as `{}`) was ignored by the
 * query and widened the match to every element of that role (#1777).
 */
const TARGET_STRING_FIELDS: readonly string[] = [
  'ref',
  'by',
  'value',
  'name',
  'scope',
  ...FIELD_TO_STRATEGY.map(([field]) => field),
];

/** Suffix of a non-string target field refusal: the error table recognizes it by these words. */
export const TARGET_FIELD_STRING_SUFFIX = ' must be a string';

/**
 * The error when any query field on a `target` object is present with a non-string value, or
 * `undefined` when every present field is a string.
 */
export function targetFieldTypeRefusal(target: unknown): Error | undefined {
  if (null === target || 'object' !== typeof target || Array.isArray(target)) {
    return undefined;
  }
  const record = target as Record<string, unknown>;
  for (const field of TARGET_STRING_FIELDS) {
    const value = record[field];
    if (value !== undefined && 'string' !== typeof value) {
      return new Error(`\`target.${field}\`${TARGET_FIELD_STRING_SUFFIX}`);
    }
  }
  return undefined;
}

/** How the refusal of a role find with `text` opens: the error table recognizes it by these words. */
export const ROLE_TEXT_FIND_OPENING = 'A role find does not filter by `text`.';

/**
 * The error for a find that asks for a role and also passes `text`, or `undefined` otherwise.
 *
 * A role find narrows only by `name` (#2326). `{ by: "role", value: "button", text: "Save" }`
 * returned every button, and `{ role: "button", text: "Save" }` became a text search that dropped
 * the role. Either way the agent got matches it did not ask for, and nothing said so. Both the
 * find and an act target call this on their raw arguments, before `normalizeQueryArgs`.
 */
export function roleTextRefusal(args: Record<string, unknown>): Error | undefined {
  const role = QueryBy.ROLE === args['by'] ? args['value'] : args['role'];
  const text = args['text'];
  if ('string' !== typeof role || 'string' !== typeof text || 0 === text.length) {
    return undefined;
  }
  const quotedRole = JSON.stringify(role);
  const quotedText = JSON.stringify(text);
  return new Error(
    `${ROLE_TEXT_FIND_OPENING} It would match every element of that role. Pass \`name\` with ` +
      `the exact accessible name, e.g. { role: ${quotedRole}, name: ${quotedText} }, or search ` +
      `{ text: ${quotedText} } alone.`,
  );
}

/** How the refusal of an empty find opens: the error table recognizes it by these words. */
export const EMPTY_FIND_OPENING = 'Nothing was searched: this find names nothing to find.';

/**
 * The error for a query that names nothing to find, or `undefined` when it names something.
 *
 * Sent to the page, an empty query answered `count: 0`, which reads as "nothing here matches" about
 * a question nobody asked. A container asked for itself (`self`) needs no other field.
 */
export function emptyQueryRefusal(args: Record<string, unknown>): Error | undefined {
  if (
    true === args['self'] ||
    'string' === typeof args['by'] ||
    'string' === typeof args['value']
  ) {
    return undefined;
  }
  return new Error(
    `${EMPTY_FIND_OPENING} Pass one of testid, text, role ` +
      '(with name), label, placeholder or alt, e.g. { testid: "submit" } or { role: "button", ' +
      'name: "Save" }, or `by` with `value`.',
  );
}
