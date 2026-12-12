/**
 * One number out of a displayed or recorded value, or the reason there is not exactly one.
 *
 * The `compare` predicate and the relative properties (`increased`, `decreased`) both read numbers
 * from text. They share this reader so that a reading means the same number in both. A value with
 * several numbers ("2 of 5") is refused, not joined into 25.
 */

/**
 * A thousands-grouped number or a plain one, optionally preceded by a minus sign and/or a currency
 * symbol (`-$100`, `-₹1,187.01`). A comma counts as a separator only in groups of three, so `11,87`
 * (a decimal comma) reads as two numbers, not as 1187 — and two numbers are refused.
 */
const NUMBER_TOKEN = /(?:-(?:[\p{Sc}]\s*)?|[\p{Sc}]\s*-?)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/gu;

/** The value as a short quoted string for a message, from the bounded slice when there is one. */
function quotedOf(reading: { value: unknown; shown?: unknown }): unknown {
  return reading.shown ?? reading.value;
}

/** One number out of a reading, or why there is not exactly one. */
export function numberOf(reading: {
  value: unknown;
  shown?: unknown;
}): { n: number } | { why: string } {
  const { value } = reading;
  if ('number' === typeof value) {
    return Number.isFinite(value) ? { n: value } : { why: 'is not finite' };
  }
  if ('string' !== typeof value) {
    return { why: `is ${JSON.stringify(value)}, not a number` };
  }
  // U+2212 MINUS SIGN: Intl.NumberFormat writes it in sv, nb, fi, hr, sl and eu ("−5"), as does
  // typeset text ("−$11.87").
  const tokens = value.replace(/−/g, '-').match(NUMBER_TOKEN) ?? [];
  const [only] = tokens;
  if (0 === tokens.length) {
    return { why: `holds no number in ${JSON.stringify(quotedOf(reading))}` };
  }
  if (1 !== tokens.length || only === undefined) {
    return {
      why: `holds ${String(tokens.length)} numbers in ${JSON.stringify(quotedOf(reading))}, so which one was meant is a guess — narrow the scope to one value`,
    };
  }
  const isNegative = only.includes('-');
  const cleaned = only.replace(/,/g, '');
  const digits = cleaned.match(/(?:\d+(?:\.\d+)?)/);
  if (null === digits) {
    return { why: `could not parse a number from ${JSON.stringify(value)}` };
  }
  const parsed = Number(digits[0]);
  const n = isNegative && 0 !== parsed ? -parsed : parsed;
  return { n };
}
